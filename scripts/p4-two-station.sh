#!/usr/bin/env bash
# Coordinator for two dummy-load stations. Station paths are local to this box.
set -euo pipefail
root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
exec python3 "$root/scripts/p4.py" "$@"
