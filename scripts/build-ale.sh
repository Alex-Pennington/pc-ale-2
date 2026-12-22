#!/usr/bin/env bash
set -euo pipefail

missing=()
for tool in git python3 cmake ctest make "${CXX:-c++}" ar ranlib mkdir dirname mktemp rm; do
    command -v "$tool" >/dev/null || missing+=("$tool")
done
if (( ${#missing[@]} )); then
    echo "build-ale: missing tools: ${missing[*]}" >&2
    exit 1
fi

cd "$(dirname "${BASH_SOURCE[0]}")/.."

# Keep Unix socket paths short even in deeply nested worktrees.
mkdir -p "$HOME/.cache/pc-ale-2-t"
TMPDIR=$(mktemp -d "$HOME/.cache/pc-ale-2-t/XXXXXX")
export TMPDIR
trap 'rm -rf -- "$TMPDIR"' EXIT

# The ALE library comes from the mARScom index pins (scripts/assemble-marscom.sh).
scripts/assemble-marscom.sh
core=build/marscom/station-core/P
pin=$(git -C "$core" rev-parse HEAD)

cmake -S "$core/src/appliance-core" -B build/ale -DPNA_ALE_ONLY=ON
cmake --build build/ale
(cd build/ale && ctest --output-on-failure)
echo "build-ale: OK $pin"
