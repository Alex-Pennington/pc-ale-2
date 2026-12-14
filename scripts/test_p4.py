"""Offline coordinator tests. Run with python3 scripts/test_p4.py."""
import contextlib
import io
import unittest
from unittest.mock import patch

import p4


class FakeStation:
    def __init__(self, *states, release_error=None, release_why=None, emcon_error=False, heard=True):
        self.states = iter(states)
        self.release_error = release_error
        self.release_why = release_why
        self.emcon_error = emcon_error
        self.commands = []
        self.heard = heard
        self.polls = 0

    def connected(self, config):
        return contextlib.nullcontext(self)

    def ask(self, cmd, **fields):
        self.commands.append((cmd, fields))
        if cmd == "emcon":
            if fields["on"] == "on" and self.emcon_error:
                raise RuntimeError("restore refused")
            return {"emcon": fields["on"] == "on"}
        if cmd == "ale_call_prepare":
            return {"confirm": fields, "prepare_id": "P"}
        if cmd == "ale_call_confirm":
            return {"claim": "C"}
        if cmd == "ale_calls":
            state = next(self.states)
            if isinstance(state, Exception):
                raise state
            why = "no response (2 calls)" if state == "failed" else ""
            return {"calls": [dict(claim="C", state=state, why=why, at=42)]}
        if cmd == "ale_call_release":
            if self.release_error:
                raise RuntimeError(self.release_error)
            if self.release_why is not None:
                return {"ok": True, "released": False, "why": self.release_why}
            return {"released": True}
        if cmd == "word_feed":
            self.polls += 1
            if not self.heard or self.polls == 1:
                return {}
            return {"transmissions": [dict(start=1, called=["dest"], channel="chan")]}
        raise AssertionError(cmd)


class ExerciseTest(unittest.TestCase):
    def run_call(self, caller, status, heard=True, rlsu=False):
        now = 0

        def sleep(seconds):
            nonlocal now
            now += seconds

        answerer = FakeStation(heard=heard)
        output = io.StringIO()
        argv = ["p4.py", "--station-file-caller", "a", "--station-file-answerer", "b",
                "alpha", "bravo", "svc", "dest", "chan"]
        if rlsu:
            argv.insert(1, "--rlsu")
        with patch.object(p4, "Station", side_effect=[caller, answerer]) as station, \
                patch.object(p4.sys, "argv", argv), patch.object(p4.os, "chdir"), \
                patch.object(p4.time, "sleep", sleep), patch.object(p4.time, "monotonic", lambda: now), \
                patch.object(p4.signal, "alarm"), \
                contextlib.redirect_stdout(output):
            result = p4.main()
        summary = output.getvalue().strip()
        self.assertEqual(result, status, summary)
        if rlsu:
            station.assert_called_once()
            self.assertEqual(station.call_args.args[0], "alpha")
            self.assertIn("answerer not checked (RLSU, greybeard-ale #240)", summary)
        self.assertEqual(caller.commands[-1], ("emcon", {"on": "on"}))
        return summary

    def test_rlsu_linked(self):
        caller = FakeStation("calling", "linked")
        summary = self.run_call(caller, 0, rlsu=True)
        self.assertEqual(caller.commands[-2], ("ale_call_release", {"claim": "C"}))
        self.assertRegex(summary, r"linked.*released.*EMCON on.*PASS")

    def test_rlsu_failed(self):
        caller = FakeStation("failed")
        summary = self.run_call(caller, 1, rlsu=True)
        self.assertIn("FAIL claim failed: no response (2 calls)", summary)
        self.assertNotIn("ale_call_release", dict(caller.commands))

    def test_rlsu_teardown_preserves_failure(self):
        @contextlib.contextmanager
        def connected(config):
            yield caller
            raise RuntimeError("stop failed")

        caller = FakeStation("failed")
        caller.connected = connected
        summary = self.run_call(caller, 1, rlsu=True)
        self.assertRegex(summary, r"EMCON on.*teardown error: stop failed.*FAIL claim failed")

    def test_rlsu_refuses_amd(self):
        argv = ["p4.py", "--rlsu", "--station-file-caller", "a", "--station-file-answerer",
                "b", "alpha", "bravo", "svc", "dest", "chan", "message"]
        with patch.object(p4.sys, "argv", argv), patch.object(p4, "Station") as station, \
                contextlib.redirect_stderr(io.StringIO()) as errors, self.assertRaises(SystemExit) as exit:
            p4.main()
        self.assertEqual(exit.exception.code, 2)
        self.assertIn("--rlsu does not support AMD", errors.getvalue())
        station.assert_not_called()

    def test_failed(self):
        caller = FakeStation("failed")
        summary = self.run_call(caller, 1)
        self.assertIn("FAIL claim failed: no response (2 calls)", summary)
        self.assertIn('"at": 42', summary)
        self.assertNotIn("ale_call_release", dict(caller.commands))

    def test_linked_released(self):
        caller = FakeStation("linked")
        summary = self.run_call(caller, 0)
        self.assertIn(("ale_call_release", {"claim": "C"}), caller.commands)
        self.assertRegex(summary, r"linked.*released.*PASS")

    def test_release_pending_ends(self):
        why = "the link is being released (TWAS): the claim ends with it"
        caller = FakeStation("linked", "linked", "linked", "ended", release_why=why)
        summary = self.run_call(caller, 0)
        self.assertIn(f"release pending: {why}", summary)
        self.assertIn("released (ended after 3 s)", summary)
        self.assertRegex(summary, r"EMCON on.*PASS")

    def test_release_pending_timeout(self):
        why = "its send is under way: released when the send ends"
        caller = FakeStation(*(["linked"] * 21), release_why=why)
        summary = self.run_call(caller, 1)
        self.assertIn(f"release pending: {why}", summary)
        self.assertRegex(summary, r"EMCON on.*FAIL claim still linked 20 s after release")

    def test_release_alarm_during_poll(self):
        caller = FakeStation("linked", InterruptedError("SIGALRM"), release_why="releasing")
        summary = self.run_call(caller, 1)
        self.assertRegex(summary, r"EMCON on.*FAIL claim still linked 20 s after release")

    def test_release_without_reason(self):
        caller = FakeStation("linked", release_why="")
        self.assertIn("FAIL claim not released", self.run_call(caller, 1))

    def test_not_held(self):
        caller = FakeStation("linked", release_error="claim C is not held")
        self.assertRegex(self.run_call(caller, 0), r"already ended.*not held.*PASS")

    def test_linked_then_ended(self):
        caller = FakeStation("linked", "ended")
        summary = self.run_call(caller, 1, heard=False)
        self.assertRegex(summary, r"linked.*FAIL claim ended")
        self.assertNotIn("ale_call_release", dict(caller.commands))

    def test_poll_error_survives_both_cleanup_errors(self):
        caller = FakeStation(TimeoutError("poll failed"), release_error="release refused",
                             emcon_error=True)
        self.assertRegex(self.run_call(caller, 1),
                         r"release refused.*restore refused.*FAIL poll failed")

    def test_cleanup_preserves_failure(self):
        caller = FakeStation("failed", emcon_error=True)
        self.assertRegex(self.run_call(caller, 1), r"restore refused.*FAIL claim failed")
        caller = FakeStation("linked", release_error="release refused", emcon_error=True)
        self.assertRegex(self.run_call(caller, 1), r"restore refused.*FAIL release refused")


if __name__ == "__main__":
    unittest.main()
