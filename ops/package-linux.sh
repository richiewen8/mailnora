#!/usr/bin/env bash
# Package the server and UI from a locally built release image.
set -euo pipefail
cd "$(dirname "$0")/.."
version=${1:?Usage: bash ops/package-linux.sh v1.0.0 OUTPUT_DIR}
[[ "$version" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]
out=$(realpath "${2:?Supply an existing output directory}")
image=$(docker image inspect --format '{{.Id}}' "${MAIL_IMAGE:-trustforge-mail:local}")
test "$(docker image inspect --format '{{.Architecture}}' "$image")" = amd64
name="trustforge-mail-$version-linux-amd64"
tmp=$(mktemp -d)
cid=$(docker create --network none "$image")
trap 'docker rm "$cid" >/dev/null; rm -rf -- "${tmp:?}"' EXIT
dir="$tmp/$name"
mkdir "$dir"
docker cp "$cid:/usr/local/bin/stalwart" "$dir/stalwart"
docker cp "$cid:/usr/local/share/trustforge/webui.zip" "$dir/webui.zip"
cp ops/{trustforge-mail.service,physical-host.md,install-ubuntu.sh,mailcheck.py} LICENSE "$dir/"
cp -r stalwart/LICENSES "$dir/"
printf '%s\n%s\n' "$version" "https://github.com/richiewen8/trustforge-mail/tree/$version" > "$dir/SOURCE"
find "$dir" -type d -exec chmod 755 {} +
find "$dir" -type f -exec chmod 644 {} +
chmod 755 "$dir/stalwart"
tar --owner=0 --group=0 -C "$tmp" -czf "$out/$name.tar.gz" "$name"
cd "$out"
sha256sum "$name.tar.gz" > "$name.tar.gz.sha256"
