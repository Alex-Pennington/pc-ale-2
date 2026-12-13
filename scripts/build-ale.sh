#!/usr/bin/env bash
set -euo pipefail

missing=()
for tool in git cmake ctest make "${CXX:-c++}" ar ranlib mkdir dirname mktemp rm; do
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

git submodule update --init phoenix_nest_mars
# Submodule update uses the index, including a staged pin change.
entry=$(git ls-files --stage -- phoenix_nest_mars)
read -r mode pin stage path <<< "$entry"
actual=$(git -C phoenix_nest_mars rev-parse HEAD)
if [[ $mode != 160000 || $stage != 0 || $actual != "$pin" ]]; then
    echo "build-ale: expected phoenix_nest_mars at ${pin:-<missing pin>}, got $actual" >&2
    exit 1
fi

cmake -S phoenix_nest_mars/src/appliance-core -B build/ale -DPNA_ALE_ONLY=ON
cmake --build build/ale
(cd build/ale && ctest --output-on-failure)
echo "build-ale: OK $pin"
