# PC-ALE 2.0 factory image (amd64)

**Deferred (Alex, 2026-12-23): no image work until the image part of `docs/plan.md` is reviewed.**
The last verified build and QEMU boot is in PROGRESS.md (2026-12-23, #6).

Run from the PC-ALE checkout. The source profile targets greybeard-ale #241.
PR #87 at `663a1d1` reads only `status_url` in `scripts/image_profile.py`.
Do not build or bless an image using an HTTP substitute. A successful GET of
the screen says nothing about the host's command handler.

## Prepare and inspect

Use an amd64 Ubuntu 24.04 build host with CMake, a C++17 compiler, SQLite
development files and the factory prerequisites. Keep the host binary compatible
with the Noble runtime. The builder copies a finished payload into the guest
([factory-image.md, lines 99–125](../build/marscom/station/docs/factory-image.md#L99-L125)).

```sh
scripts/assemble-marscom.sh   # the station and core from the mARScom index pins
export TMPDIR="$PWD/build/tmp"
mkdir -p "$TMPDIR"
profile=$(image/stage.sh --config-only)
build/marscom/station/scripts/build_image.sh --profile "$profile" --work-dir "$PWD/build" --config-only
```

Staging copies `profile/` into a new directory under `build/`, builds only
`pcale-host` with `pna_ale`, and installs the four runtime screen files. It
restores the pin's capture repair, engine, scanner and LQA units because the
profile interface removes the factory services. The scanner launcher can
wait without a radio. The controller, keying, tuner and link tools ship
without an active transmit path. The TEST1 placeholder starts with EMCON on
and supplies no controller, key or link socket. There is no station plan,
gale-term or appliance-core.

The preset starts the host as `gale` on loopback and the builder installs
Cage and the Chromium launcher on tty1. Counted boots must keep both services
stable, Chromium running and the WebSocket command returning JSON
`{"ok":true}` (additional fields allowed) throughout the stability window.
The factory defaults are ten seconds within ninety
([profile_boot_check.py, lines 41–65](../build/marscom/station/scripts/profile_boot_check.py#L41-L65)).

## Power loss and time

Line references below are at the PR #87 pin; these files are unchanged in the
assembled station `cb41ec76`. Links resolve after `scripts/assemble-marscom.sh`.

* [terminal-plan.md, lines 176–188](../build/marscom/station/docs/terminal-plan.md#L176-L188)
  and [factory-image.md, lines 232–260](../build/marscom/station/docs/factory-image.md#L232-L260)
  specify read-only verified root, volatile system state and journal replay
  on the ext4 data volume at `/var/lib/gale`. The host reads and stores station
  data under `local/`. Repair runs with `--idle-mins 0` before both capture
  writers. Both require successful repair. The pinned LQA follower retains
  SQLite rollback journaling and resumes from its saved word offset.
* [terminal-plan.md, lines 189–199](../build/marscom/station/docs/terminal-plan.md#L189-L199)
  and [factory-image.md, lines 906–908](../build/marscom/station/docs/factory-image.md#L906-L908)
  describe an unreliable RTC and a measurement-only GPS tool. The profile
  runs that tool against `/dev/gale-gps` and gives only the clock helper
  `CAP_SYS_TIME` to apply one fresh PPS correction. Neither blocks the kiosk.
  The screen shows “clock not set” until a fresh GPS fix with a PPS offset
  under one second. The scanner and host share boot-local WWV state in
  `/run/pcale-wwv` so an old fix cannot survive reboot. The screen shows sync
  minutes when supplied. Live WWV acquisition requires the absent external
  `wwv_live` input ([factory-image.md, line 467](../build/marscom/station/docs/factory-image.md#L467)).
  Shipping `wwv_timecode.py` alone cannot start live synchronization.

## Build and boot after the builder accepts WebSocket status

Supply a trusted, unpacked native amd64 Chromium directory in
`CHROMIUM_DIR`, including the `chromium` ELF executable, sandbox, libraries,
locales and resources. Check that distribution's dependencies against
`packages` in the profile. The config-only staging mode omits the browser.
Use a dedicated test SSH identity with its public file outside the repository.
The factory enables root SSH only for builds given that public file.
Allow 12 GiB for the build VM plus host headroom.

```sh
profile=$(image/stage.sh "$CHROMIUM_DIR")
build/marscom/station/scripts/build_image.sh --profile "$profile" --work-dir "$PWD/build" --ssh-key "$TEST_IDENTITY.pub"
image/test/qemu-boot.sh build/image/gale-terminal.raw "$TEST_IDENTITY"
```

The test needs QEMU x86, qemu-img, OVMF (4M), OpenSSH and Python 3.
It uses disposable firmware variables and a qcow2 overlay under `build/qemu.*/`.
There is no radio passthrough. Restricted user networking permits the local
SSH forward and prevents station access. The guest checks loaded units and
installed paths for both excluded programs. It then samples the loopback
WebSocket, kiosk unit and Chromium process for ten consecutive seconds.
Exit zero means these checks passed. Check the printed run directory for
serial and QEMU logs on failure. Screen appearance, GPS and physical power
cuts still need a hardware test.
