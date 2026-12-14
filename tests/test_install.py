import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


REPO = Path(__file__).resolve().parents[1]


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def blocks(node):
    yield node
    for child in node.get("children", []):
        yield from blocks(child)


class InstallTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name)
        self.xdg = self.home / "config"
        self.env = dict(os.environ, HOME=temp.name, USERPROFILE=temp.name,
                        XDG_CONFIG_HOME=str(self.xdg))
        self.env.pop("HERDR_APP_HOME", None)

    def install_twice(self, profile, *flags):
        command = [sys.executable, str(REPO / "install.py"), *flags]
        for attempt in range(2):
            result = subprocess.run(command, cwd=self.home, env=self.env,
                                    capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            if attempt:
                self.assertIn(": 0 files updated", result.stdout)

        keys = read_json(profile / "keys.json")
        self.assertEqual(keys["global"]["cmd-shift-u"], "mod.open:agent-usage")
        layout = read_json(profile / "layouts/code-files.json")
        usage, = [b["content"] for b in blocks(layout) if b["id"] == "usage-side"]
        self.assertEqual(usage["mod"], "agent-usage")
        self.assertEqual(usage["props"]["role"], "side")
        self.assertIs(usage["props"].get("checkOnline", False), "--usage-online" in flags)

    def test_fresh_xdg_profile(self):
        profile = self.xdg / "herdr-app"
        profile.mkdir(parents=True)
        (profile / "keys.json").write_text("{}")
        self.install_twice(profile)

        mod = profile / "mods/agent-usage"
        for script in ("collect.mjs", "claude-statusline.mjs"):
            source = REPO / "herdr-app/mods/agent-usage" / script
            self.assertEqual((mod / script).read_bytes(), source.read_bytes())
        for pattern in ("*.test.mjs", "test_history.py", "store-*.json"):
            self.assertEqual(list(profile.rglob(pattern)), [])
        for name in ("data", "layouts/.state", "shared.json", "view.json"):
            self.assertFalse((profile / name).exists())

    def test_explicit_profile_merges_settings_and_cursor_hooks(self):
        profile = self.home / "custom profile"
        profile.mkdir()
        self.env["HERDR_APP_HOME"] = str(profile)
        (profile / "keys.json").write_text('{"global":{"cmd-q":"app.quit"}}')
        (profile / "settings.json").write_text('{"sounds":{"volume":42,"enabled":false}}')
        cursor = self.home / ".cursor"
        cursor.mkdir()
        existing = {"command": "custom-hook"}
        (cursor / "hooks.json").write_text(json.dumps({"hooks": {"stop": [existing]}}))

        self.install_twice(profile, "--settings", "--cursor", "--usage-online")
        self.assertFalse((self.xdg / "herdr-app").exists())
        self.assertEqual(read_json(profile / "keys.json")["global"]["cmd-q"], "app.quit")
        sounds = read_json(profile / "settings.json")["sounds"]
        self.assertEqual(sounds["volume"], 42)
        self.assertIs(sounds["enabled"], True)
        hooks = read_json(REPO / "integrations/cursor/hooks.json")["hooks"]
        hooks["stop"].insert(0, existing)
        self.assertEqual(read_json(cursor / "hooks.json")["hooks"], hooks)
        self.assertTrue((cursor / "herdr-status.py").is_file())


if __name__ == "__main__":
    unittest.main()
