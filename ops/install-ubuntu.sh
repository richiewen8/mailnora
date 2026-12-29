#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
set -Eeuo pipefail
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
umask 077
die() { echo "安装失败：$*" >&2; exit 1; }
usage() { echo "sudo bash ${0##*/} [--migrate] [--admin-domain example.org | --rollback-admin] [mail.example.org] [--mail-domain example.org] [--check-dns] [--offline | --package /path/to/FILE.tar.gz]"; }
[[ ${1:-} != --help ]] || { usage; exit 0; }
[[ $EUID == 0 ]] || die "请使用 sudo"
source /etc/os-release
[[ ( ( $ID == ubuntu && $VERSION_ID == 26.04 ) || ( $ID == debian && $VERSION_ID == 13 ) ) && $(uname -m) == x86_64 ]] || die "仅支持 Debian 13 / Ubuntu 26.04 amd64"
[[ -d /run/systemd/system ]] || die "需要运行中的 systemd"
exec 9>/run/mailnora-install.lock
flock -n 9 || die "另一个安装进程正在运行"
app=/opt/mailnora
unit=/etc/systemd/system/mailnora.service
envfile=/etc/default/mailnora
config=/etc/mailnora/config.json
data=/var/lib/mailnora
# Only change the employee client ID. Keep live account mappings even on rollback.
mail_client_config() {
    python3 -I - "$1" "$2" <<'MAIL_CLIENT'
import json, os, pathlib, stat, sys, tempfile
backup=pathlib.Path(sys.argv[1])
marker=backup/'sso-source'
if not marker.exists(): sys.exit(0)  # pre-migration backup
path=pathlib.Path(marker.read_text())
if not path.is_absolute() or path.resolve(strict=True)!=path:
    raise SystemExit('SSO path changed')
st=path.stat()
if not stat.S_ISREG(st.st_mode) or st.st_nlink!=1 or st.st_mode & 0o022:
    raise SystemExit('Check SSO file permissions')
def unique(entries):
    if len(dict(entries))!=len(entries): raise SystemExit('Duplicate SSO key')
    return dict(entries)
original=json.loads((backup/'sso.json').read_bytes(),object_pairs_hook=unique)
raw=path.read_bytes()
conf=json.loads(raw,object_pairs_hook=unique)
restore=sys.argv[2]=='restore'
target=original['client_id'] if restore else 'tf-mailnora'
allowed=('tf-stalwart','tf-mailnora')
if (target not in allowed or conf['client_id'] not in allowed or original['client_id'] not in allowed
        or conf['issuer']!=original['issuer'] or (not restore and conf!=original)):
    raise SystemExit('Unexpected SSO configuration change')
if conf['client_id']==target: sys.exit(0)
conf['client_id']=target
with tempfile.NamedTemporaryFile(dir=path.parent,delete=False) as f:
    tmp=pathlib.Path(f.name)
    try:
        f.write(json.dumps(conf,ensure_ascii=False,indent=2,allow_nan=False).encode()+b'\n')
        f.flush()
        os.fchown(f.fileno(),st.st_uid,st.st_gid)
        os.fchmod(f.fileno(),stat.S_IMODE(st.st_mode))
        os.fsync(f.fileno())
        if path.read_bytes()!=raw: raise SystemExit('SSO config changed concurrently')
        os.replace(tmp,path)
    finally:
        tmp.unlink(missing_ok=True)
print('Employee client:',target)
MAIL_CLIENT
}
if [[ ${1:-} == --rollback-admin ]]; then
    [[ $# == 1 && -f /var/backups/mailnora-admin.latest ]] || die "缺少管理员升级备份"
    backup=$(cat /var/backups/mailnora-admin.latest)
    [[ $backup =~ ^/var/backups/mailnora-admin\.[A-Za-z0-9]+$ && -s $backup/app/mailnora && -s $backup/mailnora && -s $backup/mailnora.service && ! -L $backup ]] || die "备份不完整"
    systemctl stop mailnora
    mail_client_config "$backup" restore || { systemctl start mailnora; exit 1; }
    cp -a "$backup/app/." "$app/"
    cp -a "$backup/mailnora" "$envfile"
    cp -a "$backup/mailnora.service" "$unit"
    systemctl daemon-reload
    systemctl start mailnora
    systemctl is-active --quiet mailnora
    echo "已恢复升级前程序和环境文件，保留当前邮件、证书和账号。"
    exit 0
fi
admin_zone=
marker=/run/mailnora-bootstrap
host=
mail_domain=
check_dns=0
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
        --check-dns) check_dns=1 ;;
        --mail-domain)
            [[ $# -ge 2 && -n $2 && -z $mail_domain ]] || die "请指定唯一的邮箱域名"
            mail_domain=$2
            shift ;;
        --admin-domain) [[ $# -ge 2 && -n $2 && -z $admin_zone ]] || die "请指定唯一的管理员邮箱域"; admin_zone=$2; shift ;;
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
# Validate the single-host routing contract before installing packages or changing services.
saved_domain=
if [[ -f $source_env ]]; then
    saved_domain=$(sed -n 's/^MAILNORA_MAIL_DOMAIN=//p' "$source_env")
fi
mail_domain=${mail_domain:-${saved_domain:-${host#*.}}}
mail_domain=${mail_domain,,}
[[ ${#mail_domain} -le 253 && $mail_domain =~ ^($label\.)+$label$ && ! $mail_domain =~ ^[0-9.]+$ ]] ||
    die "请通过 --mail-domain 指定邮箱域名，例如 example.org"
command -v ip >/dev/null || die "iproute2 required"
if [[ $ID == debian ]]; then
    command -v dig >/dev/null || die "Install bind9-dnsutils before DNS verification"
else
    command -v resolvectl >/dev/null || die "systemd-resolved required"
fi
command -v python3 >/dev/null || die "DNS 预检需要 Python 3"
dns_records() {
    if [[ $ID == debian ]]; then
        LC_ALL=C dig +time=5 +tries=2 +noall +answer "$2." "$1" |
            awk -v name="$2." -v kind="$1" 'tolower($1)==tolower(name) && $3=="IN" && $4==kind {
                if (kind=="A") print $5
                else {sub(/[.]$/, "", $6); print $5, tolower($6)}
            }'
        return
    fi
    local answers
    if ! answers=$(LC_ALL=C timeout 15s resolvectl query --protocol=dns --json=short --synthesize=no \
        --cache=no --stale-data=no --zone=no --cname=no --type="$1" "$2."); then
        echo "系统 DNS 无法查询 $2 的 $1 记录或查询超时。" >&2
        return 1
    fi
    # Human-readable output may append a link name to each resource record.
    python3 -I - "$1" "$2" "$answers" <<'PY'
import ipaddress, json, sys

kind, name, answers = sys.argv[1:]
try:
    for line in answers.splitlines():
        rr = json.loads(line)
        key = rr["key"]
        if (key["class"] != 1 or key["name"].rstrip(".").lower() != name.lower()
                or key["type"] != {"A": 1, "MX": 15}[kind]):
            continue
        if kind == "A":
            print(ipaddress.IPv4Address(bytes(rr["address"])))
        else:
            print(int(rr["priority"]), rr["exchange"].rstrip(".").lower() or ".")
except (KeyError, TypeError, ValueError):
    sys.exit(f"无法解析 resolvectl 返回的 {name} {kind} 数据，请检查 systemd 版本。")
PY
}
echo "检查内网 DNS：邮件主机 $host，邮箱域名 $mail_domain"
local_ips=$(ip -o -4 addr show up scope global | awk '$2!="lo" {split($4,a,"/"); print a[1]}')
[[ -n $local_ips ]] || die "未找到本机可用的 IPv4 地址"
failed=0
if addresses=$(dns_records A "$host") && [[ -n $addresses ]]; then
    for addr in $addresses; do
        if grep -Fxq -- "$addr" <<<"$local_ips"; then
            echo "A 通过：$host → $addr"
        else
            echo "A 错误：$host → $addr，不属于本机（${local_ips//$'\n'/ }）" >&2
            failed=1
        fi
    done
else
    echo "A 查询失败或缺失：请将 $host 指向本机 IPv4（${local_ips//$'\n'/ }）" >&2
    failed=1
fi
if mx=$(dns_records MX "$mail_domain") && [[ -n $mx ]] &&
    awk -v host="${host,,}" 'NR==1 || $1<best { best=$1; found=0 }
        $1==best && $2==host { found=1 } END {exit !found}' <<<"$mx"; then
    echo "MX 通过：$mail_domain → $host"
else
    echo "MX 错误：$mail_domain 的最高优先级（最小数值）应指向 $host.，例如 10 $host." >&2
    echo "当前 MX：${mx:-未查到，请检查 DNS 服务器和记录}" >&2
    failed=1
fi
if ((failed)); then
    echo "DNS 当前使用的 DNS 服务器及域路由：" >&2
    if [[ $ID == debian ]]; then grep "^nameserver" /etc/resolv.conf >&2 || true; else
    resolvectl dns >&2 || true
    resolvectl domain >&2 || true
    fi
    die "DNS 预检未通过，请修复后重试。未更改 Mailnora。"
fi
if ((check_dns)); then exit 0; fi
bootstrap=0
if [[ ! -s $config || ! -s $data/CURRENT ]]; then
    [[ ! -e $config && ! -L $config ]] || die "检测到现有配置但缺少 RocksDB，先检查数据盘"
    if [[ -L $data ]]; then die "Use an actual mount, not a symlink"; fi
    if mountpoint -q "$data"; then
        [[ -z $(find "$data" -mindepth 1 -maxdepth 1 ! -name lost+found -print -quit) ]] ||
            die "Mail volume is not empty"
        if [[ -e $data/lost+found || -L $data/lost+found ]]; then
            [[ -d $data/lost+found && ! -L $data/lost+found && -z $(find "$data/lost+found" -mindepth 1 -print -quit) ]] ||
                die "Check recovered files before setup"
        fi
    elif [[ -d $data && -n $(find "$data" -mindepth 1 -print -quit) ]]; then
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
# Administrator delegation is opt-in for an initialized host.
if [[ -n $admin_zone ]]; then
    [[ $admin_zone == "$mail_domain" && $host == "mail.$admin_zone" && -s $config && -s $app/mailnora && -f $unit && -f $data/CURRENT ]] || die "请先完成主域及本地管理员初始化，并核对 --admin-domain"
    systemctl is-active --quiet mailnora || die "升级前请先确认原服务正常"
    python3 -I - "$admin_zone" "$envfile" <<'CHECK_ADMIN'
import json,re,sys,http.client,os,pathlib,ssl
zone,env=sys.argv[1:]
def fail(msg):
    raise SystemExit('管理员接入预检失败，保留原安装和入口。'+msg)
values={}
for line in pathlib.Path(env).read_text().splitlines():
    if not line.strip() or line.lstrip().startswith('#'): continue
    key,_,v=line.strip().partition('=')
    if key in ('MAILNORA_SSO_CONFIG','MAILNORA_PROVISION_HASH','MAILNORA_ADMIN_DOMAIN','SSL_CERT_FILE'):
        if key in values: fail(key+' 重复')
        values[key]=v.strip().strip('"').strip("'")
if not re.fullmatch('[0-9a-f]{64}',values.get('MAILNORA_PROVISION_HASH','')):
    fail('请在 /etc/default/mailnora 核对 MAILNORA_PROVISION_HASH，切勿发送给他人')
if values.get('MAILNORA_ADMIN_DOMAIN',zone)!=zone: fail('已启用其他管理域')
try:
    sso=pathlib.Path(values['MAILNORA_SSO_CONFIG'])
    if not sso.is_absolute():fail('MAILNORA_SSO_CONFIG 需要绝对路径')
    conf=json.loads(sso.read_text())
except Exception:fail('请核对 MAILNORA_SSO_CONFIG 和 OIDC 配置文件')
if conf.get('client_id') not in ('tf-mailnora','tf-stalwart') or not re.fullmatch(re.escape('https://id.')+re.escape(zone)+'/realms/[A-Za-z0-9._-]+',conf.get('issuer','')):
    fail('请核对 issuer 与员工客户端 tf-mailnora')
if any(a.lower()=='admin@'+zone for a in conf.get('accounts',{}).values()):
    fail('存在旧管理员手工绑定，请备份后移除该绑定。禁止绕过审批')
try:
    ctx=ssl.create_default_context(cafile=values.get('SSL_CERT_FILE'))
    host='id.'+zone
    conn=http.client.HTTPSConnection(host,context=ctx,timeout=8)
    conn.request('GET',conf['issuer'].split(host,1)[1]+'/.well-known/openid-configuration')
    r=conn.getresponse()
    if r.status!=200 or json.loads(r.read())['issuer']!=conf['issuer']:fail('认证中心发现文档不匹配')
    conn.close()
    conn=http.client.HTTPSConnection('portal.'+zone,context=ctx,timeout=8)
    # A deliberately unauthorized probe checks routing without revealing proof.
    conn.request('POST','/api/v1/mail-admin/check',json.dumps(dict(issuer=conf['issuer'],subject='00000000-0000-0000-0000-000000000000',issued=1)),{'Content-Type':'application/json'})
    if conn.getresponse().status!=403:fail('授权检查端点对无凭据请求应返回 403，请核对 TrustForge 版本与代理')
except Exception:fail('请检查内网 DNS、证书、Keycloak 及 TrustForge 授权服务')
pathlib.Path('sso-source').write_text(str(sso.resolve(strict=True)))
CHECK_ADMIN
fi
if ! id mailnora >/dev/null 2>&1; then
    useradd --system --user-group --home-dir "$data" --no-create-home --shell /usr/sbin/nologin mailnora
fi
[[ $(id -u mailnora) != 0 && $(id -gn mailnora) == mailnora ]] || die "服务账号冲突"
for path in /opt /srv /srv/mailnora "$app" /etc/default; do
    if [[ ! -d $path ]]; then install -d -m 0755 "$path"; fi
done
if ((bootstrap)) && mountpoint -q "$data"; then
    chown mailnora:mailnora "$data"
    chmod 0700 "$data"
fi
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
if ((migrate)) || [[ $saved_domain != "$mail_domain" ]]; then
    sed -i '/^MAILNORA_MAIL_DOMAIN=/d' "$envfile"
    printf 'MAILNORA_MAIL_DOMAIN=%s\n' "$mail_domain" >> "$envfile"
fi
if ((bootstrap)); then
    touch "$marker"
else
    rm -f "$marker"
    touch "$app/.initialized"
fi
changed=0
if [[ -n $admin_zone ]]; then changed=1; fi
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
        if [[ -n ${backup:-} && -f $backup/sso-source ]]; then mail_client_config "$backup" restore || echo "Check SSO rollback" >&2; fi
        if [[ -f previous/environment ]]; then cp -a previous/environment "$envfile"; fi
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
    if [[ -n $admin_zone ]]; then
        mkdir -p /var/backups
        backup=$(mktemp -d /var/backups/mailnora-admin.XXXXXXXX)
        echo "正在备份到 $backup，期间邮件服务短暂停止"
        cp -a "$app" "$backup/app"
        cp -a "$unit" "$envfile" "$backup/"
        cp -a /etc/mailnora "$backup/config"
        cp -L --preserve=mode,ownership "$(cat sso-source)" "$backup/sso.json"
        cp -a --reflink=auto "$data" "$backup/data"
        cp -a "$envfile" previous/environment
        cp sso-source "$backup/sso-source"
        mail_client_config "$backup" migrate
        sed '/^[[:space:]]*MAILNORA_ADMIN_DOMAIN=/d' "$envfile" > "$backup/new-env"
        printf '\nMAILNORA_ADMIN_DOMAIN=%s\n' "$admin_zone" >> "$backup/new-env"
        install -o root -g root -m 0600 "$backup/new-env" "$envfile"
    fi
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
if [[ -n $admin_zone ]]; then
    python3 -I - "$host" "$admin_zone" <<'ADMIN_READY'
import http.client,ssl,json,sys,time,pathlib
host,zone=sys.argv[1:]
issuer=json.loads(pathlib.Path(pathlib.Path('sso-source').read_text()).read_text())['issuer']
for _ in range(8):
    try:
        c=http.client.HTTPConnection('127.0.0.1',8080,timeout=5) if _ < 4 else http.client.HTTPSConnection(host,timeout=5)
        c.request("GET","/api/sso")
        r=c.getresponse()
        meta=json.loads(r.read())
        if r.status==200 and meta and meta.get("admin_sso") and meta.get("issuer")==issuer and meta.get("client_id")=="tf-mailnora":break
    except Exception:pass
    time.sleep(2)
else:raise SystemExit("管理员 SSO 元数据检查失败")
ADMIN_READY
    printf '%s\n' "$backup" > /var/backups/mailnora-admin.latest
    echo "管理员 SSO 配置通过，请在工作台核对继承权限、独立授权与撤销记录，重新登录后验收。"
fi
trap - ERR
printf '%s\n' "$version" > "$app/.release"
echo "Mailnora $version 已启动并设置开机启动。"
if ((bootstrap)); then
    echo "在本机运行 sudo journalctl -u mailnora -b 获取临时管理员密码。"
    echo "使用 SSH 隧道访问 http://127.0.0.1:8080/admin/ 完成初始化，再按手册重启。"
fi
