# Publish received RLSU calls for the station word feed

For greybeard-ale, observed at greybeard-ale-public 94bbc11a.

PC-ALE P5 needs to verify that the answerer received a new fixed-channel
Appendix C call addressed to it. The caller can already request the link
with the ordinary operator claim. On the answerer, the receive event stops
before the word log.

- `tools/ale_rlsu.py:224-236` recognizes the scanning call and matching
  call, then emits `CALLED <peer> to=<self> end=<time>`.
- `tools/ale_ctl.py:913-918` keeps the addresses and timing in memory
  and logs `ale-called` with the service. It publishes no call to the
  word log. The later `status.ale.last` outcome can carry
  `protocol=rlsu` (`tools/ale_ctl.py:825-837,1382-1387`).
- `tools/gale_rx.py:1569-1588` publishes words from recording sidecars
  ending in `.ale-hard.jsonl`. The RLSU event never enters that path.

Please publish a documented receive record for each decoded RLSU call,
including protocol, stable start time, end time, caller and called operator
addresses, service and channel label. Keep private numeric mappings local.
A fake endpoint test should show one record for a matching call, none for
a scanning call alone, and no duplicate when the link succeeds.

Coordinate the record format with phoenix_nest_mars. At 87172fde,
`src/appliance-core/src/station_view.cpp:321-340,687-725,752-758` reads
word logs and builds `word_feed.transmissions` from parsed words.
Its serializer (lines 367-385) has no protocol field. The consumer needs
to expose the new record as a distinct RLSU call so a stale event or a
2G call on the same channel cannot satisfy P5.
