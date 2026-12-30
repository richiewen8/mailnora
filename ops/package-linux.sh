#!/usr/bin/env bash
# Package the server and UI from a locally built release image.
set -euo pipefail
cd "$(dirname "$0")/.."
version=${1:?Usage: bash ops/package-linux.sh v1.1.1 OUTPUT_DIR}
[[ "$version" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]
out=$(realpath "${2:?Supply an existing output directory}")
image=$(docker image inspect --format '{{.Id}}' "${MAIL_IMAGE:-mailnora:local}")
test "$(docker image inspect --format '{{.Architecture}}' "$image")" = amd64
name="mailnora-$version-linux-amd64"
tmp=$(mktemp -d)
cid=$(docker create --network none "$image")
trap 'docker rm "$cid" >/dev/null; rm -rf -- "${tmp:?}"' EXIT
dir="$tmp/$name"
mkdir "$dir"
docker cp "$cid:/usr/local/bin/mailnora" "$dir/mailnora"
docker cp "$cid:/usr/local/share/mailnora/webui.zip" "$dir/webui.zip"
cp ops/{mailnora.service,physical-host.md,workspace.md,install-ubuntu.sh,mailcheck.py} LICENSE "$dir/"
cp -r server/LICENSES "$dir/"
printf '%s\n%s\n' "$version" "${MAIL_SOURCE:-https://github.com/richiewen8/mailnora/tree/$version}" > "$dir/SOURCE"
find "$dir" -type d -exec chmod 755 {} +
find "$dir" -type f -exec chmod 644 {} +
chmod 755 "$dir/mailnora"
tar --owner=0 --group=0 -C "$tmp" -czf "$out/$name.tar.gz" "$name"
cd "$out"
sha256sum "$name.tar.gz" > "$name.tar.gz.sha256"

# The offline kit contains the unchanged, checksummed release archive.
target=${MAIL_TARGET:-debian-13}
[[ $target == debian-13 || $target == ubuntu-26.04 ]]
kit="mailnora-$version-$target-amd64-offline"
mkdir "$tmp/$kit"
cp "$name.tar.gz" "$name.tar.gz.sha256" "$dir/physical-host.md" "$dir/workspace.md" "$dir/install-ubuntu.sh" "$tmp/$kit/"
cp "$dir/install-ubuntu.sh" install-ubuntu.sh
if [[ $target == debian-13 ]]; then
    if [[ $version == v0.0.16 ]]; then cp ops/upgrade-webui-016.sh "$tmp/$kit/"; fi
    mv "$tmp/$kit/install-ubuntu.sh" "$tmp/$kit/install-debian.sh"
fi
tar --owner=0 --group=0 -C "$tmp" -cf "$kit.tar" "$kit"
sha256sum "$kit.tar" > "$kit.tar.sha256"
