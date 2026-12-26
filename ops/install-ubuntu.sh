#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
set -Eeuo pipefail
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
umask 077
die() { echo "安装失败：$*" >&2; exit 1; }
usage() { echo "sudo bash install-ubuntu.sh [--migrate] [mail.example.org] [--offline | --package /path/to/FILE.tar.gz]"; }
[[ ${1:-} != --help ]] || { usage; exit 0; }
[[ $EUID == 0 ]] || die "请使用 sudo"
source /etc/os-release
[[ $ID == ubuntu && $VERSION_ID == 26.04 && $(uname -m) == x86_64 ]] || die "仅支持 Ubuntu 26.04 amd64"
[[ -d /run/systemd/system ]] || die "需要运行中的 systemd"
exec 9>/run/mailnora-install.lock
flock -n 9 || die "另一个安装进程正在运行"
app=/opt/mailnora
unit=/etc/systemd/system/mailnora.service
envfile=/etc/default/mailnora
config=/etc/mailnora/config.json
data=/var/lib/mailnora
marker=/run/mailnora-bootstrap
host=
package=
migrate=0
if [[ ${1:-} == --migrate ]]; then migrate=1; shift; fi
previous_service=
source_env=$envfile
# Identify the previous single-host layout from its installed systemd unit.
if [[ ! -f $envfile ]]; then
    for candidate in /etc/systemd/system/*.service; do
        [[ -f $candidate && ! -L $candidate && $candidate != "$unit" ]] || continue
        name=$(basename "$candidate" .service)
        [[ $name =~ ^[a-z0-9-]+$ ]] || continue
        grep -Fxq "EnvironmentFile=/etc/$name/server.env" "$candidate" || continue
        grep -Eq "^Environment=[A-Z_]+_WEBUI_PATH=/opt/$name/webui.zip$" "$candidate" || continue
        [[ -z ${previous_service:-} ]] || die "找到多个旧版服务，请先核对"
        previous_service=$name
        previous_unit=$candidate
    done
fi
if ((migrate)); then
    [[ -n ${previous_service:-} ]] || die "未找到旧版服务单元"
    source_env=/etc/$previous_service/server.env
    read -r old_config old_data old_log old_backup < <(sed -n 's/^ReadWritePaths=//p' "$previous_unit")
    [[ $old_data =~ ^/var/lib/[a-z0-9-]+$ && $old_data != "$data" &&
       $old_config == "/etc/${old_data##*/}" && $old_log == "/var/log/${old_data##*/}" &&
       $old_backup =~ ^/srv/[a-z0-9-]+/online$ ]] || die "不支持自定义旧版目录"
    [[ -f $source_env && -s $old_config/config.json && -s $old_data/CURRENT ]] || die "未找到完整的旧版配置和 RocksDB"
    [[ ! -e $config && ! -e $envfile && ! -e $unit && ! -e $data ]] || die "已有 Mailnora 实例，请勿覆盖"
    if systemctl is-active --quiet "$previous_service" || systemctl is-enabled --quiet "$previous_service"; then
        die "请先备份并运行 systemctl disable --now $previous_service"
    fi
elif [[ -n ${previous_service:-} ]]; then
    die "检测到旧版邮件服务，请按升级手册使用 --migrate"
fi
offline=0
while (($#)); do
    case "$1" in
        --offline) offline=1 ;;
        --package)
            [[ $# -ge 2 && -z $package && -f $2 ]] || die "请指定唯一的本地安装包"
            package=$(realpath -e -- "$2")
            offline=1
            shift ;;
        -*) usage; exit 2 ;;
        *) [[ -z $host ]] || { usage; exit 2; }; host=$1 ;;
    esac
    shift
done
if ((offline)); then
    if [[ -z $package ]]; then
        script_dir=$(dirname "$(realpath -e -- "$0")")
        shopt -s nullglob
        packages=("$script_dir"/mailnora-v*-linux-amd64.tar.gz)
        shopt -u nullglob
        ((${#packages[@]} == 1)) || die "脚本目录须有且仅有一个安装包，也可用 --package 指定文件"
        package=${packages[0]}
    fi
    [[ -f $package && -f $package.sha256 ]] || die "缺少本地安装包或同名 .sha256 文件"
    echo "离线安装，使用 $package"
fi
if [[ -f $source_env ]]; then
    saved=$(sed -nE 's/^[A-Z]+_HOSTNAME=//p' "$source_env")
    [[ -z $host || $host == "$saved" ]] || die "已配置 $saved，请勿通过升级修改域名"
    host=$saved
fi
if [[ -z $host ]]; then
    if ((offline)); then host=$(hostname); else host=$(hostname -f || true); fi
fi
label='[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?'
[[ ${#host} -le 253 && $host =~ ^($label\.)+$label$ && ! $host =~ ^[0-9.]+$ ]] || die "请指定完整域名，如 mail.example.org"
bootstrap=0
if [[ ! -s $config || ! -s $data/CURRENT ]]; then
    [[ ! -e $config && ! -L $config ]] || die "检测到现有配置但缺少 RocksDB，先检查数据盘"
    if [[ -d $data && -n $(find "$data" -mindepth 1 -print -quit) ]]; then
        die "数据目录非空，拒绝重新初始化"
    fi
    [[ ! -e $app/.initialized ]] || die "已初始化实例丢失配置或数据"
    bootstrap=1
fi
if [[ -d $app && ! -f $app/.release && ! -f $unit ]]; then
    die "已有未识别的安装目录 $app"
fi
missing=()
deps=(python3 libstdc++6)
if ((!offline)); then deps+=(ca-certificates curl); fi
for dep in "${deps[@]}"; do
    if ! dpkg-query -W -f='${Status}' "$dep" 2>/dev/null | grep -qx 'install ok installed'; then
        missing+=("$dep")
    fi
done
if ((${#missing[@]})); then
    if ((offline)); then die "请从内网软件源或安装介质预装以下依赖：${missing[*]}"; fi
    apt-get update
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends "${missing[@]}"
fi
work=$(mktemp -d /var/tmp/mailnora-install.XXXXXXXX)
trap 'rm -rf -- "${work:?}"' EXIT
cd "$work"
download() { curl --proto '=https' --proto-redir '=https' -fsSL --retry 3 --connect-timeout 15 --max-time 900 "$1" -o "$2"; }
repo=https://github.com/richiewen8/mailnora
if [[ -z $package ]]; then
    download https://api.github.com/repos/richiewen8/mailnora/releases/latest latest.json
    version=$(python3 -c 'import json; print(json.load(open("latest.json"))["tag_name"])')
else
    version=$(basename "$package" | sed -E 's/^mailnora-(v[0-9.]+)-linux-amd64\.tar\.gz$/\1/')
fi
[[ $version =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "无效发行版本"
dir=mailnora-$version-linux-amd64
file=$dir.tar.gz
echo "准备安装 Mailnora $version，主机 $host"
if [[ -z $package ]]; then
    download "$repo/releases/download/$version/$file.sha256" "$file.sha256"
    download "$repo/releases/download/$version/$file" "$file"
else
    cp -- "$package" "$file"
    cp -- "$package.sha256" "$file.sha256"
fi
read -r digest name < "$file.sha256"
[[ $name == "$file" && $digest =~ ^[a-f0-9]{64}$ ]] || die "校验文件格式错误"
printf '%s  %s\n' "$digest" "$file" | sha256sum --check -
tar --no-same-owner -xzf "$file" "$dir"/{mailnora,webui.zip,mailcheck.py,mailnora.service}
python3 - "$dir/webui.zip" "$version" <<'PY'
import json, sys, zipfile
with zipfile.ZipFile(sys.argv[1]) as z:
    names = set(z.namelist())
    manifest = "mailnora-app.json" in names
    if sys.argv[2] == "v1.1.0":
        candidates = [name for name in names if "/" not in name and name.endswith("-app.json")]
        manifest = len(candidates) == 1 and json.loads(z.read(candidates[0])).get("id") == "webui"
    if not manifest or "index.html" not in names or z.testzip():
        raise SystemExit("WebUI 文件损坏")
PY
chmod 755 "$dir/mailnora"
"$dir/mailnora" --version
if ! id mailnora >/dev/null 2>&1; then
    useradd --system --user-group --home-dir "$data" --no-create-home --shell /usr/sbin/nologin mailnora
fi
[[ $(id -u mailnora) != 0 && $(id -gn mailnora) == mailnora ]] || die "服务账号冲突"
for path in /opt /srv /srv/mailnora "$app" /etc/default; do
    if [[ ! -d $path ]]; then install -d -m 0755 "$path"; fi
done
for path in /etc/mailnora "$data" /var/log/mailnora /srv/mailnora/online; do
    if [[ ! -d $path ]]; then install -d -o mailnora -g mailnora -m 0700 "$path"; fi
    runuser -u mailnora -- test -w "$path" || die "服务账号无法写入 $path"
done
if ((migrate)); then
    python3 - "$old_config/config.json" "$work/config.json" "$old_data" <<'PY'
import json, sys
from pathlib import Path
config = json.loads(Path(sys.argv[1]).read_text())
if config.get("@type") != "RocksDb" or config.get("path", "").rstrip("/") != sys.argv[3]:
    raise SystemExit("仅支持旧版默认本地 RocksDB 路径")
config["path"] = "/var/lib/mailnora/"
Path(sys.argv[2]).write_text(json.dumps(config))
PY
    cp -a --reflink=auto "$old_data/." "$data/"
    chown -R mailnora:mailnora "$data"
    install -o mailnora -g mailnora -m 0600 "$work/config.json" "$config"
    sed -E 's/^[A-Z]+_(HOSTNAME|RECOVERY_MODE_BIND)=/MAILNORA_\1=/' "$source_env" > "$envfile"
    # Keep the persisted log and backup paths private to the new service.
    install -d -m 0755 "$unit.d"
    printf '%s\n' '[Service]' "BindPaths=/var/log/mailnora:$old_log" \
        "BindPaths=/srv/mailnora/online:$old_backup" > "$unit.d/legacy.conf"
    bootstrap=0
elif [[ ! -f $envfile ]]; then
    printf 'MAILNORA_HOSTNAME=%s\nMAILNORA_RECOVERY_MODE_BIND=127.0.0.1\n' "$host" > "$envfile"
fi
if ((bootstrap)); then
    touch "$marker"
else
    rm -f "$marker"
    touch "$app/.initialized"
fi
changed=0
for item in mailnora webui.zip mailcheck.py mailnora.service; do
    target=$app/$item
    if [[ $item == mailnora.service ]]; then target=$unit; fi
    if ! cmp -s "$dir/$item" "$target"; then changed=1; fi
done
active=0
if systemctl is-active --quiet mailnora; then active=1; fi
rollback() {
    trap - ERR
    set +e
    systemctl stop mailnora
    if [[ -e previous/app/mailnora ]]; then
        cp -a previous/app/. "$app/"
        cp -a previous/mailnora.service "$unit"
        systemctl daemon-reload
        if ((active)); then systemctl start mailnora; fi
        echo "已尝试恢复原程序和服务单元，请核对运行状态。数据库未回滚。" >&2
    fi
    die "请检查 journalctl -u mailnora"
}
if ((changed)); then
    if [[ -f $app/mailnora && -f $unit ]]; then
        mkdir previous
        cp -a "$app" previous/app
        cp -a "$unit" previous/
    fi
    if ((active)); then systemctl stop mailnora; fi
    trap rollback ERR
    install -m 0755 "$dir/mailnora" "$app/"
    install -m 0644 "$dir"/{webui.zip,mailcheck.py} "$app/"
    install -m 0644 "$dir/mailnora.service" "$unit"
fi
systemd-analyze verify "$unit"
systemctl daemon-reload
systemctl enable --now mailnora
systemctl is-active --quiet mailnora
if ((bootstrap)); then
    python3 - <<'PY'
import http.client, time
for attempt in range(6):
    conn = http.client.HTTPConnection("127.0.0.1", 8080, timeout=10)
    try:
        conn.request("GET", "/admin/")
        response = conn.getresponse()
        if response.status == 200 and response.read(1):
            break
    except (OSError, http.client.HTTPException):
        pass
    finally:
        conn.close()
    time.sleep(1)
else:
    raise SystemExit("本机管理界面检查失败")
PY
fi
trap - ERR
printf '%s\n' "$version" > "$app/.release"
echo "Mailnora $version 已启动并设置开机启动。"
if ((bootstrap)); then
    echo "在本机运行 sudo journalctl -u mailnora -b 获取临时管理员密码。"
    echo "使用 SSH 隧道访问 http://127.0.0.1:8080/admin/ 完成初始化，再按手册重启。"
fi
