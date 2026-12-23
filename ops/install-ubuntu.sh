#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
set -Eeuo pipefail
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
umask 077
die() { echo "安装失败：$*" >&2; exit 1; }
usage() { echo "sudo bash install-ubuntu.sh [mail.example.org] [--package /path/to/FILE.tar.gz]"; }
[[ ${1:-} != --help ]] || { usage; exit 0; }
[[ $EUID == 0 ]] || die "请使用 sudo"
source /etc/os-release
[[ $ID == ubuntu && $VERSION_ID == 26.04 && $(uname -m) == x86_64 ]] || die "仅支持 Ubuntu 26.04 amd64"
[[ -d /run/systemd/system ]] || die "需要运行中的 systemd"
exec 9>/run/trustforge-mail-install.lock
flock -n 9 || die "另一个安装进程正在运行"
app=/opt/trustforge-mail
unit=/etc/systemd/system/trustforge-mail.service
envfile=/etc/trustforge-mail/server.env
config=/etc/stalwart/config.json
data=/var/lib/stalwart
marker=/run/trustforge-mail-bootstrap
host=
package=
if [[ $# -gt 0 && $1 != --package ]]; then host=$1; shift; fi
if [[ $# == 2 && $1 == --package ]]; then package=$(realpath -e "$2"); shift 2; fi
[[ $# == 0 ]] || { usage; exit 2; }
if [[ -f $envfile ]]; then
    saved=$(sed -n 's/^STALWART_HOSTNAME=//p' "$envfile")
    [[ -z $host || $host == "$saved" ]] || die "已配置 $saved，请勿通过升级修改域名"
    host=$saved
fi
host=${host:-$(hostname -f || true)}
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
for dep in ca-certificates curl python3 libstdc++6; do
    if ! dpkg-query -W -f='${Status}' "$dep" 2>/dev/null | grep -qx 'install ok installed'; then
        missing+=("$dep")
    fi
done
if ((${#missing[@]})); then
    apt-get update
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends "${missing[@]}"
fi
work=$(mktemp -d /var/tmp/trustforge-install.XXXXXXXX)
trap 'rm -rf -- "${work:?}"' EXIT
cd "$work"
download() { curl --proto '=https' --proto-redir '=https' -fsSL --retry 3 --connect-timeout 15 --max-time 900 "$1" -o "$2"; }
repo=https://github.com/richiewen8/trustforge-mail
if [[ -z $package ]]; then
    download https://api.github.com/repos/richiewen8/trustforge-mail/releases/latest latest.json
    version=$(python3 -c 'import json; print(json.load(open("latest.json"))["tag_name"])')
else
    version=$(basename "$package" | sed -E 's/^trustforge-mail-(v[0-9.]+)-linux-amd64\.tar\.gz$/\1/')
fi
[[ $version =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "无效发行版本"
dir=trustforge-mail-$version-linux-amd64
file=$dir.tar.gz
echo "准备安装 TrustForge Mail $version，主机 $host"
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
tar --no-same-owner -xzf "$file" "$dir"/{stalwart,webui.zip,mailcheck.py,trustforge-mail.service}
python3 - "$dir/webui.zip" <<'PY'
import sys, zipfile
with zipfile.ZipFile(sys.argv[1]) as z:
    if not {"index.html", "stalwart-app.json"} <= set(z.namelist()) or z.testzip():
        raise SystemExit("WebUI 文件损坏")
PY
chmod 755 "$dir/stalwart"
"$dir/stalwart" --version
if ! id trustforge-mail >/dev/null 2>&1; then
    useradd --system --user-group --home-dir "$data" --no-create-home --shell /usr/sbin/nologin trustforge-mail
fi
[[ $(id -u trustforge-mail) != 0 && $(id -gn trustforge-mail) == trustforge-mail ]] || die "服务账号冲突"
for path in /opt /srv /srv/trustforge "$app" /etc/trustforge-mail; do
    if [[ ! -d $path ]]; then install -d -m 0755 "$path"; fi
done
for path in /etc/stalwart "$data" /var/log/stalwart /srv/trustforge/online; do
    if [[ ! -d $path ]]; then install -d -o trustforge-mail -g trustforge-mail -m 0700 "$path"; fi
    runuser -u trustforge-mail -- test -w "$path" || die "服务账号无法写入 $path"
done
if [[ ! -f $envfile ]]; then
    printf 'STALWART_HOSTNAME=%s\nSTALWART_RECOVERY_MODE_BIND=127.0.0.1\n' "$host" > "$envfile"
fi
if ((bootstrap)); then
    touch "$marker"
else
    rm -f "$marker"
    touch "$app/.initialized"
fi
changed=0
for item in stalwart webui.zip mailcheck.py trustforge-mail.service; do
    target=$app/$item
    if [[ $item == trustforge-mail.service ]]; then target=$unit; fi
    if ! cmp -s "$dir/$item" "$target"; then changed=1; fi
done
active=0
if systemctl is-active --quiet trustforge-mail; then active=1; fi
rollback() {
    trap - ERR
    set +e
    systemctl stop trustforge-mail
    if [[ -e previous/app/stalwart ]]; then
        cp -a previous/app/. "$app/"
        cp -a previous/trustforge-mail.service "$unit"
        systemctl daemon-reload
        if ((active)); then systemctl start trustforge-mail; fi
        echo "已尝试恢复原程序和服务单元，请核对运行状态。数据库未回滚。" >&2
    fi
    die "请检查 journalctl -u trustforge-mail"
}
if ((changed)); then
    if [[ -f $app/stalwart && -f $unit ]]; then
        mkdir previous
        cp -a "$app" previous/app
        cp -a "$unit" previous/
    fi
    if ((active)); then systemctl stop trustforge-mail; fi
    trap rollback ERR
    install -m 0755 "$dir/stalwart" "$app/"
    install -m 0644 "$dir"/{webui.zip,mailcheck.py} "$app/"
    install -m 0644 "$dir/trustforge-mail.service" "$unit"
fi
systemd-analyze verify "$unit"
systemctl daemon-reload
systemctl enable --now trustforge-mail
systemctl is-active --quiet trustforge-mail
if ((bootstrap)); then
    curl --noproxy '*' -fsS --retry 5 --retry-connrefused --max-time 10 http://127.0.0.1:8080/admin/ -o /dev/null
fi
trap - ERR
printf '%s\n' "$version" > "$app/.release"
echo "TrustForge Mail $version 已启动并设置开机启动。"
if ((bootstrap)); then
    echo "在本机运行 sudo journalctl -u trustforge-mail -b 获取临时管理员密码。"
    echo "使用 SSH 隧道访问 http://127.0.0.1:8080/admin/ 完成初始化，再按手册重启。"
fi
