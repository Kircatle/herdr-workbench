"""Local, expendable PR data. All names below are relative to a checked private directory."""

import fcntl
import gzip
import hashlib
import json
import os
import re
import stat
import sys
import tempfile
import time
import zlib
from pathlib import Path

MIB = 1 << 20
ENTRY = 24 * MIB
BY_REPO = 256 * MIB
TOTAL = 1024 * MIB
STAGE = r"\.review-[a-z0-9_]+"
SLOT = r"[a-z0-9_-]{8,64}"
CACHE = re.compile(rf"(open\.({SLOT})\.[a-f0-9]{{64}})(\.[a-f0-9]{{64}})?\.json\.gz")
SUFFIX = ".json.gz"


def check(info, mode=0o600):
    if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_nlink != 1
            or mode and stat.S_IMODE(info.st_mode) != mode):
        raise PermissionError


def digest(text):
    return hashlib.sha256(text.encode()).hexdigest()


def repository(request):
    slot = request["slot"]
    if not re.fullmatch(SLOT, slot):
        raise ValueError
    return f"open.{slot}.{digest(request['key'])}"


def patch_name(repo, version):
    return repo + "." + digest(version) + SUFFIX


def encode(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode()


def read(name, staged=False):
    with os.fdopen(os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as f:
        # Herdr replaces the initially empty 0600 file on write.
        check(os.fstat(f.fileno()), None if staged else 0o600)
        if staged:
            text = f.read(ENTRY + 1)
        else:
            with gzip.GzipFile(fileobj=f) as gz:
                text = gz.read(ENTRY + 1)
        if len(text) > ENTRY:
            raise ValueError
        return text


def remove(name):
    try:
        os.unlink(name)
    except FileNotFoundError:
        pass


def load(name):
    try:
        return json.loads(read(name))
    except (OSError, ValueError, EOFError, RecursionError, zlib.error):
        remove(name)
        return None


def replace(name, raw):
    with tempfile.NamedTemporaryFile(dir=".", prefix=".review-", delete=False) as tmp:
        try:
            tmp.write(raw)
            tmp.close()
            os.replace(tmp.name, name)
        finally:
            remove(tmp.name)


def save(name, value):
    raw = encode(value)
    if len(raw) > ENTRY:
        raise ValueError
    replace(name, gzip.compress(raw, compresslevel=6))


def inventory():
    for name in os.listdir():
        match = CACHE.fullmatch(name)
        if match:
            info = os.lstat(name)
            try:
                check(info)
            except PermissionError:
                remove(name)
                continue
            yield name, match[1], info


def trim(repo=None, versions=()):
    # Retain the newest patches within each budget. Drop whole repositories
    # when their indexes alone no longer fit. Never retain orphaned patches.
    wanted = {patch_name(repo, version): version for version in versions}
    indexes, patches = [], []
    for name, group, info in inventory():
        if name == group + SUFFIX:
            indexes.append((info.st_mtime_ns, name, group, info.st_size))
        elif group == repo and name not in wanted:
            remove(name)
        else:
            patches.append((info.st_mtime_ns, name, group, info.st_size))
    total, sizes, found = 0, {}, []
    for _, name, group, size in sorted(indexes, reverse=True) + sorted(patches, reverse=True):
        used = 0 if name == group + SUFFIX else sizes.get(group)
        if used is None or total + size > TOTAL or used + size > BY_REPO:
            remove(name)
            continue
        total += size
        sizes[group] = used + size
        if name in wanted:
            found.append((wanted[name], name))
    return found


def prune(request):
    ready, live = set(request["ready"]), set(request["live"])
    known = {repository(row): row["owners"] for row in request["known"]}
    mapped = {owner["id"] for owners in known.values() for owner in owners}
    unknown = live - mapped
    files = list(inventory())
    keep = set()
    changed = False
    for name, repo, _ in files:
        if name != repo + SUFFIX:
            continue
        index = load(name)
        if not isinstance(index, dict) or not isinstance(index.get("owners"), list):
            continue
        # Missing remote spaces are conclusive only after their machine is ready.
        owners = {row["id"]: row for row in index["owners"]
                  if (row.get("on") or "") not in ready or row["id"] in unknown}
        owners.update((row["id"], row) for row in known.get(repo, []))
        if owners:
            keep.add(repo)
            if list(owners.values()) != index["owners"]:
                save(name, {**index, "owners": list(owners.values())})
                changed = True
    for name, repo, _ in files:
        if repo not in keep:
            remove(name)
    if changed:
        trim()


def store(action, request):
    if action == "prune":
        return prune(request)
    repo = repository(request)
    # A retired account cannot be recreated by a slow background fetch.
    check(os.lstat(request["slot"]))
    name = repo + SUFFIX
    if action == "save":
        if not request["owners"]:
            raise ValueError
        save(name, {key: request[key] for key in ("owners", "versions", "data")})
        return {"patches": trim(repo, request["versions"])}
    index = load(name)
    if not index:
        return None
    versions = index["versions"]
    if action == "index":
        present = set(os.listdir())
        files = [(version, patch_name(repo, version)) for version in versions]
        return {"data": index["data"], "patches": [pair for pair in files if pair[1] in present]}
    version = request["version"]
    if version not in versions:
        return None
    patch = patch_name(repo, version)
    if action == "patch":
        return load(patch)
    if action == "put":
        save(patch, request["data"])
        return patch if (version, patch) in trim(repo, versions) else None
    raise ValueError


def stage_parts(stage, count):
    if not re.fullmatch(STAGE, stage) or not 1 <= count <= 80:
        raise ValueError
    return [stage] + [f"{stage}.{i}" for i in range(1, count)]


def allocate(count=1):
    handle, path = tempfile.mkstemp(dir=".", prefix=".review-")
    os.close(handle)
    name = os.path.basename(path)
    created = [name]
    try:
        for part in stage_parts(name, count)[1:]:
            os.close(os.open(part, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600))
            created.append(part)
        return name
    except Exception:
        for part in created:
            remove(part)
        raise


def consume(stage, action, count):
    paths = stage_parts(stage, count)
    try:
        if action == "discard":
            return b"null"
        options = bytearray()
        for path in paths:
            options.extend(read(path, staged=True))
            if len(options) > ENTRY:
                raise ValueError
        if action == "prune":
            for name in os.listdir():
                if re.fullmatch(STAGE + r"(?:\.\d+)?", name) and os.lstat(name).st_mtime < time.time() - 600:
                    remove(name)
        return options if action == "next" else encode(store(action, json.loads(options)))
    finally:
        for path in paths:
            remove(path)


def run(home, action, stage=None, count="1"):
    directory = Path(home) / "git-hosts-private"
    if not directory.is_absolute():
        raise ValueError
    try:
        fd = os.open(directory, os.O_DIRECTORY | os.O_NOFOLLOW | os.O_RDONLY)
    except FileNotFoundError:
        if action == "allocate":
            return
        raise
    info = os.fstat(fd)
    if info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) != 0o700:
        raise PermissionError
    os.fchdir(fd)
    fcntl.flock(fd, fcntl.LOCK_EX)
    if action == "allocate":
        print(allocate(int(stage or 1)))
        return
    if action == "cached":
        # Index replacement, stale patch removal and this lookup share one lock.
        match = CACHE.fullmatch(stage)
        if not match or not match[3]:
            raise ValueError
        check(os.lstat(match[2]))
        check(os.lstat(match[1] + SUFFIX))
        raw = encode(load(stage))
        stage = None
    else:
        raw = consume(stage, action, int(count))
    if len(raw) > 7 * MIB:
        end = 7 * MIB
        while raw[end] & 0xc0 == 0x80:
            end -= 1
        stage = stage or allocate()
        replace(stage, raw[end:])
        raw = b"+" + stage.encode() + b"\n" + raw[:end]
    else:
        raw = b"=" + raw
    os.close(fd)
    sys.stdout.buffer.write(raw)


if __name__ == "__main__":
    try:
        run(*sys.argv[1:])
    except Exception:
        sys.exit("Cannot access the private review cache.")
