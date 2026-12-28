import os
import stat
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


HELPER = Path(__file__).resolve().parents[1] / "packages/gitverse/mods/gitverse/credentials.py"


@unittest.skipUnless(os.name == "posix", "Private Git account files require POSIX permissions")
class GitCredentialsTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="git accounts ")
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name)
        self.directory = self.home / "git-hosts-private"

    def invoke(self, *args, fail=False):
        result = subprocess.run([sys.executable, "-I", HELPER, self.home, *args],
                                capture_output=True, text=True, cwd=self.home)
        self.assertNotIn("mock-token", result.stdout + result.stderr)
        if fail:
            self.assertNotEqual(result.returncode, 0)
            self.assertNotIn("Traceback", result.stderr)
        else:
            self.assertEqual(result.returncode, 0, result.stderr)
        return result.stdout.strip()

    def test_unique_slots_secure_replaced_files_and_remove(self):
        slot = self.invoke("allocate")
        self.assertRegex(slot, r"^[a-z0-9_-]{8,64}$")
        path = self.directory / slot
        self.assertEqual(stat.S_IMODE(self.directory.stat().st_mode), 0o700)
        self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600)
        self.assertEqual(path.read_bytes(), b"")
        other = self.invoke("allocate")
        self.assertNotEqual(other, slot)
        # Simulate Herdr replacing the inode after a successful compare-and-swap.
        replacement = self.directory / "replacement"
        replacement.write_text("mock-token")
        replacement.chmod(0o644)
        replacement.replace(path)
        self.invoke("check", slot, fail=True)
        self.invoke("secure", slot)
        self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600)
        self.assertEqual(self.invoke("check", slot), "")
        self.assertEqual(path.read_text(), "mock-token")
        self.invoke("remove", slot)
        self.assertFalse(path.exists())
        self.assertTrue((self.directory / other).exists())
        self.assertEqual(self.invoke("check", slot), "missing")
        self.invoke("remove", slot)

    def test_remove_only_the_retired_slots_snapshot(self):
        slot = self.invoke("allocate")
        other = self.invoke("allocate")
        snapshot = self.directory / f"reviews.{slot}.json"
        retained = self.directory / f"reviews.{other}.json"
        snapshot.write_bytes(b"\xff")
        snapshot.chmod(0)
        retained.write_text("other review")
        self.invoke("remove", slot)
        self.assertFalse((self.directory / slot).exists())
        self.assertFalse(snapshot.exists())
        self.assertTrue((self.directory / other).exists())
        self.assertEqual(retained.read_text(), "other review")

    def test_remove_snapshot_link_leaves_target_untouched(self):
        slot = self.invoke("allocate")
        outside = self.home / "unrelated"
        outside.write_text("mock-token")
        snapshot = self.directory / f"reviews.{slot}.json"
        snapshot.symlink_to(outside)
        self.invoke("remove", slot)
        self.assertFalse(snapshot.is_symlink())
        self.assertEqual(outside.read_text(), "mock-token")

    def test_reject_traversal_symlinks_and_hardlinks(self):
        slot = self.invoke("allocate")
        outside = self.home / "unrelated"
        outside.write_text("mock-token")
        outside.chmod(0o644)
        (self.directory / "linked_slot").symlink_to(outside)
        os.link(outside, self.directory / "second_slot")
        snapshot = self.directory / "reviews.linked_slot.json"
        snapshot.write_text("still in use")
        for bad in ["../unrelated", str(outside), "linked_slot", "second_slot"]:
            self.invoke("remove", bad, fail=True)
            self.invoke("secure", bad, fail=True)
        self.assertEqual(snapshot.read_text(), "still in use")
        self.assertEqual(stat.S_IMODE(outside.stat().st_mode), 0o644)
        self.assertEqual(outside.read_text(), "mock-token")
        self.assertTrue((self.directory / slot).is_file())

    def test_never_write_into_public_or_redirected_directory(self):
        self.assertEqual(self.invoke("check", "missing_slot"), "missing")
        self.assertFalse(self.directory.exists())
        self.directory.mkdir()
        self.directory.chmod(0o755)
        self.invoke("allocate", fail=True)
        self.directory.rmdir()
        outside = self.home / "other"
        outside.mkdir(mode=0o700)
        self.directory.symlink_to(outside, target_is_directory=True)
        self.invoke("allocate", fail=True)
        self.assertEqual(list(outside.iterdir()), [])
