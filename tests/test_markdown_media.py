import hashlib
import importlib.util
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from xml.etree import ElementTree

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("markdown_media", ROOT / "packages/editor/mods/markdown-editor/media.py")
media = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(media)


class MarkdownImages(unittest.TestCase):
    def test_saved_svg_must_match_the_normalized_editor_buffer(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            file = root / "icon.svg"
            file.write_bytes(b"\xef\xbb\xbf<svg>\r\n</svg>\r")
            text = b"<svg>\n</svg>\n"
            expected = hashlib.sha256(text).hexdigest()
            with patch.object(media, "CACHE", root / "cache/markdown-editor"):
                result = media.preview(file, "", expected)
                self.assertEqual(result["bytes"], len(text))
                self.assertEqual(result["path"], media.stage(text, standalone=True)["path"])
                file.write_bytes(b'<svg viewBox="0 0 42 42"/>')
                self.assertEqual(media.preview(file, "", expected), {"changed": True})
                file.unlink()
                self.assertEqual(media.preview(file, "", expected), {"changed": True})
                self.assertEqual(len(list(media.CACHE.iterdir())), 1)

    def test_file_preview_enlarges_only_the_cached_svg_and_keeps_its_coordinates(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            file = root / "карта #2 %20?.svg"
            for attrs, box in ((b'width="24px" height="12"', [0, 0, 24, 12]),
                               (b'viewBox="-5 -2 24 12"', [-5, -2, 24, 12])):
                svg = b'<svg xmlns="http://www.w3.org/2000/svg" ' + attrs + b'><path fill="url(#blue)"/></svg>'
                file.write_bytes(svg)
                with patch.object(media, "CACHE", root / "cache/markdown-editor"):
                    result = media.preview(file, "")
                    self.assertEqual((result["width"], result["height"], result["bytes"]), (24, 12, len(svg)))
                    image = ElementTree.parse(root / result["path"]).getroot()
                    self.assertGreaterEqual(float(image.get("width")), 1024)
                    self.assertEqual(float(image.get("height")) * 2, float(image.get("width")))
                    self.assertEqual(list(map(float, image.get("viewBox").split())), box)
                    self.assertEqual(image[0].get("fill"), "url(#blue)")
                    self.assertEqual(file.read_bytes(), svg)
                    self.assertNotEqual(media.stage(svg)["path"], result["path"])

    def test_preview_does_not_cache_bad_images_or_load_external_resources(self):
        with TemporaryDirectory() as directory:
            file = Path(directory) / "broken.svg"
            with patch.object(media, "CACHE", file.parent / "cache"), patch("urllib.request.urlopen") as web:
                for content in (b'<svg>', b'<svg><script>alert(1)</script></svg>',
                                b'<svg onload="alert(1)"/>', b'<svg viewBox="invalid"/>',
                                b'<svg><image href="https://example.com/test"/></svg>',
                                b'<svg viewBox="0 0 9000 4000"/>', b'GIF89a', b''):
                    file.write_bytes(content)
                    self.assertIn("error", media.preview(file, ""))
                self.assertFalse(media.CACHE.exists())
                web.assert_not_called()

    def test_raster_preview_loads_the_same_literal_path_locally_and_remotely(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            file = root / "a #1 %20.png"
            data = (ROOT / "docs/screenshots/mod-files-code.png").read_bytes()
            file.write_bytes(data)
            with patch.object(media, "CACHE", root / "cache/markdown-editor"):
                local = media.preview(file, "")
                self.assertEqual((root / local["path"]).read_bytes(), data)
                with patch.object(media, "remote_images", return_value=iter([data])) as read:
                    self.assertEqual(media.preview(str(file), "server"), local)
                    read.assert_called_once_with("server", [file])

    def test_local_image_is_relative_to_document_and_staged_once(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            doc = root / "nested" / "guide.md"
            doc.parent.mkdir()
            svg = b'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 60 30"/>'
            (root / "map image.svg").write_bytes(svg)
            with patch.object(media, "CACHE", root / "cache/markdown-editor"):
                data = media.read_image(doc, "", "../map%20image.svg?version=3#spot", "file")
                result = media.stage(data)
                self.assertEqual((result["width"], result["height"]), (60, 30))
                self.assertEqual((root / result["path"]).read_bytes(), svg)
                self.assertEqual(media.stage(data), result)
                self.assertEqual(len(list(media.CACHE.iterdir())), 1)

    def test_local_and_remote_file_loading_never_fetch_a_web_url(self):
        with patch("urllib.request.urlopen") as request:
            for link in ("http://example.com/x", " https://example.com/y", "//example.com", "file:///tmp/image"):
                with self.assertRaises(ValueError):
                    media.read_image("/docs/test.md", "remote", link, "file")
            request.assert_not_called()
            request.return_value.__enter__.return_value.read.return_value = b"picture"
            self.assertEqual(media.read_image("/docs/test.md", "", "https://example.com/x", "web"), b"picture")
            request.assert_called_once_with("https://example.com/x", timeout=8)

    def test_local_and_remote_batches_isolate_missing_and_invalid_images(self):
        run = subprocess.run

        def remote(command, **options):
            # Exercise the actual remote Python reader against the fixture.
            self.assertEqual(command[1:4], ["exec", "--on", "server"])
            return run(command[command.index("--") + 1:], **options)

        with TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "one.svg").write_bytes(b'<svg width="20" height="30"/>')
            (root / "two words.svg").write_bytes(b'<svg width="32" height="64"/>')
            (root / "text").write_text("not an image")
            urls = ["one.svg", "missing.png", "text", "two%20words.svg"]
            with patch.object(media, "CACHE", root / "cache/markdown-editor"), \
                    patch("subprocess.run", side_effect=remote) as request:
                local = media.stage_files(root / "test.md", "", urls)
                request.assert_not_called()
                self.assertEqual(local[0]["width"], 20)
                self.assertEqual(local[1:3], [None, None])
                self.assertEqual(local[3]["width"], 32)
                self.assertEqual(media.stage_files(root / "test.md", "server", urls), local)
                request.assert_called_once()

    def test_reject_non_images_external_svg_and_excessive_sizes(self):
        for data in (b"unrelated text", b'<svg width="2" height="2"><image href="file:///tmp/photo"/></svg>',
                     b'<svg width="99999" height="99999"/>', b"a" * (media.LIMIT + 1)):
            with self.assertRaises(ValueError):
                media.stage(data)

    def test_png_from_workbench(self):
        kind, width, height = media.dimensions((ROOT / "docs/screenshots/mod-markdown-editor.png").read_bytes())
        self.assertEqual(kind, "png")
        self.assertGreater(width, 0)
        self.assertGreater(height, 0)
