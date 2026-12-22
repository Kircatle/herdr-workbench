import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


HELPER = Path(__file__).resolve().parents[1] / "packages/editor/mods/files-code/tree_files.py"


class TreeCopyTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()

    def change(self, op, source, cwd=None, error=None):
        result = subprocess.run([sys.executable, "-IB", HELPER, op, source],
                                capture_output=True, text=True, cwd=cwd or self.root)
        if error:
            self.assertNotEqual(result.returncode, 0)
            self.assertIn(error, result.stderr)
            return
        self.assertEqual(result.returncode, 0, result.stderr)
        return json.loads(result.stdout)

    def test_duplicate_preserves_suffix_and_skips_collisions(self):
        src = self.root / "-it's тест.tar.gz"
        src.write_bytes(b"\x00contents")
        existing = self.root / "-it's тест.tar copy.gz"
        existing.write_bytes(b"keep")
        name = self.change("duplicate", src.name)
        self.assertEqual(name, "-it's тест.tar copy 2.gz")
        self.assertEqual(self.change("duplicate", name), "-it's тест.tar copy 3.gz")
        self.assertEqual((self.root / name).read_bytes(), src.read_bytes())
        self.assertEqual(existing.read_bytes(), b"keep")
        (self.root / ".env").touch()
        self.assertEqual(self.change("duplicate", ".env"), ".env copy")

    def test_add_does_not_overwrite_or_recurse(self):
        target = self.root / "target"
        target.mkdir()
        source = self.root / "input"
        source.write_text("original")
        self.assertEqual(self.change("add", source, target), "input")
        source.write_text("new")
        self.change("add", source, target, "already exists")
        self.assertEqual((target / "input").read_text(), "original")
        self.change("add", self.root, target, "into itself")
        self.change("add", "../input", target, "absolute path")
        self.change("duplicate", "../input", target, "single file")
        self.assertEqual(list(target.iterdir()), [target / "input"])

    @unittest.skipIf(os.name == "nt", "Creating Windows symlinks may require extra permissions")
    def test_duplicate_keeps_links_and_dotted_directory_names(self):
        directory = self.root / "v1.0"
        directory.mkdir()
        (directory / "link").symlink_to("../missing")
        name = self.change("duplicate", directory.name)
        self.assertEqual(name, "v1.0 copy")
        self.assertEqual(os.readlink(self.root / name / "link"), "../missing")
        self.assertEqual(self.change("duplicate", "link", directory), "link copy")
        self.assertTrue((directory / "link copy").is_symlink())
        (self.root / "alias").symlink_to(directory, target_is_directory=True)
        self.change("add", directory, self.root / "alias", "into itself")
