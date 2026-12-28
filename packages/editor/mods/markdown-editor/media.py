"""Stage a bounded image for GPUI's profile-relative image loader."""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import struct
import sys
import tempfile
import time
from urllib.parse import unquote, urlsplit

LIMIT = 8 * 1024 * 1024
CACHE = Path(__file__).resolve().parents[2] / "cache" / "markdown-editor"


def review_directory(name, *, older_than=None):
    if not re.fullmatch(r"review-[a-z0-9_]{8}", name) or CACHE.is_symlink():
        return None
    folder = CACHE / name
    try:
        info = folder.lstat()
    except OSError:
        return None
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        return None
    if older_than is not None and info.st_mtime >= older_than:
        return None
    return folder


def close_review(name, *, older_than=None):
    folder = review_directory(name, older_than=older_than)
    if folder:
        shutil.rmtree(folder, ignore_errors=True)


def open_review():
    CACHE.mkdir(parents=True, exist_ok=True, mode=0o700)
    if CACHE.is_symlink():
        return None
    # Recover abandoned previews after a crash. Leave editor files alone.
    cutoff = time.time() - 24 * 60 * 60
    for folder in CACHE.glob("review-????????"):
        close_review(folder.name, older_than=cutoff)
    return Path(tempfile.mkdtemp(prefix="review-", dir=CACHE)).name


def check_svg_css(value):
    if re.search(r"""@import|url\((?!\s*['"]?#)""", value, re.I):
        raise ValueError("External SVG reference")


def dimensions(data):
    if data.startswith(b"\x89PNG\r\n\x1a\n") and data[12:16] == b"IHDR" and data.find(b"IEND", 33) >= 0:
        return "png", *struct.unpack(">II", data[16:24])
    if data.startswith((b"GIF87a", b"GIF89a")) and len(data) > 13:
        return "gif", *struct.unpack("<HH", data[6:10])
    if data.startswith(b"\xff\xd8") and b"\xff\xd9" in data:
        i = 2
        while i + 4 <= len(data) and data[i] == 255:
            if data[i + 1] in (0xc0, 0xc1, 0xc2, 0xc3, 0xc9, 0xca):
                h, w = struct.unpack(">HH", data[i + 5:i + 9])
                return "jpg", w, h
            i += 2 + int.from_bytes(data[i + 2:i + 4], "big")
    if data.startswith(b"RIFF") and data[8:15] == b"WEBPVP8" and len(data) >= 30:
        if data[15:16] == b"X":
            return "webp", 1 + int.from_bytes(data[24:27], "little"), 1 + int.from_bytes(data[27:30], "little")
        if data[15:16] == b"L":
            bits = int.from_bytes(data[21:25], "little")
            return "webp", 1 + (bits & 16383), 1 + ((bits >> 14) & 16383)
        if data[15:16] == b" ":
            return "webp", *struct.unpack("<HH", data[26:30])
    if b"<svg" in data:
        from xml.etree import ElementTree

        # The image is drawn locally, with no scripts or external references.
        if re.search(rb"<!ENTITY|<!DOCTYPE|<script|<foreignObject|@import", data, re.I):
            raise ValueError("Unsafe SVG")
        for target in re.findall(rb"""(?:href\s*=|url\()\s*['"]?([^'")\s]+)""", data, re.I):
            if not target.startswith(b"#"):
                raise ValueError("External SVG reference")
        try:
            root = ElementTree.fromstring(data)
        except (ElementTree.ParseError, LookupError) as error:
            raise ValueError("Invalid SVG") from error
        if root.tag in ("{http://www.w3.org/2000/svg}svg", "svg"):
            for node in root.iter():
                tag = node.tag.split("}")[-1].lower()
                if tag in ("script", "foreignobject"):
                    raise ValueError("Unsafe SVG")
                # XML character references are decoded only after parsing.
                if tag == "style":
                    check_svg_css("".join(node.itertext()))
                for name, value in node.items():
                    check_svg_css(value)
                    attr = name.split("}")[-1].lower()
                    if attr.startswith("on"):
                        raise ValueError("Unsafe SVG")
                    if attr == "href" and not value.strip().startswith("#"):
                        raise ValueError("External SVG reference")
            try:
                w, h = root.get("width", "").strip(), root.get("height", "").strip()
                if all(re.fullmatch(r"[\d.]+(?:px)?", x) for x in (w, h)):
                    return "svg", float(w.rstrip("px")), float(h.rstrip("px"))
                _, _, w, h = map(float, re.split(r"[,\s]+", root.get("viewBox", "0 0 300 150").strip()))
            except ValueError as error:
                raise ValueError("Invalid SVG dimensions") from error
            return "svg", w, h
    raise ValueError("Unsupported image")


def image_path(document, url):
    parts = urlsplit(url)
    if parts.scheme or parts.netloc or url.lstrip().startswith("//"):
        raise ValueError("Unsupported image URL")
    path = Path(document).parent / unquote(parts.path)
    if "\0" in str(path):
        raise ValueError("Invalid path")
    return path


def batch_images(machine, paths, code, *args):
    """Run one isolated reader on the project machine, keeping binary stdout."""
    import subprocess

    command = [sys.executable, "-IBSc", code, str(LIMIT), *args, *map(str, paths)]
    if machine:
        cli = shutil.which("hc") or shutil.which("herdr-core") or str(Path.home() / ".local/bin/hc")
        command[0] = "python3"
        command = [cli, "exec", "--on", machine, "--timeout", "8", "--", *command]
    result = subprocess.run(command, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, check=True, timeout=10)
    # Zero length marks a missing or oversized file, preserving all positions.
    start = 0
    for _ in paths:
        size, = struct.unpack_from(">I", result.stdout, start)
        start += 4
        if size > LIMIT or start + size > len(result.stdout):
            raise ValueError("Invalid image response")
        yield result.stdout[start:start + size]
        start += size


def remote_images(machine, paths):
    code = """
import pathlib, sys
limit = int(sys.argv[1])
for name in sys.argv[2:]:
    p = pathlib.Path(name)
    data = b''
    try:
        if p.is_file():
            with p.open("rb") as file:
                data = file.read(limit + 1)
            if len(data) > limit:
                data = b''
    except OSError:
        pass
    sys.stdout.buffer.write(len(data).to_bytes(4, 'big'))
    sys.stdout.buffer.write(data)
"""
    return batch_images(machine, paths, code)


# A PR can reference only regular files from its exact commit. Never use a
# checkout path, run filters, or let a partial clone fetch missing objects.
GIT_READER = r"""
import os, subprocess, sys
limit, cwd, sha = int(sys.argv[1]), sys.argv[2], sys.argv[3]
env = {key: value for key, value in os.environ.items() if not key.startswith("GIT_")}
env.update(GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=os.devnull, GIT_NO_LAZY_FETCH="1",
           GIT_ALLOW_PROTOCOL="", GIT_TERMINAL_PROMPT="0")

def git(*args):
    return subprocess.run(["git", "--no-lazy-fetch", "--no-replace-objects", "--no-optional-locks",
                           "--literal-pathspecs", "-c", "core.hooksPath=" + os.devnull,
                           "-c", "core.fsmonitor=false", *args], cwd=cwd, env=env,
                          stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, check=True, timeout=5).stdout

def blob(path):
    entry = git("ls-tree", "--full-tree", "-lz", sha, "--", path)
    meta, _, name = entry.partition(b"\t")
    if name != os.fsencode(path) + b"\0":
        return b""
    mode, kind, oid, size = meta.split()
    if mode not in (b"100644", b"100755") or kind != b"blob" or int(size) > limit:
        return b""
    data = git("cat-file", "blob", oid.decode("ascii"))
    return data if len(data) == int(size) else b""

if git("rev-parse", "--verify", sha + "^{commit}").strip() != sha.encode("ascii"):
    sys.exit(1)
for path in sys.argv[4:]:
    try:
        data = blob(path)
    except (OSError, ValueError, subprocess.SubprocessError):
        data = b""
    sys.stdout.buffer.write(len(data).to_bytes(4, "big"))
    sys.stdout.buffer.write(data)
"""


def stage_git(cwd, machine, sha, paths, review=None):
    results = [None] * len(paths)
    if not 1 <= len(paths) <= 8 or not re.fullmatch(r"[0-9a-f]{40}(?:[0-9a-f]{24})?", sha):
        return results
    valid = {i: path for i, path in enumerate(paths)
             if len(os.fsencode(path)) <= 4096 and not re.search(r"[\x00-\x1f\x7f\\]|^[A-Za-z]:", path)
             and all(part not in ("", ".", "..") for part in path.split("/"))}
    if valid:
        try:
            for i, data in zip(valid, batch_images(machine, valid.values(), GIT_READER, cwd, sha)):
                try:
                    results[i] = stage(data, review=review)
                except Exception:
                    continue
        except Exception:
            pass  # Missing Git, revision, or project connection.
    return results


def stage_data(url, review=None):
    import base64

    if len(url) > 64000:
        return None
    header, _, data = url.partition(",")
    if not re.fullmatch(r"data:image/(?:png|gif|jpe?g|webp|svg\+xml);base64", header, re.I | re.ASCII):
        return None
    try:
        return stage(base64.b64decode(data, validate=True), review=review)
    except Exception:
        return None


def read_image(document, machine, url, mode):
    if url.startswith("//"):
        url = "https:" + url
    parts = urlsplit(url)
    if mode == "web" and parts.scheme in ("http", "https"):
        from urllib.request import urlopen

        if not parts.hostname or parts.username or parts.password:
            raise ValueError("Invalid image URL")
        with urlopen(url, timeout=8) as response:
            return response.read(LIMIT + 1)
    if mode != "file":
        raise ValueError("Unsupported image URL")
    return read_file(image_path(document, url), machine)


def read_file(path, machine):
    if machine:
        return next(remote_images(machine, [path]))
    if not path.is_file():
        raise ValueError("Image file missing")
    with path.open("rb") as file:
        return file.read(LIMIT + 1)


def preview_svg(data, w, h):
    # GPUI rasterizes at the SVG's intrinsic size, then scales those pixels.
    # Give a small icon enough pixels for a full pane, keeping its coordinate
    # system intact. Only the profile copy has a different viewport.
    from xml.etree import ElementTree

    root = ElementTree.fromstring(data)
    ElementTree.register_namespace("", "http://www.w3.org/2000/svg")
    ElementTree.register_namespace("xlink", "http://www.w3.org/1999/xlink")
    root.attrib.setdefault("viewBox", f"0 0 {w} {h}")
    longest = max(w, h)
    scale = min(2048, max(1024, longest)) / longest
    root.set("width", str(w * scale))
    root.set("height", str(h * scale))
    return ElementTree.tostring(root, encoding="utf-8")


def stage(data, *, standalone=False, review=None):
    if len(data) > LIMIT:
        raise ValueError("Image exceeds 8 MiB")
    ext, w, h = dimensions(data)
    if not (0 < w <= 16384 and 0 < h <= 16384 and w * h <= 32000000):
        raise ValueError("Invalid or oversized image")
    if standalone and ext == "svg":
        data = preview_svg(data, w, h)
    filename = hashlib.sha256(data).hexdigest() + "." + ext
    if review is not None:
        # A slow Git or HTTP response may outlive the dialog. Write relative
        # to the original directory handle, never recreate a closed preview.
        name, directory = review
        tmp = f".{filename}.{os.getpid()}"
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600, dir_fd=directory)
        with os.fdopen(fd, "wb") as file:
            file.write(data)
        os.replace(tmp, filename, src_dir_fd=directory, dst_dir_fd=directory)
        filename = name + "/" + filename
    else:
        CACHE.mkdir(parents=True, exist_ok=True, mode=0o700)
        dest = CACHE / filename
        if not dest.exists():
            with tempfile.NamedTemporaryFile(dir=CACHE, delete=False) as tmp:
                tmp.write(data)
            os.replace(tmp.name, dest)
    return {"path": "cache/markdown-editor/" + filename, "width": w, "height": h}


def preview(path, machine, expected=None):
    # Files supplies an actual filename. Characters like #, % and ? are literal.
    try:
        try:
            data = read_file(Path(path), machine)
        except (OSError, ValueError):
            if expected:
                return {"changed": True}
            raise
        if expected:
            # Match editorText in files-code/edit.js before using the saved
            # file in place of the editor buffer. Stage those same bytes.
            if len(data) > LIMIT:
                return {"changed": True}
            if data.startswith(b"\xef\xbb\xbf"):
                data = data[3:]
            data = data.replace(b"\r\n", b"\n").replace(b"\r", b"\n")
            if hashlib.sha256(data).hexdigest() != expected:
                return {"changed": True}
        if not data:
            return {"error": "Image is empty, unavailable or exceeds 8 MiB"}
        return {**stage(data, standalone=True), "bytes": len(data)}
    except ValueError as error:
        return {"error": str(error)}
    except (OSError, struct.error):
        return {"error": "Cannot read image"}


def stage_files(document, machine, urls):
    results = [None] * len(urls)
    remote = {}
    for i, url in enumerate(urls):
        try:
            if machine:
                remote[i] = image_path(document, url)
            else:
                results[i] = stage(read_image(document, "", url, "file"))
        except Exception:
            # Report each failed file separately to the Retry button.
            continue
    if remote:
        for i, data in zip(remote, remote_images(machine, remote.values())):
            try:
                results[i] = stage(data)
            except Exception:
                continue
    return results


def review_images(name, mode, *args):
    failed = [None] * (len(args[3:]) if mode == "--git" else 1)
    folder = review_directory(name)
    if folder is None:
        return failed
    try:
        directory = os.open(folder, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            review = (name, directory)
            if mode == "--git" and len(args) >= 4:
                return stage_git(*args[:3], args[3:], review=review)
            if mode == "--data" and len(args) == 1:
                return [stage_data(args[0], review=review)]
            if mode == "--web" and len(args) == 3:
                return [stage(read_image(*args, "web"), review=review)]
        finally:
            os.close(directory)
    except Exception:
        pass  # Never include image data or attachment URLs in diagnostics.
    return failed


if __name__ == "__main__":
    if sys.argv[1] == "--preview":
        print(json.dumps(preview(*sys.argv[2:])))
    elif sys.argv[1] == "--files":
        print(json.dumps(stage_files(sys.argv[2], sys.argv[3], sys.argv[4:])))
    elif sys.argv[1] == "--open-review":
        print(json.dumps(open_review()))
    elif sys.argv[1] == "--close-review":
        print(json.dumps(close_review(sys.argv[2])))
    elif sys.argv[1] == "--review":
        print(json.dumps(review_images(*sys.argv[2:])))
    elif sys.argv[1] == "--git":
        print(json.dumps(stage_git(*sys.argv[2:5], sys.argv[5:])))
    elif sys.argv[1] == "--data":
        print(json.dumps([stage_data(sys.argv[2]) if len(sys.argv) == 3 else None]))
    elif sys.argv[1] == "--web":
        print(json.dumps([stage(read_image(*sys.argv[2:], "web"))]))
    else:
        # Previously opened tabs can retain the single-image loader on reload.
        print(json.dumps(stage(read_image(*sys.argv[1:]))))
