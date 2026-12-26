#!/usr/bin/env bash
# Run inside the disposable QEMU test image. No host ports or host credentials.
set -euo pipefail
ssh-keygen -q -t ed25519 -N '' -f key
printf '#cloud-config\nssh_authorized_keys:\n  - %s\n' "$(cat key.pub)" > user-data
cloud-localds seed.img user-data
qemu-img create -q -f qcow2 -F qcow2 -b base.img guest.img 10G
qemu-system-x86_64 -enable-kvm -cpu host -m 3072 -smp 2 -display none -serial file:boot.log \
    -drive file=guest.img,if=virtio -drive file=seed.img,format=raw,if=virtio \
    -nic user,model=virtio-net-pci,hostfwd=tcp:127.0.0.1:2222-:22 &
pid=$!
trap 'kill "$pid" 2>/dev/null || true' EXIT
args=(-i key -o BatchMode=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=4)
guest() { ssh "${args[@]}" -p 2222 ubuntu@127.0.0.1 "$@"; }
copy() { scp "${args[@]}" -P 2222 "$@" ubuntu@127.0.0.1:; }
wait_guest() {
    for _ in {1..90}; do
        if guest true 2>/dev/null; then return; fi
        sleep 2
    done
    tail -25 boot.log
    exit 1
}
wait_guest
guest 'cloud-init status --wait; cat /etc/os-release | head -2'
if [[ -d /legacy ]]; then
    copy /legacy/install-ubuntu.sh /legacy/*.tar.gz /legacy/*.sha256 /ops/test_delivery.py /ops/mailcheck.py
    guest 'sudo bash install-ubuntu.sh mail.example.test --package *.tar.gz'
    guest 'sudo bash -se' <<'LEGACY'
service=$(sed -n 's|^unit=/etc/systemd/system/\(.*\).service$|\1|p' install-ubuntu.sh)
config=$(sed -n 's/^config=//p' install-ubuntu.sh)
test -n "$service" && test -s "/etc/systemd/system/$service.service"
password=$(journalctl -u "$service" -b -o cat | awk '/password: / {p=$NF} END {print p}')
printf '{"bootstrap":"%s"}' "$password" | python3 test_delivery.py >/root/mail-state
rm "/run/$service-bootstrap"
systemctl restart "$service"
python3 test_delivery.py legacy </root/mail-state >/root/sent
systemctl disable --now "$service"
sha256sum "$config" >/root/old.sha
LEGACY
    copy /ops/install-ubuntu.sh /candidate/mailnora-*.tar.gz /candidate/mailnora-*.tar.gz.sha256
    guest 'sudo bash -se' <<'CHECK'
bash install-ubuntu.sh --migrate --package mailnora-*.tar.gz
sha256sum -c /root/old.sha
systemctl is-active mailnora
python3 test_delivery.py </root/sent >/dev/null
curl -fsS http://127.0.0.1:8080/admin/ | grep -qi Mailnora
echo "Migration and existing mailbox passed"
CHECK
    exit 0
fi
copy /ops/install-ubuntu.sh
if [[ -d /candidate ]]; then
    copy /candidate/*-offline.tar /candidate/*-offline.tar.sha256
    guest 'bash -se' <<'KIT'
sha256sum -c *-offline.tar.sha256
tar -xf *-offline.tar
if sudo bash install-ubuntu.sh --offline mail.example.test; then exit 1; fi
kit=$(echo ./*-offline)
pkg=$(echo "$kit"/*.tar.gz)
ln "$pkg" "$kit/mailnora-v0.0.0-linux-amd64.tar.gz"
if sudo bash "$kit/install-ubuntu.sh" --offline mail.example.test; then exit 1; fi
unlink "$kit/mailnora-v0.0.0-linux-amd64.tar.gz"
mv "$pkg.sha256" "$pkg.check"
if sudo bash "$kit/install-ubuntu.sh" --package "$pkg" mail.example.test; then exit 1; fi
mv "$pkg.check" "$pkg.sha256"
sudo bash "$kit/install-ubuntu.sh" --offline mail.example.test
cp ./*-offline/*.tar.gz ./*-offline/*.tar.gz.sha256 .
cp ./*-offline/install-ubuntu.sh .
KIT
else
    guest 'sudo bash install-ubuntu.sh mail.example.test'
fi
guest 'sudo bash -se' <<'CHECK'
systemctl is-enabled mailnora
systemctl is-active mailnora
curl -fsS http://127.0.0.1:8080/admin/ | grep -qi Mailnora
ss -ltn | grep '127.0.0.1:8080'
before=$(systemctl show mailnora -p MainPID)
if compgen -G '*.tar.gz' >/dev/null; then
    bash install-ubuntu.sh --package *.tar.gz
    sed -i 's/^[0-9a-f]*/bad/' *.tar.gz.sha256
    if bash install-ubuntu.sh --package *.tar.gz; then exit 1; fi
else
    bash install-ubuntu.sh
fi
test "$before" = "$(systemctl show mailnora -p MainPID)"
echo "Reinstall preserved the running service"
CHECK
copy /ops/test_delivery.py /ops/mailcheck.py
guest 'sudo bash -se' <<'CHECK'
password=$(journalctl -u mailnora -b -o cat | awk '/password: / {p=$NF} END {print p}')
printf '{"bootstrap":"%s"}' "$password" | python3 test_delivery.py > /root/mail-state
rm /run/mailnora-bootstrap
systemctl restart mailnora
python3 test_delivery.py </root/mail-state >/root/sent
sha256sum /etc/mailnora/config.json >/root/config.sha
echo "Delivery passed"
CHECK
guest 'sudo reboot' || true
sleep 8
wait_guest
guest 'sudo bash -se' <<'CHECK'
for _ in {1..90}; do
    if systemctl is-active --quiet mailnora; then break; fi
    sleep 2
done
systemctl is-active mailnora
sha256sum -c /root/config.sha
if compgen -G '*.tar.gz' >/dev/null; then
    sha256sum *.tar.gz > "$(echo *.tar.gz).sha256"
    bash install-ubuntu.sh --package *.tar.gz
    sha256sum -c /root/config.sha
fi
python3 test_delivery.py </root/sent >/dev/null
echo "Ubuntu systemd reboot and mailbox persistence passed"
CHECK

if [[ -f /ops/test-ubuntu/portal.py && -d /candidate ]]; then
    copy /ops/test-ubuntu/portal.py
    guest 'sudo env MAILNORA_DISPOSABLE_TEST=1 python3 portal.py' || {
        guest 'sudo journalctl -u mailnora -n 80 -o cat | grep -Ei "portal SSO|failed|error|panic" | grep -viE "password|secret|token" | tail -15'
        exit 1
    }
fi
