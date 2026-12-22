"""Resolve local CLI checklists by foreground PID. Return paths, never chat content."""

import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys


def open_files(pids):
    """One lsof snapshot for all macOS agents. Linux exposes the same paths in procfs."""
    files = {pid: set() for pid in pids}
    if not files:
        return files
    if sys.platform.startswith("linux"):
        for pid, paths in files.items():
            try:
                for fd in (Path("/proc") / str(pid) / "fd").iterdir():
                    try:
                        paths.add(Path(os.readlink(fd)))
                    except OSError:
                        continue
            except OSError:
                continue
        return files
    try:
        result = subprocess.run(
            [shutil.which("lsof") or "/usr/sbin/lsof", "-nP", "-p", ",".join(map(str, files)), "-Fpn0"],
            capture_output=True, timeout=3,
        )
    except (OSError, subprocess.TimeoutExpired):
        return files
    pid = None
    for raw in result.stdout.split(b"\0"):
        field = raw.lstrip(b"\n")
        if field.startswith(b"p") and field[1:].isdigit():
            pid = int(field[1:])
        elif field.startswith(b"n/") and pid in files:
            files[pid].add(Path(os.fsdecode(field[1:])))
    return files


def record(path, limit):
    with path.open("rb") as stream:
        line = stream.readline(limit + 1) if path.suffix == ".jsonl" else stream.read(limit + 1)
    if len(line) <= limit:
        data = json.loads(line)
        if isinstance(data, dict):
            return data
    return {}


def session_id(value):
    return isinstance(value, str) and re.fullmatch(r"[\w-][\w.-]{0,127}", value, re.ASCII)


def codex(paths):
    # A CLI can also hold subagents' rollouts. Ignore those and any ambiguous set.
    candidates = []
    for path in paths:
        if not path.match("sessions/*/*/*/rollout-*.jsonl"):
            continue
        meta = record(path, 512 * 1024)
        info = meta.get("payload")
        if meta.get("type") != "session_meta" or not isinstance(info, dict) or info.get("source") != "cli":
            continue
        session = info.get("id")
        if session_id(session) and path.stem.endswith("-" + session):
            candidates.append((session, path))
    if len(candidates) == 1:
        return candidates[0]


def cursor(paths):
    # Cursor holds its own store open. Only its path is needed to find the local transcript.
    stores = [p for p in paths if p.match("chats/*/*/store.db")]
    if len(stores) != 1:
        return
    store = stores[0]
    session = store.parent.name
    if not session_id(session):
        return
    projects = store.parents[3] / "projects"
    matches = list(projects.glob(f"*/agent-transcripts/{session}/{session}.jsonl"))
    matches.extend(projects.glob(f"*/agent-transcripts/{session}.jsonl"))
    if len(matches) == 1:
        return session, matches[0]


def gigacode(pid):
    root = next((os.environ[key] for key in ("GIGACODE_RUNTIME_DIR", "QWEN_RUNTIME_DIR",
                                             "GIGACODE_HOME", "QWEN_HOME") if os.environ.get(key)), None)
    home = Path(root).expanduser() if root else Path.home() / ".gigacode"
    info = record(home / "sessions" / f"{pid}.json", 64 * 1024)
    session = info.get("sessionId")
    if info.get("pid") == pid and session_id(session):
        return session, home / "todos" / f"{session}.json"


def discover(queries):
    readers = {"codex": codex, "cursor": cursor}
    files = open_files(pid for kind, pid in queries if kind in readers)
    result = []
    for kind, pid in queries:
        try:
            source = gigacode(pid) if kind == "gigacode" else readers[kind](files[pid])
            if source:
                session, path = source
                result.append(dict(kind=kind, pid=pid, session=session, transcript=str(path)))
        except (OSError, ValueError, KeyError, RecursionError):
            continue  # A session can disappear or be mid-write during the lookup.
    return result


if __name__ == "__main__":
    print(json.dumps(discover(json.loads(sys.argv[1]))))
