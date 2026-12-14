#!/usr/bin/env bash
# Assemble the builder's root overlay without writing binaries to the source tree.
set -euo pipefail
cd "$(dirname "$0")/.."
export TMPDIR="$PWD/build/tmp"
mkdir -p "$TMPDIR"
browser=${1:?usage: image/stage.sh --config-only|/path/to/native/chromium-directory}
[[ $# == 1 && $(uname -m) == x86_64 ]] || exit 2
for repo in greybeard-ale-public phoenix_nest_mars; do
    [[ $(git rev-parse ":$repo") == "$(git -C "$repo" rev-parse HEAD)" ]] || {
        echo "Initialize $repo at its pinned commit first" >&2
        exit 1
    }
done

cmake -S host -B build/host -DCMAKE_BUILD_TYPE=Release >&2
cmake --build build/host --target pcale-host --parallel "${JOBS:-4}" >&2
profile=$(mktemp -d "$PWD/build/pcale.XXXXXXXX")
cp -a image/profile/. "$profile/"
root=$profile/root
install -m755 build/host/pcale-host "$root/opt/pcale/"
install -Dm644 -t "$root/opt/pcale/screen" screen/{index.html,screen.css,screen.js,core.js}
# image_profile.py removes the stock services before applying the overlay.
units=usr/lib/systemd/system
install -m644 -t "$root/$units" greybeard-ale-public/image/mkosi.extra/"$units"/{gale-repair-captures,ale-engine,ale-scan,ale-lqa}.service
if [[ $browser != --config-only ]]; then
    [[ -x $browser/chromium && $(head -c4 "$browser/chromium") == $'\x7fELF' ]] || {
        echo 'Expected a native Chromium directory including the chromium ELF executable' >&2
        exit 1
    }
    cp -a "$browser/." "$root/usr/lib/chromium"
fi
printf '%s\n' "$profile"
