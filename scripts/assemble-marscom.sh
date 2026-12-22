#!/usr/bin/env bash
# Assemble the modem core and the ALE library from the mARScom index pins.
#
# The mARScom index (marscom/mARScom) is the maintained source of truth for the
# station's revisions. Its station-pins.txt names one commit for every child
# repository, and its station-tree.py overlays those children onto the two
# archived bases (greybeard-ale-public, phoenix_nest_mars) at the commits it
# names. station-candidate.json records the commit and tree of the result.
#
# This script:
#   1. checks every submodule under marscom/ is the commit the index pins;
#   2. runs the index's own station-tree.py in a fresh build/marscom workspace;
#   3. fails unless the assembled station and core match station-candidate.json.
#
# Output: build/marscom/station        (greybeard-ale layout: modem core, image)
#         build/marscom/station-core/P (phoenix_nest_mars layout: pna_ale)
# Moving the pin means moving marscom/mARScom and its children together.
set -euo pipefail

missing=()
for tool in git python3 mktemp; do
    command -v "$tool" >/dev/null || missing+=("$tool")
done
if (( ${#missing[@]} )); then
    echo "assemble-marscom: missing tools: ${missing[*]}" >&2
    exit 1
fi

cd "$(dirname "${BASH_SOURCE[0]}")/.."
top=$PWD
index=marscom/mARScom
out=build/marscom

pinned() {  # the commit this repo's index (including a staged change) pins at path $1
    local mode sha stage path
    read -r mode sha stage path <<< "$(git ls-files --stage -- "$1")"
    [[ ${mode:-} == 160000 && ${stage:-} == 0 ]] || { echo "assemble-marscom: $1 is not a pinned submodule" >&2; exit 1; }
    printf '%s\n' "$sha"
}

git submodule update --init -- marscom
for path in marscom/*/; do
    path=${path%/}
    actual=$(git -C "$path" rev-parse HEAD)
    [[ $actual == "$(pinned "$path")" ]] || {
        echo "assemble-marscom: $path is at $actual, not its pin $(pinned "$path")" >&2
        exit 1
    }
done

# Every child must be the commit the index pins: the index decides, not this repo.
while read -r repo sha; do
    [[ -n $repo ]] || continue
    [[ -d marscom/$repo ]] || { echo "assemble-marscom: the index pins $repo, which marscom/ lacks" >&2; exit 1; }
    [[ $(pinned "marscom/$repo") == "$sha" ]] || {
        echo "assemble-marscom: marscom/$repo is pinned to $(pinned "marscom/$repo"), the index pins $sha" >&2
        exit 1
    }
done < "$index/station-pins.txt"

field() {  # field $1 of the index's station-candidate.json
    python3 -IB -c 'import json,sys; print(json.load(open(sys.argv[1]))[sys.argv[2]])' \
        "$index/station-candidate.json" "$1"
}
for pair in "greybeard-ale-public base" "phoenix_nest_mars core_base"; do
    read -r repo key <<< "$pair"
    [[ $(pinned "marscom/$repo") == "$(field "$key")" ]] || {
        echo "assemble-marscom: marscom/$repo is pinned to $(pinned "marscom/$repo"), the index assembles from $(field "$key")" >&2
        exit 1
    }
done

# station-tree.py wants a fresh workspace of clean, remote-less clones at the pins.
mkdir -p build
work=$(mktemp -d "$top/build/marscom.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
for path in marscom/*/; do
    repo=$(basename "$path")
    [[ $repo == mARScom ]] && continue
    sha=$(pinned "marscom/$repo")
    git clone -q --no-checkout "$path" "$work/$repo"
    git -C "$work/$repo" fetch -q "$top/$path" "$sha"
    git -C "$work/$repo" checkout -q --detach "$sha"
    git -C "$work/$repo" branch -q pc-ale-pin "$sha"
    git -C "$work/$repo" remote remove origin
done
python3 -B "$index/station-tree.py" "$work" > "$work/assembled.txt"

read -r _ station_commit station_tree <<< "$(sed -n 1p "$work/assembled.txt")"
read -r _ core_commit core_tree <<< "$(sed -n 2p "$work/assembled.txt")"
for pair in "station_commit commit" "station_tree tree" "core_commit core_commit" "core_tree core_tree"; do
    read -r var key <<< "$pair"
    [[ ${!var} == "$(field "$key")" ]] || {
        echo "assemble-marscom: assembled $key ${!var}, the index's release candidate has $(field "$key")" >&2
        exit 1
    }
done

rm -rf -- "$out"
mkdir -p "$out/station-core"
mv "$work/station" "$out/station"
mv "$work/station-core/P" "$out/station-core/P"
echo "assemble-marscom: OK index $(pinned "$index") station $station_commit core $core_commit"
