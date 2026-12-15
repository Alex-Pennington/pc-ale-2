#!/usr/bin/env bash
set -euo pipefail
if [[ $# != 2 || ! -s $1 || ! -f $2 ]]; then
    echo "usage: $0 IMAGE.raw SSH_IDENTITY" >&2
    exit 2
fi
disk=$(realpath "$1")
identity=$(realpath "$2")
cd "$(dirname "$0")/../.."
export TMPDIR="$PWD/build/tmp"
mkdir -p "$TMPDIR"
run=$(mktemp -d "$PWD/build/qemu.XXXXXXXX")
echo "QEMU logs in $run"
cp /usr/share/OVMF/OVMF_VARS_4M.fd "$run/vars.fd"
qemu-img create -q -f qcow2 -F raw -b "$disk" "$run/guest.qcow2"
port=$(python3 -I -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])')
accel=(-accel tcg -cpu max)
if [[ -r /dev/kvm && -w /dev/kvm ]]; then accel=(-accel kvm -cpu host); fi
# Isolated slirp, no routing to host or stations. Only SSH forwarded on loopback.
qemu-system-x86_64 -machine q35 "${accel[@]}" -m 4096 -smp 4 -no-reboot \
    -drive if=pflash,format=raw,readonly=on,file=/usr/share/OVMF/OVMF_CODE_4M.fd \
    -drive if=pflash,format=raw,file="$run/vars.fd" \
    -drive if=virtio,format=qcow2,file="$run/guest.qcow2" \
    -nic user,model=virtio-net-pci,restrict=on,hostfwd=tcp:127.0.0.1:"$port"-:22 \
    -vga virtio -display none -monitor none -serial file:"$run/serial.log" \
    >"$run/qemu.log" 2>&1 &
pid=$!
# shellcheck disable=SC2317 # Called by the EXIT trap.
cleanup() {
    kill "$pid" 2>/dev/null || true
    wait "$pid" || true
}
trap cleanup EXIT
ssh_guest=(ssh -F /dev/null -q -o BatchMode=yes -o IdentitiesOnly=yes -o ConnectTimeout=4
    -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile="$run/known_hosts"
    -p "$port" -i "$identity" root@127.0.0.1)
until (( SECONDS >= 240 )); do
    kill -0 "$pid" || exit 1
    if timeout 8 "${ssh_guest[@]}" true; then
        timeout 120 "${ssh_guest[@]}" python3 -I - < image/test/guest.py
        exit 0
    fi
    sleep 2
done
echo "Guest SSH did not become ready" >&2
exit 1
