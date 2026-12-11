import importlib.util
import io
import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch


spec = importlib.util.spec_from_file_location("herdr_status", Path(__file__).with_name("herdr-status.py"))
hook = importlib.util.module_from_spec(spec)
spec.loader.exec_module(hook)


class CursorStatusTests(unittest.TestCase):
    def setUp(self):
        profile = tempfile.TemporaryDirectory()
        self.addCleanup(profile.cleanup)
        environment = patch.dict(os.environ, {"HOME": profile.name, "HC_TERMINAL_ID": "t1"})
        environment.start()
        self.addCleanup(environment.stop)
        self.reports = []
        reporter = patch.object(hook, "report_status", self.reports.append)
        reporter.start()
        self.addCleanup(reporter.stop)

    def event(self, name, generation=None, **fields):
        payload = dict(hook_event_name=name, conversation_id="chat", generation_id=generation, **fields)
        with patch("sys.stdin", io.StringIO(json.dumps(payload))):
            hook.main()

    def test_queued_turns_stay_working_until_the_last_stop(self):
        self.event("sessionStart", "chat")
        for generation in ("first", "second", "third"):
            self.event("beforeSubmitPrompt", generation)
        with patch.object(hook, "prompt_is_idle", return_value=False):
            self.event("stop", "first", status="completed")
            self.event("stop", "second", status="aborted")
        self.event("stop", "third", status="error")
        self.event("stop", "first", status="completed")
        self.event("sessionEnd", "chat")
        self.assertEqual(self.reports, ["idle", "working", "working", "working", "error", "clear"])

    def test_withdrawn_follow_up_allows_the_active_generation_to_finish(self):
        self.event("beforeSubmitPrompt", "first")
        self.event("beforeSubmitPrompt", "withdrawn")
        with patch.object(hook, "prompt_is_idle", return_value=True):
            self.event("stop", "first", status="completed")
        self.assertEqual(self.reports, ["working", "working", "done"])

    def test_other_terminal_and_subagent_do_not_replace_the_generation(self):
        self.event("beforeSubmitPrompt", "one")
        with patch.dict(os.environ, {"HC_TERMINAL_ID": "t2"}):
            self.event("beforeSubmitPrompt", "two")
        self.event("beforeSubmitPrompt", "child", subagent_id="child")
        with patch.object(hook, "prompt_is_idle", side_effect=AssertionError):
            self.event("stop", "one", status="aborted")
        self.assertEqual(self.reports, ["working", "working", "idle"])

    def test_older_payloads_without_generation_ids(self):
        self.event("beforeSubmitPrompt")
        self.event("stop", status="completed")
        self.assertEqual(self.reports, ["working", "done"])

    def test_only_a_visible_idle_input_confirms_withdrawal(self):
        idle = " ▄▄▄▄▄▄▄▄\n  → Add a follow-up\n ▀▀▀▀▀▀▀▀\n Claude Opus"
        screens = [
            (idle, True),
            (idle.replace("follow-up", "follow-up     ctrl+c to stop"), False),
            (" ┌─ follow-ups ───┐\n" + idle, False),
            ("", False),
        ]
        for screen, expected in screens:
            result = subprocess.CompletedProcess([], 0, stdout=screen)
            with self.subTest(screen=screen), patch.object(subprocess, "run", return_value=result):
                self.assertEqual(hook.prompt_is_idle("t1"), expected)


if __name__ == "__main__":
    unittest.main()
