# PC-ALE 2.0 Terminal Appliance: build plan

Draft 4, 2026-12-12. For Alex. Not sent to any agent.

Labels: **read** = I read it in a file at the commit named below. **Inference** = my reasoning, not checked. **Unchecked** = needs a look before anyone builds on it.

## 1. What the box is

A dedicated ALE terminal in the spirit of the original PC-ALE: you switch it on and the ALE screen is there. It scans, hears and logs stations, places and answers 2G and 3G ALE calls, carries AMD text, keeps LQA, and hands the operator a linked channel. It does nothing else.

Left out, as you asked: the message core (phoenix_nest_mars appliance-core: message store, precedence queue, retries and acks), the ACP 127 / 126 / 201 formats, and everything built on them (BBS, forms, nets, routing, receipts, bundles, cipher slot, STANAG 5066 traffic).

## 2. What I read

| Source | Commit | How |
|---|---|---|
| greybeard-ale-public (snapshot of greybeard-ale) | 4a58ad9, 2026-12-11 | git clone, read |
| phoenix_nest_mars, branch feat/appliance-core | d21223e, 2026-12-12 | git clone, read |
| pcale-ui-concept (GitHub name; you called it pc-ale-ui-concept) | ac11e48, 2025-12-22 | git clone, read index.html |
| greybeard-ale (private) | none | **not readable from this chat.** This plan uses the public snapshot, one day old. Private-only changes since 4a58ad9 are unchecked |

## 3. The finding that shapes the plan

gale-web, the operator screen, has exactly one backend: the core. The core serves the built screen from `/opt/gale/web` and the WebSocket `ws://127.0.0.1:4101/ws`, and the build fails if the screen could reach anything else (read: `apps/gale-web/README.md`, `scripts/check-offline.mjs`). The ALE calls the screen uses today (`ale_call_*`, `scanner_*`, `heard_stations`, `word_feed`, `key_*`, `tuner_*`, `steps`) are core commands (read: `apps/gale-web/src/core/core-api.json`; core `docs/api.md`).

The scan set and channel list also come from the core's service tables today: `scanner_plan` is refused, "the scan plan comes from the service tables" (read: core `docs/api.md:1689`).

So leaving out the core means building a small replacement: an **ALE host** that serves the screen and answers only the ALE-side commands. That is the main new work in this plan. The radio programs themselves are already separate and need little change.

## 4. Layers

| Layer | What runs | Source |
|---|---|---|
| Modem core | ale-scan, ale-link, ale3g, gale-rx, gale-key (the one keying service), ldg_tuner, gps_pps, wwv_timecode, lqa_db, health | greybeard-ale-public, pinned submodule, never edited here |
| ALE host (**new**) | one headless program on 127.0.0.1:4101: serves the screen, forwards scanner and link orders, owns the y-dialog grants for keying, keeps the heard list and call log | phoenix_nest_mars, pinned on `feat/appliance-core`, provides the ALE-only library `pna_ale` with ALE, key, tuner, steps, audio and guide code, used unedited |
| Screen | New PC-ALE screen from the concept layout | pcale-ui-concept, new code in pc-ale-2 |
| Box | the factory image, kiosk on tty1, no login, no setup on the unit | greybeard-ale `image/`, `deploy/`, kiosk scripts |

## 5. Keep, use, drop

| Piece | Where | Decision |
|---|---|---|
| ale-scan, ale-link (2G 141B App A, LQA, AMD in a call), ale3g detect/decode/gen, ale-engine | greybeard-ale `src/` | keep |
| openALE receive path, m110 modem | `third_party/` | keep openALE. Keep m110 only if D6 says data or digital voice is in v1 |
| gale-key, gale-rx, ldg_tuner, gps_pps, wwv_timecode, lqa_db, ale_health, cat_guard, station_devices | greybeard-ale `tools/` | keep |
| s5066-node, s5066-channel, SIS | greybeard-ale `src/` | drop (5066 sits under messaging) |
| api_server, json, config, first_start, channels, api_ale, api_key, gale_key, link_monitor, api_steps, api_audio, guide | appliance-core `src/` | Use `pna_ale` from phoenix_nest_mars pinned on `feat/appliance-core`. PR #58 split it from the messaging core and kept api_server and the station-identity and forms parts of first_start and guide in pna_core; pna_ale serves its commands through AleApi and LineServer. Changes they need go to phoenix_nest_mars as issues or PRs |
| core.cpp message store, compose, acp126/127/201, bbs, forms, net, route, records, bundle, parts, codress, received, mars_import, cipher_slot, crypto, keys, digest | appliance-core `src/` | not built: pc-ale-2 links only `pna_ale` |
| stations/draws-pi (Pi + DRAWS hat setup) | phoenix_nest_mars | keep for the Pi build |
| gale-web screens: msg, compose, bbs, forms, net, chat, duty | `apps/gale-web/src/screens` | leave out these screens and their code |
| gale-web screens: main, channels, keys, guide, setup, station, decode, check | same | write the PC-ALE screen new in pc-ale-2 without gale-web code |
| gale-web build guards (offline build check, CSP, test ids, Playwright walk) | `apps/gale-web` | the new screen meets the same requirements with its own code |


## 5a. Modem core: greybeard-ale-public, pinned (Alex, 2026-12-12; 2026-12-13)

Rules from you:
- Every modem core is a git submodule pinned to a commit in the build.
- greybeard-ale is the modem core for all intents and purposes.
- The pinned modem core is greybeard-ale-public, the public repo (Alex, 2026-12-13: "it should have pinned greybeard-ale-public").
- We never write modem code. A modem problem becomes an issue on the core's repo, and we move the pin when a fix lands there and passes our tests.

**Update 2026-12-22: the pins come from the mARScom index.** On 2026-12-19 greybeard-ale-public and
phoenix_nest_mars were archived and their code moved to the mARScom repositories. The maintained
record of which revisions make the station is the mARScom index (`marscom/mARScom`): its
`station-pins.txt` pins each child, and its `station-tree.py` overlays them on the two archived
bases. pc-ale-2 now pins the index and every repository it names as submodules under `marscom/`,
and `scripts/assemble-marscom.sh` builds from the index's assembly only when it equals the index's
`station-candidate.json` (README, "Modem core"). The rules below still hold, with "greybeard-ale-public"
read as "the station the mARScom index assembles". Modem issues go to the mARScom repository that
owns the code (mars-suite takes the issues, per its README).

What this means for PC-ALE 2.0:
- PC-ALE 2.0 lives in its own repo. greybeard-ale-public is a pinned submodule in it. Nothing in this project edits greybeard-ale or greybeard-ale-public.
- greybeard-ale's own third-party cores (openALE, m110-modem, m110b-appc) are greybeard-ale's business. The public snapshot copies them into `third_party` with no `.gitmodules` (read, 4a58ad9). Whether to pin them inside greybeard-ale is a greybeard-ale issue, not PC-ALE work.
- The ALE signaling in greybeard-ale (`src/ale3g_*`, the 8-FSK pieces of `src/ale_link.h`) is part of the modem core and stays there (Alex, 2026-12-12).
- gale-web also sits inside greybeard-ale (`apps/gale-web`). We write the PC-ALE screen new in pc-ale-2 from pcale-ui-concept, using the same core commands and no gale-web code (Alex, 2026-12-13).
- The ALE host is new PC-ALE code. It talks to greybeard-ale's programs only through their existing sockets, logs and command lines.

Things PC-ALE needs from the modem core become issues on greybeard-ale, not our code:

| Need | Why | Issue to file |
|---|---|---|
| Standalone AMD send through ale-link | Messages panel Send (D3) | yes, if ale-link cannot already do it from its command line (unchecked) |
| A gale-key grant for an ALE call or AMD, not only a written burst | keying without the core's outbox | yes, if gale-key cannot already (unchecked) |
| Scanner channel and scan set from a station file, not core service tables | no core in the box | yes, if ale-scan or scan_driver cannot already take one (unchecked) |

## 6. ALE host: the commands it answers

Taken from the core's command list (read: core-api.json). Everything not listed is refused with "not in PC-ALE".

| Group | Commands kept |
|---|---|
| ALE calls | `ale_call_prepare`, `ale_call_confirm`, `ale_call_cancel`, `ale_call_release`, `ale_calls` |
| Scanner | `scanner_status`, `scanner_hold`, `scanner_release`, `scanner_record`, `scanner_trim`, `scanner_plan` (returns the box's scan file, not service tables) |
| Heard and words | `heard_stations`, `word_feed`, `rx_log`, `rx_raw`, `receivers_status` |
| Channels | `channels_list`, `channels_get_full`, `channels_reload` |
| Keying | `key_prepare`, `key_confirm`, `key_cancel`, `key_status`, `keying_settings`, `emcon`, `steps`, `step_prepare`, `step_confirm`, `step_cancel` |
| Tuner | all `tuner_*` |
| Audio | `captures_list`, `capture_audio`, `voice_audio` |
| Station | `status`, `station_health`, `station_log`, `identity_get`, `settings_list`, `setup_status`, `setup_station` |
| Guide | `guide_get`, `guide_list`, `guide_page_get`, `guide_help`, `guide_start` |
| Ask (#167) | `help_ask {question, screen, thread?, choice?}`, same contract as the core's (section 6a) |
| AMD | **new**: `amd_send {to, text}` through a y dialog. ale-link already carries AMD in a call (read: `src/ale_link.h:6`); no core command sends one alone today (Inference from the command list) |

The command names and reply fields stay the same.

## 6a. Ask: the #167 help agent (Alex, 2026-12-12)

greybeard-ale #167 gives the operator an Ask page in GUIDE: a question goes to a help agent and comes back as cited lines. PC-ALE 2.0 carries it.

What exists today (read, phoenix_nest_mars d21223e):
- The core's `help_ask {question, screen, thread?, choice?}` builds a question from what the operator typed, what the screen showed and a read-only set of station facts, and posts it to a local help runner: `help-runner` `127.0.0.1:7381`, POST `/ask`, `help-timeout-s` 330 (core `docs/api.md:202-236`, `src/help_ask.h`).
- It scrubs what it gathers: frequencies and letter-digit words (calls, serials, channel ids) become `[x]` (`help_ask.h`, `scrub`).
- The runner and its rules live in greybeard-guide-agent (private, not read here). The design approved on 2026-12-11 runs `claude -p` read-only on the station host, saves every Q&A in `jobs/<id>/`, kept on the station (mars-helpdesk notes, not checked here).
- The core has a GUIDE-ASK page merged on feat/appliance-core (d21223e, "the GUIDE-ASK page for Ask (#167)").

In the PC-ALE station file, set `help-unit = alpha-01` (use the assigned `alpha-NN`, `gangleri` or `har`). Without it the core refuses Ask before contacting the runner. The optional settings `help-runner = 127.0.0.1:7381` (IPv4 address and port for POST `/ask`) and `help-timeout-s = 330` (1–3600 seconds) show the defaults. The host applies the core scrubber to the question before dispatch. The core passes screen text through, so the screen includes only the displayed ALE state.

For PC-ALE:
- The ALE host answers `help_ask` with the same request and reply fields. The new screen has its own Ask page that uses those fields.
- The facts change. The core sends services, emcon, radios, receivers and errors. PC-ALE has no services, so it sends instead: the ALE state (Idle, Scanning, Incoming, Linked), 2G or 3G, scanning or held, EMCON, radios, receivers and errors. Same scrub rule.
- The runner reads the PC-ALE repo and the pinned greybeard-ale-public, not phoenix_nest_mars. Which repos it reads is set on the runner's command line (`--add-dir`, per mars-helpdesk notes); a PC-ALE runner profile is a greybeard-guide-agent issue, not PC-ALE code.
- Ask never keys and never changes the station; a suggestion it drafts waits for you (same rule as #167).

## 7. The screen

The concept's layout (read: pcale-ui-concept `index.html`):

- Header: state (Idle, Scanning, Incoming, Linked), Settings, Help.
- Left: Incoming (caller, Answer, Decline), then Messages (AMD, sender, time, Send).
- Right: Contacts (stations heard, starred), then Call / Active Call (who, timer, quality, End Call).
- Below: Signal strip (frequency, SNR, SYNC, waterfall).
- Green on black.

gale-web already went through this once as gale-term in text (read: `docs/terminal-plan.md` section 1, `docs/gale-term.md`). So the panel-to-data map exists and is reused:

| Concept panel | Fed by |
|---|---|
| Header state | `scanner_status`, `ale_calls` |
| Incoming | `word_feed` calls to our own address, `ale_calls` |
| Messages | AMD from `word_feed`; Send = `amd_send` |
| Contacts | `heard_stations` (lqa_db), favourites file on the image |
| Call | `ale_call_*` |
| Signal strip | `scanner_status`, last word SINAD and quality, WWV state, `spectrum_latest` |
| Status line | clock, GPS, health |

Every key action stays keyboard-first, every transmit stays behind the y dialog and gale-key.

## 8. Configuration without service tables

The box needs: own address(es), the channel list, the scan set, scan rate, and favourites. Today these come from core service tables.

Proposal: one station file per box, written on munin or saga before the unit ships, read by the ALE host. The operator never types it (your rule: "user input of data is an antipattern", cited in `docs/terminal-plan.md`). Channel values stay out of every repo (CUI rule, same doc).

### Waterfall in station.conf

Set `spectrum = off` in `/etc/pcale/station.conf` and restart pcale-host to save CPU.
The Signal strip shows “Waterfall off” and the screen stops requesting rows.
ale-scan stops computing rows when no other subscriber needs them.
The default is `spectrum = on`. Other values prevent startup.

### Hiding test addresses in station.conf

Set `exclude-addresses = /etc/pcale/exclude-addresses.txt` in `/etc/pcale/station.conf`.
Put one complete ALE address per line in that file. Matching ignores case and
surrounding whitespace. Blank lines and text after `#` are ignored.

The host hides listed stations and drops a whole call or transmission if the
caller or any called address matches. This includes incoming alerts. The logs
and radio operation are unchanged. The host reads the list at startup and
reloads it on the next screen request after its modification time changes.
An unset or blank setting, a missing file or an empty list hides nothing.

## 9. Stages

Each stage ends on a script's exit code (test-harness rule). No stage keys on air; transmit is into dummy loads only.

| Stage | Work | Done when |
|---|---|---|
| P0a | New PC-ALE repo with greybeard-ale-public as a pinned submodule; build greybeard-ale-public from the pin | build passes, `git submodule status` shows the pin |
| P0 | Build `pna_ale` without the messaging core from phoenix_nest_mars pinned on `feat/appliance-core` | build passes, `git submodule status` shows the pin |
| P1 | ALE host skeleton: serves a built screen on 4101, answers `status`, refuses everything else | T0 unit tests pass |
| P2 | Read side: scanner, heard, words, channels, health, guide from the station file and the radio programs | gale-web's stub tests for those commands pass against the real host on the T1 stand |
| P3 | New PC-ALE screen from the concept layout | Playwright walk of Idle, Scanning, Incoming, Linked passes on T1 |
| P4 | Calls: place, answer, end; AMD send and receive; y dialogs through gale-key | two-station 2G call with AMD into dummy loads, scripted |
| P4a | Ask (#167): `help_ask` on the ALE host, PC-ALE facts, GUIDE Ask screen, runner profile reading pc-ale-2 + greybeard-ale-public | one scripted question on T1 gets an `answered` reply with cited lines; runner down gives `not-reachable` |
| P5 | 3G single-channel call | same, 3G |
| P6 | Box: image builds with only these units; kiosk on tty1; power-cut and clock rules from `docs/terminal-plan.md` section 2 | QEMU image test and one real unit boot to the screen with no input |
| P7 | Your evaluation (T3) | your word |

**Deferred (Alex, 2026-12-23).**
- The box image (P6 and anything after it in `image/`) waits until this plan's image part is
  reviewed. On a Raspberry Pi 4 or 5 PC-ALE 2.0 is an appliance, but that is not its only form, and
  in development the image comes last. P6 built and booted in QEMU on the mARScom pin (#6). No
  more image work until the review.
- The snapshot publisher (`tools/pcale-snapshot.mjs`, `docs/snapshot.md`) is not publicly
  available yet. It stays in the tree, but nothing more is built on it, and #9 waits.

## 10. Decisions for you (one at a time)

| # | Question | My pick |
|---|---|---|
| D1 | Repo name for PC-ALE 2.0 and whether it is public from the start | Settled that it is its own repo with greybeard-ale-public pinned (your rule). Name and public or private are yours |
| D2 | Screen: fork gale-web and restyle, or build fresh from the concept | Settled (Alex, 2026-12-13). “Write it new in pc-ale-2” from pcale-ui-concept, with the same core commands and no gale-web code |
| D3 | AMD as a standalone send (a call that carries only AMD) | Settled (Alex, 2026-12-13): yes. Standalone AMD send, behind the y dialog. Keying waits on greybeard-ale#235. |
| D4 | What "linked" gives the operator in v1 | Settled (coordinator, 2026-12-13, from §1): analog SSB voice on the headset. The box hands the operator the linked channel. The ALE host keeps the link open with ale-link's ACTIVITY command until End Call; ale-link's Twa timer would otherwise end an idle link after 30 s (greybeard-ale-public src/ale_link.h:583,972-980). End Call sends RELEASE. |
| D5 | 3G in v1 | Settled (coordinator, 2026-12-13, from §1): 3G in v1. A station runs either 2G ale-link or 3G RLSU, not both (greybeard-ale-public tools/ale_ctl.py:410-417). v1 sets the mode per box in the station file, and running both together is greybeard-ale#237. |
| D6 | Data modem and digital voice in v1 | Settled (coordinator, 2026-12-13, from §1 "It does nothing else"): out of v1. Data and digital voice ride a linked claim, not the ALE call, so leaving them out costs no ALE function. |
| D7 | Waterfall | Built on ale-scan spectrum rows. The host shares one read-only subscription and serves the latest row on the screen WebSocket. `spectrum = off` disables the subscription. |
| D8 | Hardware | Settled (coordinator, 2026-12-13): the terminal is an x86 host of the Gangleri class (the factory image builds and tests amd64; greybeard-ale-public docs/factory-image.md:11-15). A DRAWS Pi serves only as a radio head behind such a host, as on station Har (docs/deploy-station.md:433). It is not the terminal. |
| D9 | Name on the screen | Settled (Alex, 2026-12-13: "steve has approved it"): the screen says "PC-ALE 2.0", with the lineage credit to Charles Brain and Steve Hajducek. |

## 11. Unchecked

- greybeard-guide-agent (runner, protocol, agent rules) is private and not read here; whether the runner takes a PC-ALE profile without code changes.

- What changed in private greybeard-ale since the public snapshot 4a58ad9.
- Settled (Alex, 2026-12-13): "all GPLv3". No code is carved from phoenix_nest_mars; the project uses pinned submodules (Alex, same day: "no code is carves were using pinned submidlues").
- Whether gale-key's grant model works without the core's outbox (it keys "written bursts"; an ALE call or AMD may need a new grant type).
- Licence limits already on record: SDRplay API not redistributable; MELPe code not included.
