#!/usr/bin/env bash
# Debian 13.8: scoped upgrade for the v0.0.15 service binary.
set -euo pipefail
umask 077
[[ $EUID == 0 ]] || { echo "Run with sudo"; exit 1; }
exec 9>/run/mailnora-install.lock
flock -n 9 || exit 1
app=/opt/mailnora
old=v0.0.15
new=v0.0.16
backup=/var/backups/mailnora-webui-v0.0.15
[[ -s $app/webui.zip && -s $app/.release && ! -L $app/webui.zip ]]
systemctl cat mailnora | grep -F 'MAILNORA_WEBUI_PATH=/opt/mailnora/webui.zip' >/dev/null
tmp=$(mktemp -d "$app/.webui.XXXXXXXX")
trap 'rm -rf -- "$tmp"' EXIT
switch_ui(){
    install -m 0644 "$1" "$tmp/webui.zip"
    printf '%s\n' "$2" > "$tmp/.release"
    mv -f "$tmp/webui.zip" "$app/webui.zip"
    mv -f "$tmp/.release" "$app/.release"
    systemctl restart mailnora
}
if [[ ${1:-} == --rollback ]]; then
    [[ $(cat "$app/.release") == "$new" && -s $backup/webui.zip ]]
    switch_ui "$backup/webui.zip" "$old"
    echo "Restored $old"
    exit
fi
[[ $# == 0 ]]
systemctl is-active --quiet mailnora
cd "$(dirname "$(realpath "$0")")"
name=mailnora-$new-linux-amd64
read -r digest file < "$name.tar.gz.sha256"
[[ $file == "$name.tar.gz" && $digest =~ ^[a-f0-9]{64}$ ]]
printf '%s  %s\n' "$digest" "$file" | sha256sum -c -
tar -xOzf "$file" "$name/mailnora" | cmp - "$app/mailnora" || { echo "Server differs. Use full installer after review."; exit 1; }
tar -xOzf "$file" "$name/webui.zip" > "$tmp/new.zip"
python3 - "$tmp/new.zip" <<'PY'
import sys, zipfile
with zipfile.ZipFile(sys.argv[1]) as z:
    if z.testzip() or not {'index.html','mailnora-app.json'} <= set(z.namelist()):
        raise SystemExit('Invalid WebUI')
PY
if [[ $(cat "$app/.release") == "$new" ]] && cmp -s "$app/webui.zip" "$tmp/new.zip"; then echo "Already installed"; exit; fi
[[ $(cat "$app/.release") == "$old" ]] || { echo "Expected $old"; exit 1; }
if [[ ! -e $backup ]]; then
    mkdir -m 0700 "$backup"
    cp -a "$app/webui.zip" "$backup/"
fi
cmp "$app/webui.zip" "$backup/webui.zip"
restore(){
    trap - ERR
    echo "Upgrade failed. Restoring $old" >&2
    switch_ui "$backup/webui.zip" "$old"
    exit 1
}
set -E
trap restore ERR
switch_ui "$tmp/new.zip" "$new"
python3 - <<'PY'
import http.client, time
for _ in range(20):
    try:
        c=http.client.HTTPConnection('127.0.0.1',8080,timeout=3)
        c.request('GET','/api/sso')
        if c.getresponse().status==200: break
    except OSError: pass
    time.sleep(1)
else: raise SystemExit('Local API not ready')
PY
systemctl is-active --quiet mailnora
trap - ERR
echo "Mailnora $new installed. Previous WebUI: $backup"
