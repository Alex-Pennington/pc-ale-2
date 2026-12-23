# PC-ALE feature audit: what PC-ALE had, what PC-ALE 2.0 has

2026-12-22. The features of the original PC-ALE (Charles Brain, G4GUO, and Steve Hajducek, N2CKH)
checked against pc-ale-2 at this commit and the modem core it now pins through the mARScom index
(station `cb41ec76`, core `d515438`; see README, "Modem core").

## Sources

| Short | What | Where |
|---|---|---|
| **RM** | PC-ALE 1.08 Test Build 3.4 `read-me.txt`, the version history back to v1.062H Build 6 (1,511 lines) | Steve's published build, `www.n2ckh.com/PC_ALE_FORUM/PCALEv108B1000TB3_4_UD.zip` |
| **CV** | CVad channel-occupancy (listen-before-transmit) detector, GPLv3, Brain and Hajducek 2007–2015. The only PC-ALE source Steve has published | `www.n2ckh.com/PC_ALE_FORUM/Channel_Occupancy_Detector_CVad_Visual_Studio_Project_Code.zip` |
| **LIB** | Our library copy: `01_MODEM_CORES/ALE_8FSK/PC_ALE_VX_DSP/source` (PC-ALE VX controller, 1996), plus `02_APPLICATIONS/PC_ALE/DLL_RADIO_TS2000` and `LinuxALE_GPL` | MARS_SOURCE_CODE_LIBRARY (private) |
| **S** | The assembled station (greybeard-ale layout) | `build/marscom/station` after `scripts/assemble-marscom.sh` |
| **P** | The assembled appliance core, `pna_ale` | `build/marscom/station-core/P/src/appliance-core` |

Neither the hflink.com pages nor the n2ckh.com site publish the PC-ALE application source. The
library's VX source is SGC proprietary, so this audit lists only its feature names and quotes none
of its code. The PC-ALE User Guide and Radio Control PDFs that RM refers to were not available.

## Status key

- **Have**: on the PC-ALE 2.0 screen and host today.
- **Core has it**: the pinned station or `pna_ale` does it, but the pc-ale-2 host or screen does
  not expose it. This is pc-ale-2 work.
- **Core lacks it**: neither the station nor the core does it. Per plan §5a this becomes an issue on
  the modem core's repo, not code here.
- **Out by plan**: left out by a settled decision in `docs/plan.md`.
- **N/A**: specific to PC-ALE's Windows build, with no meaning on the appliance.

## Scanning and channels

| PC-ALE feature | Source | PC-ALE 2.0 | Status |
|---|---|---|---|
| Multi-channel scan over scan groups | RM:1438 | ale-scan scans the box's plan; screen shows Scanning, the channel and per-channel LQA | Have |
| QRG channel files, load and export | RM:1288-1291; hflink.com/pcale | `tools/qrg_plan.py` turns MARS-ALE `.qrg` scan groups into an ale-scan plan (S). The plan is written before shipping (plan §8); the operator does not load files | Have, by station file |
| Select scan group from the screen | hflink.com/pcale "Channels > Select Scan Group" | None. The core retired `scanner_plan`: "the scan plan comes from the service tables" (P `docs/api.md` §scanner_hold). The scan set is the tables' and the services worked | Core lacks it, by design |
| Scanner hold and release on a channel | LIB MMI (DWELL); RM Radio Control Panel | `W` holds the scan on the window in hand and releases it (`scanner_hold {window}`, `scanner_release`, #4). The status line shows the window and the seconds left | Have |
| Per-channel TX drive level (PWR%) | RM:73-83 | Not found in S or P | Core lacks it |
| Split frequency or mode per channel | RM:1434-1456 | Radio driver matter (S `tools/radio_drivers.py`); not checked per radio | Unchecked |

## Calls

| PC-ALE feature | Source | PC-ALE 2.0 | Status |
|---|---|---|---|
| Individual call | LIB MMI, LINK_SM | Call button, y dialog, `ale_call_prepare`/`confirm` | Have |
| Answer an incoming call | — | Incoming panel; Answer calls back on the heard channel | Have |
| Net call | LIB ADD_NET, TWRN | A net address has an individual address's form and goes through the same call (P `docs/api.md` "The address: `to`") | Have, untested on air |
| Group call | LIB TWRN | `T` to Group, Space marks contacts, sent as a comma-joined `to` in mark order (P #63, #4) | Have, untested on air |
| AllCall, selective AllCall | LIB CALLS | `T` to AllCall: `@?@`, or `@A@` from the selective field (`K`) (#4) | Have, untested on air |
| AnyCall, selective AnyCall | LIB CALLS, TWAN | `T` to AnyCall: `@@?`, `@@A` or `@AB` from the selective field (#4) | Have, untested on air |
| Wildcard call | LIB TWAN | Refused by the core: "Wildcard calls are not placed" (P `docs/api.md`) | Core lacks it, by design |
| End a link (TWAS) | LIB LINK_SM | End Call sends RELEASE (plan D4) | Have |
| QRZ: show calls to own address even when the link fails | RM:1348-1353 | `word_feed` incoming and the event alerts show calls heard; a failed link's caller stays in Heard | Have, partly |
| LQA poll before a call | RM:147-153; LIB LINK_SM | `P` asks for an LQA poll and `B` for the best channel by LQA on an individual call, shown only when `ale_calls.ale` advertises them; a finished poll is shown both ways (#4) | Have, untested on air |

## Sounding and LQA

| PC-ALE feature | Source | PC-ALE 2.0 | Status |
|---|---|---|---|
| Hear and log other stations' soundings | LIB TXMODULE (TWS/TIS) | `lqa_db` classes words as sounding (S `tools/lqa_db.py:264`); the screen marks soundings on the waterfall and in Heard | Have |
| LQA table by station and channel, BER and SINAD | LIB ALELIB, DB | LQA screen (L), from `heard_stations` | Have |
| Clear the LQA database | LIB DB (reset) | No operator reset. The LQA screen only drops its readings when the controller errors | Gap (unchecked whether the core can) |
| Manual sounding (MAN SOUND) | RM:1344-1347 | No sounding transmit in ale-link's control set (S `src/ale_link.cpp:19-37`) | Core lacks it |
| Single-channel automatic sounding, held off while linked or scanning | RM:108-168 | Same | Core lacks it |
| Answer LQA polls while sounding | RM:147-153 | ale-link answers calls with LQA in the handshake | Have, in links |

## Messages

| PC-ALE feature | Source | PC-ALE 2.0 | Status |
|---|---|---|---|
| AMD receive and list | LIB ALELIB, DB; RM:1425 (100 kept) | Messages panel, UTC stamped | Have |
| AMD send in a call | LIB | Send, behind the y dialog (plan D3) | Have |
| Standalone `amd_send` command | plan §6 | Not on the host; the screen sends AMD as a call with `amd` | Have, by another route |
| DTM text messages with ARQ | LIB DTMFMT, DTMRX; RM:613-615 | `lqa_db` names DTM only as a word class; no DTM send or receive found in S | Core lacks it |
| DBM binary messages with ARQ | LIB DBMFMT, DBMRX; RM:609-611 | Not found in S | Core lacks it |
| MOTD on link | LIB LINK_SM | Not found | Core lacks it |

## Channel access and protection

| PC-ALE feature | Source | PC-ALE 2.0 | Status |
|---|---|---|---|
| Listen before transmit (2G LBT) | RM:101-102, 134-136, 343-344; CV | ale-link's level detector: `--twt-ms` (default 2000), `--busy-db` (default 4), `--busy-max-ms` (S `src/ale_link.cpp:66-71`, `src/ale_link.h:415`, A.5.4.7) | Have, in the core |
| Operator LBT threshold, 25–100 | RM:101-102 | Threshold is a station-file option of ale-link, not on the screen | Have, by station file |
| "Channel Busy" / "Clear" shown to the operator | RM:281-289 | Not shown. ale-link reports it only in its own STATUS text (`wait=busy` while a hold is asked, S `src/ale_link.cpp`); neither the controller nor the core passes it on | Core lacks it (#5) |
| CVad energy detector itself | CV `Vad.cpp`, `dsp.cpp` | ale-link uses its own level detector, not CVad. CVad is GPLv3 and could be offered to the modem core as an alternative | Core differs |
| Linking protection (LP) | LIB LPCM; RM:470-476 | "ale-link has none in basic 2G either" (S `docs/ale-aqc.md:103`) | Core lacks it |
| EMCON / transmit inhibit (SET TRANSMIT ON/OFF) | RM:645-649 | `emcon` in the station file and on the host's allow list | Have |

## Addresses

| PC-ALE feature | Source | PC-ALE 2.0 | Status |
|---|---|---|---|
| Own addresses | LIB DB; hflink.com/pcale | `identity_get`; set before shipping in the station file | Have, by station file |
| Other-station address book (1000) | LIB DB; RM:1427 | Contacts from Heard; favourites file on the image (plan §7). Starred contacts shown | Have, partly |
| Hide test addresses | — | `exclude-addresses` (plan §8) | Have (new) |
| Linked-station list | LIB LINK_SM | Active Call shows the peer, timer and quality | Have |

## Radio, tuner and timing

| PC-ALE feature | Source | PC-ALE 2.0 | Status |
|---|---|---|---|
| CAT control, many radio families | RM:1152-1509; LIB ICOM, KENWOOD, SGC | Station radio drivers (S `tools/radio_drivers.py`, `radio_cat.py`, `cat_guard.py`). The station owns the radio; pc-ale-2 never talks to it | Have, in the station |
| PTT by CAT, DTR or RTS | RM:415-427, 1318-1341 | gale-key, the one keying service (plan §4) | Have, in the station |
| CAT mute and unmute on link | RM:1354-1382 | Not found | Unchecked |
| Radio control panel (manual frequency) | RM:581-587 | None. The operator does not type frequencies (plan §8) | Out by plan |
| LDG AT-200PC tuner | RM:862-944 | Tuner panel (`U`): `tuner_status`, Bypass, and a memory or full tune behind y (`tuner_tune`, 10 W, refused by the core under EMCON). `tuner_set`, `_store`, `_antenna`, `_channel`, `_recall`, `_pre_tx` and `_post_tx` stay refused by the host (#4) | Have, partly |
| GPS time and position (NMEA) | LIB NMEA | `gps_pps.py` (S) disciplines the clock. The status line shows UTC and health; GPS state and position are not shown | Have, partly |
| WWV time | — | `wwv_timecode.py` (S) | Have (new) |
| Radio emulation for third-party programs (REM, RMSBLOCK) | RM:500-514 | None | Out by plan (§1: "It does nothing else") |

## Control, logging and display

| PC-ALE feature | Source | PC-ALE 2.0 | Status |
|---|---|---|---|
| Telnet / serial MMI command set | RM:741-759; LIB MMI | ale-link's TCP control (S `src/ale_link.cpp:19-37`); the screen's WebSocket on 127.0.0.1:4101 | Have, different form |
| CONFIG.DAT, SHUTDOWN.DAT, LINKED.DAT, UNLINKED.DAT, macros | RM:953-1123 | None. Start-up is the image and the station file | Out by plan |
| ALE^Stat reporting to hflink.net | RM:1298-1316 | None | Out by plan |
| Google Earth position report | RM:389-402 | None | N/A |
| Log to disk (.da, .ow) | RM:593-601 | `station_log`, `rx_log`, `rx_raw`, `lqa_db` (allowed on the host); screen has no log view beyond Heard and Messages | Have, partly |
| Tones display | CV read_me | Tone bars above the waterfall | Have |
| Waterfall | none in RM or LIB | Tall scrolling waterfall with channel labels | Have (new) |
| Engineering window | RM:447-449 | None | Gap |
| Help, HELP COMMANDS | RM:1125-1142 | Help panel and Ask (#167) | Have |
| Modem reset button | RM:27 | None | Gap |

## Gaps, by owner

**pc-ale-2 (screen or host) — the core already has it:** done in #4 (2026-12-23): collective calls,
LQA poll and best channel, scanner hold and release, and the operator's tuner calls. Scan-group
choice is retired in the core, and channel busy is not carried by it (moved to #5).

**Modem core (issues on the mARScom repositories, per plan §5a):**

1. Sounding transmit: manual and single-channel automatic, held off while linked or scanning.
2. Linking protection.
3. DTM and DBM data messages.
4. Per-channel TX drive level.
5. A channel-busy (LBT) state the core passes on, from ale-link's level detector.
6. Optionally, the published GPLv3 CVad detector as a second LBT detector beside ale-link's level
   detector.

**Settled out:** radio emulation, macro and event files, ALE^Stat, manual frequency entry, wildcard
calls (refused by the core).

## Limits of this audit

- RM is a test-build history, not a feature manual; features older than v1.062H that it never
  mentions may be missing here.
- The VX library source was read by function names only.
- "Not found" means a search of S and P by name, not a reading of every file.
- Nothing here was tested on air.
