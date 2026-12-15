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
