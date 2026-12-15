"""Apply one GPS PPS correction per boot without delaying the kiosk."""
import json
import time
from pathlib import Path


def correction(sample, now):
    if (sample["fix"] is True and sample["source"] == "pps"
            and 0 <= sample["pps_age_s"] < 3
            and 0 <= now - sample["host_ns"] < 2_000_000_000):
        return round(sample["host_minus_utc_ms"] * 1_000_000)


if __name__ == "__main__":
    print("clock not set", flush=True)
    while True:
        try:
            sample = json.loads(Path("/run/pcale-gps/status.json").read_text())
            delta = correction(sample, time.time_ns())
        except (FileNotFoundError, KeyError, TypeError, ValueError):
            delta = None
        if delta is not None:
            time.clock_settime_ns(time.CLOCK_REALTIME, time.time_ns() - delta)
            break
        time.sleep(1)
