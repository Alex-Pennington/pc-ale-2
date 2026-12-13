# Modem core capabilities against PC-ALE needs

Read at `greybeard-ale-public/` pin `94bbc11a6d23b5ab2fa2b55fa8da81081356d80b`. All source paths below are relative to that directory.

## Q1. Can the UI read a live spectrum?

**PARTLY.** The bundled openALE demodulator offers an in-process C++ callback. It delivers 1,025 floating-point dBFS bins covering 0–4 kHz of audio about ten times per second. The callback receives the bins, count and spacing in Hz (`third_party/openALE/include/Modem/spectrum_analyser.h:35-44,52-53`, `third_party/openALE/src/Modem/spectrum_analyser.cpp:107-124`).

`third_party/openALE/include/Modem/ale2g_modem.h:147-148`

```cpp
* Spectrum callback — fired ~10 times/second from the audio thread.
* bins[k] = power spectral density in dBFS at k * hz_per_bin Hz (1025 bins, ≈3.9 Hz each).
```

`ale-scan` links this library (`CMakeLists.txt:13-17,34`). A repository-wide search for `set_spectrum_callback` finds only its definition at `third_party/openALE/include/Modem/ale2g_modem.h:162`. The scanner lists no spectrum output or subscription (`src/ale_scan.cpp:70-155`). Its capture detector also computes an FFT internally for band power and flatness (`src/data_capture.h:212-215,235-241`).

**Inference:** PC-ALE cannot read live bins through the existing scanner CLI, logs or control socket.

**Issue needed on greybeard-ale:** yes — expose a live spectrum stream from `ale-scan` with channel identification and bin spacing for the Signal strip.

## Q2. Can ale-link send a call carrying only AMD?

**YES.** Start `ale-link --self OWN --no-lqa` with continuous mono s16le receive audio on stdin and a consumer for transmit audio on stdout. Send the line `LINK PEER AMD TEXT` followed by a newline to the default TCP control socket at `127.0.0.1:4790`. Substitute the addresses and message. The socket supplies the message, and `--no-lqa` omits the optional LQA command (`src/ale_link.cpp:9-22,73,244,509-547`).

`src/ale_link.h:1240-1242`

```cpp
if (!hs_amd_.empty()) {
    auto a = amd_words(hs_amd_);
    w.insert(w.end(), a.begin(), a.end());
```

This starts a normal link handshake with AMD as the only payload. No messaging core is involved in constructing the call. Use a new link request. An existing link returns LINKED immediately and a duplicate queued request is ignored (`src/ale_link.h:749-755,1234-1245`). Text is uppercased, filtered to ASCII 0x20–0x5F and truncated to 90 characters (`src/ale_link.h:1207-1214`). Radio keying is separate (`src/ale_link.cpp:3-6`).

**Issue needed on greybeard-ale:** no — the existing LINK command carries AMD in the initial call.

## Q3. Can gale-key authorize an outgoing call or AMD without the outbox?

**PARTLY.** The controller already keys outgoing ALE calls as written WAV frames. It starts `ale-link` with the outbox as its transmit directory, checks the frame location and orders one key per frame under a radio claim (`tools/ale_ctl.py:5-8,464-465,585,1026-1037,1168-1169`).

`tools/ale_ctl.py:1168-1169`

```python
if os.path.dirname(os.path.abspath(path)) != os.path.abspath(self.outbox()):
    return "the frame is not in the outbox"
```

- Per-send authorization uses operator confirmation or a local operator order from the controller (`tools/gale_key.py:3093-3108`).
- Standing grants are per service. For an automatic outgoing link the controller selects the first sorted granted mode among `routing`, `machine` and `auto_qsl`. Operator calls use local control (`tools/ale_ctl.py:665-674,814-823`).
- The two remaining modes are `ale` for answering an individual call to this station and `ale_follow_on` for an individual in-link AQC reply. Neither grants an outgoing AMD send (`tools/services.py:39-44`, `tools/gale_key.py:238,2993-2998,3017-3029`).

**Inference:** The existing controller path provides neither a dedicated AMD grant nor an outbox-free way for PC-ALE to key a call.

**Issue needed on greybeard-ale:** yes — provide an authorized path for operator-initiated ALE calls and AMD frames without the messaging core’s outbox.

## Q4. Can a plain file supply the channels and scan set?

**YES.** Run `ale-scan --plan FILE` directly. It opens a whitespace-delimited text plan and reads the scan windows itself (`src/ale_scan.cpp:72,217-218,235-241,304-318,2087,2230`). Each `window CENTER_HZ DIAL_HZ ...` line defines a tuning window and its scanned channels.

`src/ale_scan.cpp:306-308`

```cpp
s >> w.center_hz;
double d;
while (s >> d) w.dials_hz.push_back(d);
```

For a single service, supply `service NAME` in the plan or `--default-service NAME` on the command line. Optional `chan HZ LABEL SERVICE [plus] [auto]` lines describe channels already in windows. Multiple services require a service assignment for each dial and one service per window. The plan also accepts `rate`, `bw_khz`, `dwell` and `scan_rate` (`src/ale_scan.cpp:172-182,238-241,259-271,278-295,332-351`).

This is a scanner plan. Receive identities use a separate `--own FILE`. The controller’s `scan_driver` still builds plans from service tables (`src/ale_scan.cpp:150-154`, `tools/scan_driver.py:404-410`).

**Issue needed on greybeard-ale:** no — the existing plan format covers the channel list and scan set directly.
