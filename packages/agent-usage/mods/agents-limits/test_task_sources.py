import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

from task_sources import discover, open_files


class TaskSourcesTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name)

    def rollout(self, session, source="cli"):
        path = self.home / "sessions/2026/12/21" / f"rollout-2026-12-21-{session}.jsonl"
        path.parent.mkdir(parents=True, exist_ok=True)
        meta = {"type": "session_meta", "payload": {"id": session, "source": source}}
        path.write_text(json.dumps(meta) + "\n")
        return path

    def test_codex_excludes_subagents_and_never_guesses_between_sessions(self):
        one = self.rollout("first")
        two = self.rollout("second")
        child = self.rollout("third", {"subagent": {}})
        with patch("task_sources.open_files", return_value={11: {one, child}, 12: {two, one}, 13: {child}}):
            self.assertEqual(discover([("codex", 11), ("codex", 12), ("codex", 13)]), [
                dict(kind="codex", pid=11, session="first", transcript=str(one)),
            ])

    def test_cursor_requires_one_matching_transcript_for_the_open_store(self):
        store = self.home / "chats/project/session/store.db"
        folder = self.home / "projects/work/agent-transcripts/session"
        folder.mkdir(parents=True)
        transcript = folder / "session.jsonl"
        (folder.parent / "other.jsonl").touch()
        with patch("task_sources.open_files", return_value={11: {store}}):
            self.assertEqual(discover([("cursor", 11)]), [])
            transcript.touch()
            self.assertEqual(discover([("cursor", 11)]), [
                dict(kind="cursor", pid=11, session="session", transcript=str(transcript)),
            ])
            (folder.parent / "session.jsonl").touch()
            self.assertEqual(discover([("cursor", 11)]), [])

    def test_gigacode_matches_pid_and_exports_no_other_session_data(self):
        folder = self.home / "sessions"
        folder.mkdir()
        record = folder / "14.json"
        with patch.dict(os.environ, {"GIGACODE_RUNTIME_DIR": str(self.home)}):
            for pid, session in [(14, "../other"), (14, ""), (15, "other")]:
                record.write_text(json.dumps(dict(pid=pid, sessionId=session)))
                self.assertEqual(discover([("gigacode", 14)]), [])
            record.write_text(json.dumps(dict(pid=14, sessionId="current", ipcToken="private")))
            self.assertEqual(discover([("gigacode", 14), ("gigacode", 15)]), [
                dict(kind="gigacode", pid=14, session="current", transcript=str(self.home / "todos/current.json")),
            ])

    def test_lsof_groups_files_by_pid_even_when_a_filename_contains_a_newline(self):
        output = b"p12\0\nf3\0n/path with spaces\np13\0\np13\0\nf4\0n/other\0\n"
        with patch("task_sources.sys.platform", "darwin"), \
             patch("task_sources.subprocess.run", return_value=Mock(stdout=output)) as run:
            self.assertEqual(open_files([12, 13]), {
                12: {Path("/path with spaces\np13")}, 13: {Path("/other")},
            })
            run.assert_called_once()
