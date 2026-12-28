import importlib.util
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch


HELPER = Path(__file__).resolve().parents[1] / "packages/gitverse/mods/gitverse/merge.py"
spec = importlib.util.spec_from_file_location("gitverse_merge", HELPER)
helper = importlib.util.module_from_spec(spec)
with patch.object(sys, "dont_write_bytecode", True):
    spec.loader.exec_module(helper)


class MergeTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        self.repo = root / "project"
        self.remote = root / "remote.git"
        self.repo.mkdir()
        self.env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
        self.env.update(HOME=str(root), XDG_CONFIG_HOME=str(root), GIT_CONFIG_NOSYSTEM="1",
                        GIT_ALLOW_PROTOCOL="file")
        self.git("init", "--initial-branch=main")
        self.git("config", "--global", "user.email", "tester@example.invalid")
        self.git("config", "--global", "user.name", "Reviewer")
        self.start = self.save("start", "text")
        self.branch = "topic/тест"
        self.git("checkout", "-b", self.branch)
        self.head = self.save("feature", "text")
        self.git("checkout", "main")
        self.base = self.save("target", "other")
        self.git("clone", "--bare", str(self.repo), str(self.remote))
        # The caller can be inside a repository with local changes and Git variables.
        (self.repo / "text").write_text("unsaved work")
        self.env["GITVERSE_TOKEN"] = "api-credential"

    def git(self, *args, remote=False):
        result = subprocess.run(["git", *args], check=True, capture_output=True, text=True,
                                env=self.env, cwd=self.remote if remote else self.repo)
        return result.stdout.strip()

    def save(self, text, path):
        (self.repo / path).write_text(text)
        self.git("add", path)
        self.git("commit", "-m", text)
        return self.git("rev-parse", "HEAD")

    def merge(self, base=None, head=None):
        with patch.dict(os.environ, dict(self.env, GIT_DIR=str(self.repo / ".git")), clear=True), \
                patch.object(helper, "remote_url", return_value=str(self.remote)):
            return helper.merge("owner", "repo", "23", "main", base or self.base,
                                self.branch, head or self.head, "ssh")

    def test_merge_pushes_only_reviewed_parents_and_preserves_checkout(self):
        sha = self.merge()
        self.assertEqual(self.git("rev-list", "--parents", "-1", "main", remote=True),
                         f"{sha} {self.base} {self.head}")
        self.assertEqual(self.git("show", "main:text", remote=True), "feature")
        self.assertEqual(self.git("show", "main:other", remote=True), "target")
        self.assertEqual(self.git("rev-parse", self.branch, remote=True), self.head)
        self.assertEqual(self.git("rev-parse", "HEAD"), self.base)
        self.assertEqual((self.repo / "text").read_text(), "unsaved work")
        with self.assertRaisesRegex(helper.MergeError, "already contains"):
            self.merge(base=sha)

    def test_stale_source_or_target_never_pushed(self):
        with self.assertRaisesRegex(helper.MergeError, "branch changed"):
            self.merge(head=self.start)
        with self.assertRaisesRegex(helper.MergeError, "branch changed"):
            self.merge(base=self.start)
        self.assertEqual(self.git("rev-parse", "main", remote=True), self.base)

    def test_conflict_does_not_push(self):
        conflict = self.save("different target", "text")
        self.git("push", str(self.remote), "main")
        with self.assertRaisesRegex(helper.MergeError, "conflict"):
            self.merge(base=conflict)
        self.assertEqual(self.git("rev-parse", "main", remote=True), conflict)

    def test_lease_rejects_even_a_rewind_after_fetch(self):
        run = subprocess.run

        def race(argv, **kwargs):
            if "env" in kwargs and "GIT_TERMINAL_PROMPT" in kwargs["env"]:
                self.assertNotIn("GITVERSE_TOKEN", kwargs["env"])
            if "push" in argv:
                self.git("update-ref", "refs/heads/main", self.start, remote=True)
            return run(argv, **kwargs)

        with patch.object(helper.subprocess, "run", race), self.assertRaisesRegex(helper.MergeError, "Push failed"):
            self.merge()
        self.assertEqual(self.git("rev-parse", "main", remote=True), self.start)

    def test_reject_git_push_rewrites(self):
        self.git("config", "--global", "url.file:///wrong.pushInsteadOf", str(self.remote))
        with self.assertRaisesRegex(helper.MergeError, "rewrites"):
            self.merge()


class MergeArgumentTests(unittest.TestCase):
    def test_fixed_host_and_protocol(self):
        self.assertEqual(helper.remote_url("team", "repo", "ssh"), "git@gitverse.ru:team/repo.git")
        self.assertEqual(helper.remote_url("team", "repo", "https"), "https://gitverse.ru/team/repo.git")
        for args in [("a/b", "repo", "ssh"), ("a", "..", "ssh"), ("a", "repo", "file")]:
            with self.assertRaises(helper.MergeError):
                helper.remote_url(*args)

    def test_corporate_web_prefix_and_ssh_ports_are_independent(self):
        site = "https://code.example:8443/tools/gitverse"
        self.assertEqual(helper.remote_url("team", "repo", "https", site, "git.code.example:2222"),
                         site + "/team/repo.git")
        self.assertEqual(helper.remote_url("team", "repo", "ssh", site),
                         "git@code.example:team/repo.git")
        self.assertEqual(helper.remote_url("team", "repo", "ssh", site, "git.code.example:2222"),
                         "ssh://git@git.code.example:2222/team/repo.git")
        self.assertEqual(helper.remote_url("team", "repo", "ssh", site, "[2001:db8::1]:22"),
                         "ssh://git@[2001:db8::1]:22/team/repo.git")

    def test_reject_invalid_corporate_git_servers(self):
        for site in ["http://host", "file:///host", "https://user:token@host", "https://host:0",
                     "https://host:65536", "https://host/prefix/../x", "https://host/%2e%2e",
                     "https://host/repo#x", "https://host?token=secret", "https://host/a//b"]:
            with self.subTest(site=site), self.assertRaises(helper.MergeError):
                helper.remote_url("team", "repo", "https", site)
        for host in ["-oProxyCommand", "host -p 1", "ssh://git@host", "user@host", "a:0",
                     "host:65536", "host/path", "host\nfoo", "host:22?x"]:
            with self.subTest(host=host), self.assertRaises(helper.MergeError):
                helper.remote_url("team", "repo", "ssh", "https://host", host)

    def test_corporate_cli_checks_servers_without_echoing_them(self):
        args = ["team", "repo", "12", "main", "1" * 40, "topic", "2" * 40, "ssh",
                "https://host/prefix", "user:token@host"]
        result = subprocess.run([sys.executable, "-IB", HELPER, *args], capture_output=True, text=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(result.stdout, "")
        self.assertEqual(result.stderr, "Invalid GitVerse server or port.\n")

    def test_invalid_input_fails_before_fetch_and_does_not_echo_arguments(self):
        for index, value in [(2, "0"), (3, "x:bad"), (4, "abc"), (5, "-bad"), (5, "main")]:
            args = ["team", "repo", "12", "main", "1" * 40, "topic", "2" * 40, "ssh"]
            args[index] = value
            result = subprocess.run([sys.executable, "-IB", HELPER, *args], capture_output=True, text=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(result.stdout, "")
            self.assertRegex(result.stderr, r"^Invalid [^\n]+\n$")
