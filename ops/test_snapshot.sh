#!/usr/bin/env bash
# Exercise the real Docker volume lifecycle with disposable, synthetic data.
set -euo pipefail
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
src="mailnoracheck$(date +%s)$$"
dest="${src}restore"
export MAIL_HOSTNAME=mail.test MAIL_IMAGE=ubuntu:24.04 ADMIN_PORT=0
cat > "$tmp/fixture.yaml" <<'EOF'
services:
  mail:
    user: "0"
    entrypoint: ["/bin/bash", "-ec"]
    command:
      - |
        chown 2000:2000 /etc/mailnora /var/lib/mailnora
        trap 'exit 0' TERM
        while true; do sleep 1; done
EOF
export COMPOSE_FILE="$PWD/compose.yaml:$tmp/fixture.yaml"
cleanup() {
    docker compose -p "$src" down -v
    docker compose -p "$dest" down -v
    rm -f "$tmp"/{fixture.yaml,copy.tar.gz,copy.tar.gz.sha256}
    rmdir "$tmp"
}
trap cleanup EXIT
docker compose -p "$src" up -d --no-build
docker compose -p "$src" exec -T -u 2000 mail sh -ec '
    echo "{\"@type\":\"RocksDb\",\"path\":\"/var/lib/mailnora/\"}" > /etc/mailnora/config.json
    echo MANIFEST-000001 > /var/lib/mailnora/CURRENT
    echo synthetic > /var/lib/mailnora/MANIFEST-000001
    echo test-mail > /var/lib/mailnora/message'
file="$tmp/copy.tar.gz"
python3 ops/snapshot.py backup "$file" --project "$src"
test -n "$(docker compose -p "$src" ps -q --status running mail)"
python3 ops/snapshot.py verify "$file"
python3 ops/snapshot.py restore "$file" --project "$dest"
test -z "$(docker compose -p "$dest" ps -q --status running mail)"
docker run --rm --network none --user 2000:2000 \
    --volumes-from "$(docker compose -p "$dest" ps -aq mail):ro" ubuntu:24.04 \
    sh -ec 'test "$(cat /var/lib/mailnora/message)" = test-mail && test -s /etc/mailnora/config.json'
if python3 ops/snapshot.py restore "$file" --project "$dest" 2>/dev/null; then exit 1; fi
echo damaged >> "$file"
if python3 ops/snapshot.py verify "$file" 2>/dev/null; then exit 1; fi
docker compose -p "$src" exec -T -u 2000 mail sh -ec 'echo MANIFEST-999999 > /var/lib/mailnora/CURRENT'
if python3 ops/snapshot.py backup "$tmp/broken.tar.gz" --project "$src" 2>/dev/null; then exit 1; fi
test ! -e "$tmp/broken.tar.gz"
test -n "$(docker compose -p "$src" ps -q --status running mail)"
echo "Snapshot tests passed"
