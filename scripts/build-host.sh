#!/usr/bin/env bash
set -euo pipefail

missing=()
for tool in git python3 cmake ctest make "${CXX:-c++}" ar ranlib mkdir dirname mktemp rm; do
    command -v "$tool" >/dev/null || missing+=("$tool")
done
if (( ${#missing[@]} )); then
    echo "build-host: missing tools: ${missing[*]}" >&2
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

cmake -S host -B build/host -DPCALE_CORE_DIR="$PWD/$core/src/appliance-core"
cmake --build build/host
(cd build/host && ctest --output-on-failure)
echo "build-host: OK core $pin"
