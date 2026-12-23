# Publishing a PC-ALE snapshot

**Deferred (Alex, 2026-12-23): not publicly available yet.** Nothing more is built on it for now.
The image enables the unit by mistake, so it restart-loops at boot (#9). That waits with it.

Run with Node 20. The client uses the built-in HTTP upgrade and a minimal
RFC 6455 client over the TCP socket. It needs no npm packages or experimental flags.

```sh
node tools/pcale-snapshot.mjs --url https://example.invalid/snapshot \
  --host-port 4101 --interval 2 --full-every 30
```

Only `--url` is required. The other values shown are defaults, with times in
seconds. Choose a trusted receiver. The entire read output, including settings,
leaves the station.

The systemd unit is disabled by default and outside the preset. For opt-in
use, provide Node 20 at `/usr/bin/node`, install `tools/pcale-snapshot.mjs` at
`/opt/pcale/pcale-snapshot.mjs` readable by `gale`, and set
`SNAPSHOT_URL=https://example.invalid/snapshot` in `/etc/pcale/snapshot.env`
with the actual receiver URL. Then run `systemctl enable --now pcale-snapshot.service`.

## Wire contract

Every two seconds the client opens `ws://127.0.0.1:4101/ws` with Host
`127.0.0.1:4101` and Origin `http://127.0.0.1:4101`, substituting the configured
port throughout. It sends exactly six requests of the form
`{"cmd":"scanner_status","rid":1}`, one per key below with distinct numeric IDs.

The outbound HTTP POST uses `Content-Type: application/json` without an
authorization header or redirects. The empty objects stand for complete host
replies, including their original `rid` and any `ok:false` errors. The timestamp
is Unix seconds with fractional precision.

```json
{
  "v": 1,
  "t": 1700000000.125,
  "replies": {
    "scanner_status": {},
    "ale_calls": {},
    "word_feed": {},
    "heard_stations": {},
    "station_health": {},
    "settings_list": {}
  }
}
```

Each POST contains all six replies. A change since the last successful POST
triggers a send, ignoring only each reply's top-level `rid`. Unchanged data
refreshes every 30 seconds. Bodies over 256 KB (262144 UTF-8 bytes) are dropped.

An unavailable host or incomplete poll produces no POST. Local polling
continues every two seconds even during receiver failures. Only one POST may
be outstanding. A non-2xx response or network failure drops the body and
doubles the posting interval from 2 to 4, 8, 16, 32 and finally 60 seconds.
Each attempt uses fresh data. A 2xx restores normal timing. State changes
and failure reasons go to stderr once per transition.
