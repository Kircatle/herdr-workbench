import base64
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
import time
import unittest
from unittest.mock import patch


HELPER = Path(__file__).resolve().parents[1] / "packages/editor/mods/markdown-editor/media.py"
SVG = b'<svg width="24" height="12"/>'
PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII="


class ReviewImages(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name).resolve()
        self.helper = self.root / "mods/markdown-editor/media.py"
        self.helper.parent.mkdir(parents=True)
        shutil.copyfile(HELPER, self.helper)
        self.repo = self.root / "repo"
        self.repo.mkdir()
        self.env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
        self.env.update(GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM="1", GIT_ALLOW_PROTOCOL="")

    def cli(self, *args):
        result = subprocess.run([sys.executable, "-IBS", self.helper, *args], env=self.env,
                                check=True, capture_output=True)
        self.assertEqual(result.stderr, b"")
        return json.loads(result.stdout)

    def media(self):
        spec = importlib.util.spec_from_file_location("review_media", self.helper)
        media = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(media)
        return media

    def git(self, *args):
        return subprocess.check_output(["git", "-c", "user.name=Test", "-c", "user.email=t@example.org",
                                        *args], cwd=self.repo, env=self.env).decode().strip()

    def revision(self):
        self.git("init", "-q")
        (self.repo / "doc").mkdir()
        (self.repo / "doc/схема #1 %20.svg").write_bytes(SVG)
        (self.repo / "a.png").write_bytes(base64.b64decode(PNG))
        (self.repo / "unsafe.svg").write_bytes(b'<svg onload="bad()"/>')
        self.git("add", ".")
        # A symlink blob that would itself decode as a valid image.
        oid = self.git("hash-object", "doc/схема #1 %20.svg")
        self.git("update-index", "--add", "--cacheinfo", "120000," + oid + ",link.svg")
        self.git("commit", "-qm", "one")
        return self.git("rev-parse", "HEAD")

    def test_pinned_literal_paths_ignore_checkout_replacements_and_bad_entries(self):
        sha = self.revision()
        (self.repo / "doc/схема #1 %20.svg").write_bytes(b'<svg width="90" height="60"/>')
        self.git("commit", "-qm", "two", "--", "doc/схема #1 %20.svg")
        self.git("replace", sha, "HEAD")
        (self.repo / "a.png").unlink()
        (self.repo / "missing.svg").write_bytes(SVG)
        results = self.cli("--git", self.repo / "doc", "", sha, "doc/схема #1 %20.svg", "doc/*.svg",
                           "missing.svg", "unsafe.svg", "link.svg", "doc", "a.png")
        self.assertEqual((self.root / results[0]["path"]).read_bytes(), SVG)
        self.assertEqual(results[1:-1], [None] * 5)
        self.assertEqual((self.root / results[-1]["path"]).read_bytes(), base64.b64decode(PNG))

    def test_invalid_revisions_oversized_batches_and_path_traversal(self):
        sha = self.revision()
        for ref in ["HEAD", sha[:12], "0" * 40]:
            self.assertEqual(self.cli("--git", self.repo, "", ref, "a.png"), [None])
        bad = ["doc/../a.png", "./a.png", "/a.png", "doc//x.svg", "C:/a.png", "doc\\x.svg", "x\nb"]
        self.assertEqual(self.cli("--git", self.repo, "", sha, *bad), [None] * len(bad))
        self.assertEqual(self.cli("--git", self.repo, "", sha, *(["a.png"] * 9)), [None] * 9)
        self.assertFalse((self.root / "cache").exists())

    def test_one_remote_command_with_size_limit_and_mixed_results(self):
        sha = self.revision()
        media = self.media()
        media.LIMIT = len(SVG)
        run = subprocess.run

        def remote(command, **options):
            self.assertEqual(command[1:4], ["exec", "--on", "server"])
            return run(command[command.index("--") + 1:], **options)

        with patch("subprocess.run", side_effect=remote) as call:
            results = media.stage_git(self.repo, "server", sha, ["missing", "a.png", "doc/схема #1 %20.svg"])
        call.assert_called_once()
        self.assertEqual(results[:2], [None, None])
        self.assertEqual(results[2]["width"], 24)

    def test_data_urls_are_bounded_validated_and_never_echoed(self):
        svg = base64.b64encode(SVG).decode()
        unsafe = base64.b64encode(b'<svg><image href="file:///path"/></svg>').decode()
        for url in ["data:image/png;base64,not;base64", "data:text/html;base64," + svg,
                    "data:image/svg+xml;base64," + unsafe, "data:image/png;base64," + "A" * 64000]:
            self.assertEqual(self.cli("--data", url), [None])
        self.assertFalse((self.root / "cache").exists())
        for kind, encoded in [("png", PNG), ("svg+xml", svg)]:
            item, = self.cli("--data", "data:image/" + kind + ";base64," + encoded)
            self.assertEqual((self.root / item["path"]).read_bytes(), base64.b64decode(encoded))

    def test_reviews_own_their_git_data_web_and_diagram_previews(self):
        media = self.media()
        first = self.cli("--open-review")
        second = self.cli("--open-review")
        self.assertRegex(first, r"^review-[a-z0-9_]{8}$")
        self.assertNotEqual(first, second)
        folder = media.CACHE / first
        self.assertEqual(folder.stat().st_mode & 0o777, 0o700)
        with patch("urllib.request.urlopen") as web:
            web.return_value.__enter__.return_value.read.return_value = base64.b64decode(PNG)
            image, = media.review_images(first, "--web", "", "", "https://example.org/photo.png")
        data = "data:image/png;base64," + PNG
        self.assertEqual(self.cli("--review", first, "--data", data), [image])
        self.assertEqual(self.cli("--review", first, "--git", self.repo, "", self.revision(), "a.png", "missing"),
                         [image, None])
        self.assertEqual((self.root / image["path"]).parent, folder)
        self.assertEqual((self.root / image["path"]).read_bytes(), base64.b64decode(PNG))
        (folder / "diagram.svg").write_bytes(SVG)
        other, = self.cli("--review", second, "--data", data)
        self.assertIsNone(self.cli("--close-review", first))
        self.assertIsNone(self.cli("--close-review", first))
        self.assertEqual(self.cli("--review", first, "--data", data), [None])
        self.assertFalse(folder.exists())
        self.assertTrue((self.root / other["path"]).exists())
        self.assertEqual(list(media.CACHE.iterdir()), [media.CACHE / second])

    def test_review_closed_while_downloading_is_not_recreated(self):
        media = self.media()
        name = media.open_review()

        def finish(*args):
            media.close_review(name)
            return SVG

        with patch.object(media, "read_image", side_effect=finish):
            self.assertEqual(media.review_images(name, "--web", "", "", "https://example.org/a"), [None])
        self.assertEqual(list(media.CACHE.iterdir()), [])

    def test_stale_cleanup_and_invalid_review_folders_leave_unrelated_files_alone(self):
        media = self.media()
        old = media.CACHE / self.cli("--open-review")
        active = media.CACHE / self.cli("--open-review")
        (old / "preview.svg").write_bytes(SVG)
        link = media.CACHE / "review-aaaaaaaa"
        link.symlink_to(active, target_is_directory=True)
        public = media.CACHE / "review-bbbbbbbb"
        public.mkdir()
        public.chmod(0o755)
        legacy = media.CACHE / "mermaid"
        legacy.mkdir(mode=0o700)
        editor = media.CACHE / "image.svg"
        editor.write_bytes(SVG)
        for path in (old, legacy, editor, link, public):
            timestamp = time.time() - 25 * 3600
            os.utime(path, (timestamp, timestamp), follow_symlinks=False)
        self.cli("--open-review")
        self.assertFalse(old.exists())
        for invalid in (link.name, public.name, "mermaid", "../markdown-editor/" + active.name, str(active)):
            self.assertEqual(self.cli("--review", invalid, "--data", "data:image/png;base64," + PNG), [None])
            self.cli("--close-review", invalid)
        self.assertEqual(self.cli("--review", active.name, "--files", self.helper, "", "image.svg"), [None])
        self.assertEqual(list(active.iterdir()), [])
        self.assertEqual(list(public.iterdir()), [])
        self.assertTrue(link.is_symlink())
        self.assertTrue(legacy.exists())
        self.assertEqual(editor.read_bytes(), SVG)

    def test_svg_css_is_checked_after_xml_decoding(self):
        media = self.media()
        for svg in (b'<svg><path fill="u&#114;l(https://example.org/color)"/></svg>',
                    b'<svg><style>path { fill: u&#114;l(https://example.org/color) }</style></svg>',
                    b'<svg><style>&#64;import "file.css";</style></svg>'):
            with self.assertRaises(ValueError):
                media.dimensions(svg)
        self.assertEqual(media.dimensions(b'<svg><path fill="url( \'#color\' )"/></svg>')[0], "svg")
