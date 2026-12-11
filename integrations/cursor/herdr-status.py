"""Publish Cursor CLI lifecycle events to the Herdr terminal running it."""

import json
import os
import re
import sqlite3
import subprocess
import sys
from contextlib import closing
from pathlib import Path


def write_status(path, report):
    try:
        fd = os.open(path, os.O_WRONLY | os.O_NOCTTY | os.O_NONBLOCK)
        try:
            if os.isatty(fd):
                os.write(fd, report)
                return True
        finally:
            os.close(fd)
    except OSError:
        pass
    return False


def report_status(state):
    fields = "state=clear" if state == "clear" else f"state={state}:app=cursor"
    report = f"\x1b]7501;{fields}\x1b\\".encode("ascii")
    if write_status("/dev/tty", report):
        return

    # Cursor can launch its hook shell detached. On macOS the CLI ancestor
    # still owns the Herdr pane's tty, even with several sessions open.
    pid = os.getppid()
    while pid > 1:
        row = subprocess.run(
            ["/bin/ps", "-p", str(pid), "-o", "ppid=,tty="],
            capture_output=True, text=True, check=False,
        ).stdout.split()
        if len(row) != 2:
            return
        parent, tty = row
        if re.fullmatch(r"ttys\d+", tty):
            write_status("/dev/" + tty, report)
            return
        pid = int(parent)


def prompt_is_idle(terminal):
    # A follow-up can also be removed from Cursor's queue without a hook.
    # Only use a recognizable input box on the current screen as evidence.
    env = os.environ.copy()
    if env.get("HC_TERMINAL_SOCKET"):
        env["HC_SOCKET"] = env["HC_TERMINAL_SOCKET"]
    try:
        result = subprocess.run(
            ["hc", "read", terminal, "--lines", "0"], env=env,
            capture_output=True, text=True, errors="replace", timeout=2,
        )
    except (OSError, subprocess.TimeoutExpired):
        return False
    lines = result.stdout.rstrip().splitlines()
    if result.returncode or any(line.lstrip().startswith("┌─ follow-ups ") for line in lines):
        return False
    footer = "\n".join(lines[-10:])
    return "ctrl+c to stop" not in footer.lower() and bool(re.search(
        r"^\s*→[^\n]*\n\s*▀{3,}", footer, re.MULTILINE,
    ))


def publish_event(terminal, event, state):
    # Hooks are separate processes. Serialize the generation check and the
    # terminal write so an older stop cannot race a newer submission.
    directory = Path.home() / ".cursor" / "herdr-state"
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    core = os.environ.get("HC_TERMINAL_SOCKET") or os.environ.get("HC_SESSION", "")
    session = event.get("conversation_id") or event.get("session_id")
    name = event["hook_event_name"]
    generation = event.get("generation_id") if name in ("beforeSubmitPrompt", "stop") else None
    with closing(sqlite3.connect(directory / "turns.sqlite3")) as db, db:
        db.execute("""CREATE TABLE IF NOT EXISTS turns (
            core TEXT, terminal TEXT, session TEXT, generation TEXT, state TEXT,
            PRIMARY KEY (core, terminal))""")
        db.execute("BEGIN IMMEDIATE")
        row = db.execute("SELECT session, generation, state FROM turns WHERE core=? AND terminal=?",
                         (core, terminal)).fetchone()
        if row and name in ("stop", "sessionEnd"):
            last_session, last_generation, last_state = row
            if (session and last_session and session != last_session) or last_state == "clear":
                return
            # Cursor calls beforeSubmitPrompt when queuing the follow-up. It
            # does not call it a second time when that generation starts.
            if name == "stop" and generation and last_generation and generation != last_generation:
                if last_state != "working" or not prompt_is_idle(terminal):
                    return
        db.execute("INSERT OR REPLACE INTO turns VALUES (?, ?, ?, ?, ?)",
                   (core, terminal, session, generation, state))
        report_status(state)


def main():
    terminal = os.environ.get("HC_TERMINAL_ID")
    if not terminal:
        return
    event = json.load(sys.stdin)
    if event.get("is_background_agent") or event.get("subagent_id"):
        return
    name = event.get("hook_event_name")
    state = {
        "sessionStart": "idle",
        "beforeSubmitPrompt": "working",
        "sessionEnd": "clear",
    }.get(name)
    if name == "stop":
        state = {"aborted": "idle", "error": "error", "completed": "done"}.get(
            event.get("status")
        )
    if state:
        try:
            publish_event(terminal, event, state)
        except (OSError, sqlite3.Error):
            # Keep ordinary lifecycle reports available on a read-only profile.
            report_status(state)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError):
        pass
    print("{}")
