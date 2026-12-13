#!/usr/bin/env bash
set -euo pipefail

missing=()
for tool in git cmake make "${CXX:-c++}" ar ranlib mkdir dirname; do
    command -v "$tool" >/dev/null || missing+=("$tool")
done
if (( ${#missing[@]} )); then
    echo "build-core: missing tools: ${missing[*]}" >&2
    exit 1
fi

cd "$(dirname "${BASH_SOURCE[0]}")/.."
export TMPDIR="$PWD/build/tmp"
mkdir -p "$TMPDIR"

git submodule update --init greybeard-ale-public
entry=$(git ls-tree HEAD greybeard-ale-public)
read -r mode type pin path <<< "$entry"
actual=$(git -C greybeard-ale-public rev-parse HEAD)
if [[ $mode != 160000 || $type != commit || $actual != "$pin" ]]; then
    echo "build-core: expected greybeard-ale-public at ${pin:-<missing pin>}, got $actual" >&2
    exit 1
fi

# greybeard-ale-public/README.md, Build (developers)
cmake -S greybeard-ale-public -B build/core
cmake --build build/core
echo "build-core: OK $pin"
