#!/usr/bin/env bash
# All test mail remains inside temporary network namespaces with loopback only.
set -Eeuo pipefail
trap 'echo "Delivery test failed at line $LINENO" >&2' ERR
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
src="mailnoradelivery$(date +%s)$$"
dest="${src}restore"
native="${src}native"
export MAIL_HOSTNAME=mail.example.test
cat > "$tmp/isolated.yaml" <<'EOF'
services:
  mail:
    network_mode: none
    ports: !reset []
    restart: "no"
EOF
export COMPOSE_FILE="$PWD/compose.yaml:$tmp/isolated.yaml"
cleanup() {
    docker compose -p "$src" down -v
    docker compose -p "$dest" down -v
    docker compose -p "$native" down -v
    rm -rf -- "${tmp:?}"
}
trap cleanup EXIT
probe() {
    local cid
    cid=$(docker compose -p "$1" ps -q mail)
    test "$(docker inspect -f '{{.HostConfig.NetworkMode}}' "$cid")" = none
    docker run --rm -i --network "container:$cid" -v "$PWD/ops:/checks:ro" \
        python:3.13-slim python -B /checks/test_delivery.py "${2:-}"
}
docker compose -p "$src" up -d --no-build
for _ in {1..60}; do
    password=$(docker compose -p "$src" logs --no-color mail | awk '/password: / && !seen++ {print $NF}')
    if [[ -z "$(docker compose -p "$src" ps -q mail)" ]]; then
        docker compose -p "$src" logs --no-color mail | grep -viE 'password|secret|token' | tail -10 >&2
        exit 1
    fi
    if [[ -n "$password" ]]; then break; fi
    sleep 1
done
test -n "$password"
state=$(printf '{"bootstrap":"%s"}' "$password" | probe "$src")
docker compose -p "$src" restart mail
state=$(probe "$src" <<<"$state")
echo "SMTP submission and IMAP delivery passed"
python3 ops/snapshot.py backup "$tmp/mail.tar.gz" --project "$src"
python3 ops/snapshot.py restore "$tmp/mail.tar.gz" --project "$dest"
docker compose -p "$dest" start mail
probe "$dest" <<<"$state" >/dev/null
echo "Recovered the original Message-ID from the restored mailbox"
probe "$src" backup <<<"$state" >/dev/null
for _ in {1..90}; do
    if docker compose -p "$src" exec -T mail sh -c 'test -s /var/log/mailnora/testbackup/backup-*/manifest.json' 2>/dev/null; then break; fi
    sleep 1
done
docker compose -p "$src" cp mail:/etc/mailnora/config.json "$tmp/config.json"
docker compose -p "$src" cp mail:/var/log/mailnora/testbackup "$tmp/online"
chmod -R a+rX "$tmp/online"
python3 ops/snapshot.py restore-native "$tmp/online" --config "$tmp/config.json" --project "$native"
docker compose -p "$native" start mail
probe "$native" <<<"$state" >/dev/null
echo "Recovered the same message from the online backup"
