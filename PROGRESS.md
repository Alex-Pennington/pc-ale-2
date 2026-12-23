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

## 2026-12-23 — pool job web-1222-d462 (issue #6, image build and boot on the mARScom pin)

**What changed.** No source change. Issue #6 is verified: the P6 image builds and boots on the
mARScom-index pin (index 32b5744, station cb41ec76, core d515438), with the tree at `b3e8fc2`.
`.claude/settings.json` drops the blanket `Bash(sudo:*)` deny (Alex, 2026-12-23).

**Verified**, on do-compute host ondemand-1 (c-8, KVM, Ubuntu 24.04.5), inputs a fresh clone of
`pool/web-1222-d462` from the Saga bare:
- `scripts/assemble-marscom.sh`: `OK index 32b5744… station cb41ec76… core d515438…`.
- Chromium: Linux Mint's `.deb`, `159.0.8154.112~linuxmint1+mint22.3`, sha256 `afa9121d…c2c7`,
  fetched by apt from `packages.linuxmint.com zena`, checked against the packaged
  `linuxmint-keyring` 2022.06.21 (`dpkg -V` clean on gangleri). `ldd`: 0 libraries not found.
- `build_image.sh --profile "$profile" --work-dir "$PWD/build" --ssh-key build/test_id.pub`:
  exit 0, `done in 337 s`, root-verity slots 206.0 MiB beside the 3,072 MiB root slots.
- `image/test/qemu-boot.sh build/image/gale-terminal.raw build/test_id`: exit 0,
  `PASS: WebSocket ok:true and kiosk active for 10s, terminal and core absent`.
- Guest probe in a second boot: `findmnt /` gives `/dev/mapper/root ro`, `dmsetup ls --target verity`
  lists `root`, `systemctl --failed` is empty, gale-kiosk active with 0 restarts.

**Learned.**
- `image/stage.sh` needs Mint's Chromium (as `install_gale_kiosk.sh` requires). Debian trixie's
  build lacks libraries on the Ubuntu 24.04 base (`libopenh264.so.8`, `libjpeg.so.62`,
  `libpulse.so.0` and more), and the kiosk launcher then exits 127 in a restart loop.
- The build host needs `mtools`, `dosfstools`, `fdisk` and `zstd` beside QEMU and OVMF. A failed
  build leaves `build/buildvm/seed.img.part`, and the next run stops on it: clear `build/buildvm`.
- A Codex pool job cannot run this build: the pool's default booking is 2 GiB (`MemoryMax`), the
  build VM needs about 12 GiB, and no pool host had 16 GiB free.

**Found, not fixed.** `pcale-snapshot.service` (from `codex/pcale-snapshot-1217`) restarts in a
loop on every boot: the image has no `node`, and no `/etc/pcale/snapshot.env`. The boot test does
not check it. Not filed yet.

**Next.** Merge `pool/web-1222-d462` into main. Closes #6.

**Sessions started:** Codex pool jobs codex-pcale-boot6-1222-435e (stopped, no /dev/kvm access;
fixed by adding rayven to munin's kvm group) and codex-pcale-boot6b-1223-59ae (killed by its 2 GiB
memory limit). Both finished. do-compute ondemand-1: destroyed, charged $0.25, confirmed gone.

## 2026-12-23 — pool job web-1222-d462 (#4, expose what the pinned core has)

**What changed.**
- Host (`host/handler.cpp`): admits `scanner_hold`, `scanner_release`, `tuner_status`,
  `tuner_bypass` and `tuner_tune`. `tuner_tune` transmits; the core takes it only with `confirm`
  `Y`, off EMCON, at most 25 W, and not while transmit is pinned to a WAV. `tuner_set`, `_store`,
  `_antenna`, `_channel`, `_recall`, `_pre_tx`, `_post_tx`, `scanner_record`, `scanner_trim` and
  `scanner_plan` stay refused.
- Screen:
  - `T` cycles the call type: Individual, Group (Space marks contacts, called in mark order),
    AllCall and AnyCall (global, or selective characters from the field `K` opens).
  - `P` (LQA poll) and `B` (best channel by LQA) on an individual call, shown only when
    `ale_calls.ale` advertises them, never sent with AMD. A finished poll shows both ways.
  - `W` holds the scan on the window in hand and releases it. Window 0 (no visit) can't be held.
  - `U` opens the Tuner panel: status, Bypass, and a memory or full tune behind y.
  - `[hidden]` now wins over `.row`'s `display: flex`.
- `docs/pcale-feature-audit.md` updated. Scan-group choice is retired in the core ("the scan plan
  comes from the service tables"). Channel busy is not carried by the core (ale-link's STATUS only),
  so it moved to the modem-core list (#5).

**Verified** on munin, Node 22.24.0:
- `scripts/build-host.sh`: `100% tests passed, 0 tests failed out of 4`. The fake controller
  receives `scan_hold` and `scan_release`. With no tuner socket, `tuner_status` answers not fitted,
  and `tuner_bypass` and `tuner_tune` are refused by the core, not the host.
- `cd screen && npm test`: offline check, contract check for 17 commands, `15 passed`.
- `node test/run.mjs --real`: `1 passed, 2 skipped`.
- `node host/test/gale-web.mjs`: `23 live reads passed`. `node --test tools/pcale-snapshot.test.mjs`:
  pass 5. `python3 scripts/test_p4.py`: OK. `build-core.sh` and `build-ale.sh`: OK.
- Merged with skirnir's small-screen fix (`2d1f041`, the waterfall scales to the window). Its test
  that no panel runs under the waterfall passes with the new controls: `16 passed`.

**Not done.** Nothing tested on air. The image was not rebuilt (Alex: the image comes last in
development).

## 2026-12-23 — pool job web-1222-d462 (deferrals)

**Decided (Alex).** The snapshot publisher is deferred: it is not publicly available yet, and #9
waits with it. The PC-ALE box image is deferred until its plan is reviewed. Both are recorded in
`docs/plan.md` (above §10), `docs/snapshot.md` and `image/README.md`. No code changed.

## 2026-12-23 — pool job web-1222-d462 (wrap)

**What changed this session.** All of it is on `main` (37a81d7), listed in the entries above:
the mARScom pin and feature audit (PR #7, lead's work), #6 verified (PR #10), #4 delivered
(PR #11), the snapshot publisher and box image deferred (PR #12). Since the #4 entry, #5 is filed
on the mARScom repositories (Alex's OK): mARScom-link#11 sounding transmit, #12 linking
protection, #13 DTM and DBM, #14 channel busy, #15 CVad, and mARScom-station#56 per-channel TX
drive. pc-ale-2#5 is closed with links to them.

**Verified**, on munin with the tree at `main` 37a81d7, Node 22.24.0:
- `bash -n` on `scripts/*.sh`, `image/stage.sh`, `image/test/qemu-boot.sh`: exit 0 each.
- `scripts/build-host.sh`: `100% tests passed, 0 tests failed out of 4`, `build-host: OK`.
- `scripts/build-core.sh`: `build-core: OK cb41ec76…`. `scripts/build-ale.sh`: `100% tests
  passed, 0 tests failed out of 2`.
- `python3 scripts/test_p4.py`: `Ran 14 tests`, `OK`.
- `node host/test/gale-web.mjs`: `23 live reads passed`, `gale-web contract passed`.
- `cd screen && npm test`: offline check, contract check for 17 commands, `16 passed`.
  `node test/run.mjs --real`: `1 passed, 2 skipped` (the existing fixmes).
- `node --test tools/pcale-snapshot.test.mjs`: pass 5, fail 0.

**Next.**
- P7, Alex's evaluation of the host and screen.
- pc-ale-2#9 stays open, deferred with the snapshot publisher (Alex). The fix when it returns: ship
  the unit disabled, as `docs/snapshot.md` says.
- The box image waits for its plan's review (Alex). Add a guest check that no enabled unit is stuck
  in auto-restart when the image work resumes.
- The smaller audit gaps, after P7: clear LQA, engineering window, modem reset, GPS state, log view.
- Each mARScom issue above, when it lands and reaches the index pin, is exposed the way #4 was.

**Sessions started:** Codex pool jobs codex-pcale-boot6-1222-435e and codex-pcale-boot6b-1223-59ae
(finished; no /dev/kvm access, then a 2 GiB memory limit). do-compute ondemand-1 (destroyed,
$0.25, confirmed gone). No workers running.
