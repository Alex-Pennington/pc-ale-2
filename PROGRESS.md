# pc-ale-2 progress

## 2026-12-15 — tyr-pc-ale-2-orchestrator-1215-0142 (P6)

**What changed.** `greybeard-ale-public` is pinned to 7ab3ac4e, public `main` and the merge of
public PR #90, which carries greybeard-ale#242 (root-verity slot sized from the root slot). Codex
lane job `p6-pin-7ab3ac4e` made the re-pin on `codex/p6-pin-7ab3ac4e` from `codex/p6-boot-pr89`.
It was merged `--no-ff` into main with the P6 profile (`image/`) and the `screen/screen.js`
unset-clock indicator, then pushed to saga. pc-ale-2#1 is closed.

**Verified**, on do-compute host ondemand-1 (c-8, KVM), with the tree at the merged branch:
- `greybeard-ale-public/scripts/build_image.sh --profile "$profile" --work-dir "$PWD/build" --ssh-key build/test_id.pub`:
  exit 0, `done in 408 s`, root-verity slots 206.0 MiB beside the 3,072 MiB root slots.
- `image/test/qemu-boot.sh build/image/gale-terminal.raw build/test_id`: exit 0,
  `PASS: WebSocket ok:true and kiosk active for 10s, terminal and core absent`.
- Guest probe in a second boot: `findmnt /` gives `/dev/mapper/root ro`, `dmsetup ls --target verity`
  lists `root`, `systemctl --failed` is empty.
- Guest probe in a third boot: the `gale-boot-check.service` ExecStart run by hand,
  `GALE-BOOT-CHECK OK pcale-host.service gale-kiosk.service ws://127.0.0.1:4101/ws`, exit 0. On a
  factory entry the unit is not pulled in; it runs only on a counted entry.
- `scripts/build-host.sh`: `100% tests passed, 0 tests failed out of 3`, `build-host: OK`.
- `python3 scripts/test_p4.py`: `Ran 14 tests`, `OK`.
- `cd screen && npm test` under Node 22.24.0: `4 passed`. Playwright refuses Node 18.

**Next.** P7, Alex's evaluation. No follow-ups filed.

**Sessions started:** none. The re-pin ran as a one-shot Codex job on Munin; it has finished.
The do-compute host is deleted (`do-compute down 1`, confirmed gone).

**Tokens:** 64 requests; 134 input, 147,261 cache-write, 7,013,645 cache-read and 28,104 output
tokens; peak context 147,263; 0 compactions; no workers. `weekly-tokens.py` exited 1 after writing
its JSON.

## 2026-12-22 — pool job web-pc-ale-2-main-1222-2389 (modem pins, PC-ALE audit)

**What changed.** greybeard-ale-public and phoenix_nest_mars were archived on 2026-12-19. The
modem core is now pinned through the mARScom index. `marscom/mARScom` (the index) and every
repository it assembles from are submodules under `marscom/`. The eight children sit at the
index's `station-pins.txt`. The two archived bases sit at `station-candidate.json` `base` and
`core_base`. New `scripts/assemble-marscom.sh` checks every pin against the index, runs the
index's `station-tree.py`, and refuses any result that differs from the index's release candidate
(station and core commits and trees). `build-core.sh`, `build-host.sh`, `build-ale.sh`,
`image/stage.sh`, `host/CMakeLists.txt` (`PCALE_CORE_DIR`), `screen/test/check.mjs` and
`host/test/gale-web.mjs` read `build/marscom/`. The host test checks `status.usage` and the absence
of `status.cap` (phoenix_nest_mars #66). New `docs/pcale-feature-audit.md` compares original PC-ALE
with pc-ale-2 and the pinned core. Its sources are Steve's published v1.08 TB3.4 notes, the GPLv3
CVad source and the library's PC-ALE VX source. README and plan §5a describe the new pinning.

**Verified:**
- `scripts/assemble-marscom.sh`: `OK index 32b5744… station cb41ec76… core d515438…`. The same
  result comes from a fresh clone of saga after `git submodule update --init -- marscom`.
- With a drifted `marscom/mARScom-modem` pin staged, the script exits 1 and names both SHAs.
- `scripts/build-host.sh`: `100% tests passed, 0 tests failed out of 4`.
- `scripts/build-core.sh`: `build-core: OK cb41ec76…`, 0 errors.
- `scripts/build-ale.sh`: `100% tests passed, 0 tests failed out of 2`.
- `python3 scripts/test_p4.py`: `Ran 14 tests`, `OK`.
- Under Node 22.24.0:
  - `node host/test/gale-web.mjs`: `23 live reads passed`, `gale-web contract passed`.
  - `cd screen && npm test`: `11 passed`.
  - `node test/run.mjs --real`: `1 passed, 2 skipped`. The skips are the existing fixmes.
  - `node --test tools/pcale-snapshot.test.mjs`: pass 5, fail 0.
- `image/stage.sh --config-only` exits 0, and `build_image.sh --config-only` exits 0.
- `bash -n` exits 0 on every touched script.

**Next.**
- pc-ale-2#4: expose collective calls, LQA poll, and the scanner and tuner commands the core has.
- pc-ale-2#5: raise the modem-core gaps (sounding TX, LP, DTM/DBM, TX drive, CVad) upstream.
  Needs Alex's word for public filing.
- pc-ale-2#6: full image build and QEMU boot on the new pin.

## 2026-12-22 — Codex pool job (issue #6, image build and boot on the mARScom pin)

**Blocked at preflight on `munin`** at `94cdd72`. The worker could neither read
nor write `/dev/kvm`. The existence check exited 0, and the read and write
checks each exited 1. `ls -l /dev/kvm` and `id -nG` both exited 0.
The device was `crw-rw----+`, owned by `root:kvm`, and the worker's groups
did not include `kvm`.

```bash
export TMPDIR="$PWD/build/tmp"
mkdir -p "$TMPDIR"
for flag in -e -r -w; do test "$flag" /dev/kvm; echo "$flag $?"; done
awk '/^MemAvailable:/ {print; exit ($2 < 16777216)}' /proc/meminfo; echo "ram $?"
df -B1 --output=avail build | awk 'NR==2 {print; exit ($1 < 32212254720)}'; echo "disk $?"
for tool in qemu-system-x86_64 qemu-img ssh python3; do command -v "$tool"; echo "$tool $?"; done
find /usr/share -iname '*ovmf*4m*.fd' -print; echo "firmware search $?"
ls -l /dev/kvm
id -nG
```

The RAM and disk checks both exited 0 with 30,009,552 KiB available RAM
and 235,625,025,536 bytes free on the build filesystem. All four tool
lookups exited 0. The firmware search exited 0 and found
`OVMF_CODE_4M.fd` and `OVMF_VARS_4M.fd` under `/usr/share/OVMF/`.

Stopped before assembly and Chromium download. No package versions or
hashes were collected. Staging, image build and QEMU boot did not run.
Issue #6 remains open pending a run with read/write access to KVM.
