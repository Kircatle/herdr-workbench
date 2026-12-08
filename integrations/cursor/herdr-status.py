"""Publish Cursor CLI lifecycle events to the Herdr terminal running it."""

import json
import os
import re
import subprocess
import sys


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


def main():
    if not os.environ.get("HC_TERMINAL_ID"):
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
        report_status(state)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError):
        pass
    print("{}")
