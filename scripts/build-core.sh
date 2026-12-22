#!/usr/bin/env bash
set -euo pipefail

missing=()
for tool in git python3 cmake make "${CXX:-c++}" ar ranlib mkdir dirname; do
    command -v "$tool" >/dev/null || missing+=("$tool")
done
if (( ${#missing[@]} )); then
    echo "build-core: missing tools: ${missing[*]}" >&2
    exit 1
fi

cd "$(dirname "${BASH_SOURCE[0]}")/.."
export TMPDIR="$PWD/build/tmp"
mkdir -p "$TMPDIR"

# The modem core comes from the mARScom index pins (scripts/assemble-marscom.sh).
scripts/assemble-marscom.sh
station=build/marscom/station
pin=$(git -C "$station" rev-parse HEAD)

# build/marscom/station/README.md, Build (developers)
cmake -S "$station" -B build/core
cmake --build build/core
echo "build-core: OK $pin"
