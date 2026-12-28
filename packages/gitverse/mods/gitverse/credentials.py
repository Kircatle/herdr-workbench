"""Manage private Git account files. No tokens enter or leave this process."""

import os
import re
import stat
import sys
import tempfile
from pathlib import Path


def require_owned(fd, kind):
    info = os.fstat(fd)
    if info.st_uid != os.getuid() or not kind(info.st_mode):
        raise PermissionError
    return info


def manage(home, action, slot=None):
    directory = Path(home) / "git-hosts-private"
    if os.name != "posix" or not directory.is_absolute():
        raise ValueError
    if action == "allocate" and slot is None:
        directory.mkdir(mode=0o700, exist_ok=True)
    elif action not in ("secure", "check", "remove") or not re.fullmatch(r"[a-z0-9_-]{8,64}", slot or ""):
        raise ValueError

    flags = os.O_RDONLY | os.O_NOFOLLOW
    dir_fd = os.open(directory, flags | os.O_DIRECTORY)
    try:
        info = require_owned(dir_fd, stat.S_ISDIR)
        if stat.S_IMODE(info.st_mode) != 0o700:
            raise PermissionError
        if action == "allocate":
            fd, path = tempfile.mkstemp(dir=directory, prefix="git-")
            os.close(fd)
            return os.path.basename(path)
        if action == "remove":
            # Synchronize with the cache helper's slot check and atomic writes.
            import fcntl
            fcntl.flock(dir_fd, fcntl.LOCK_EX)
        fd = os.open(slot, flags | os.O_NONBLOCK, dir_fd=dir_fd)
        try:
            info = require_owned(fd, stat.S_ISREG)
            if info.st_nlink != 1:
                raise PermissionError
            if action == "remove":
                os.unlink(slot, dir_fd=dir_fd)
                # Unlink the optional snapshot by name without following links.
                try:
                    os.unlink(f"reviews.{slot}.json", dir_fd=dir_fd)
                except FileNotFoundError:
                    pass
                for name in os.listdir(dir_fd):
                    if re.fullmatch(rf"open\.{slot}\.[a-f0-9]{{64}}(?:\.[a-f0-9]{{64}})?\.json\.gz", name):
                        os.unlink(name, dir_fd=dir_fd)
            elif action == "secure":
                # Herdr atomically replaces the empty file when writing.
                os.fchmod(fd, 0o600)
            elif stat.S_IMODE(info.st_mode) != 0o600:
                raise PermissionError
        finally:
            os.close(fd)
    finally:
        os.close(dir_fd)


if __name__ == "__main__":
    try:
        slot = manage(*sys.argv[1:])
        if slot:
            print(slot)
    except FileNotFoundError:
        if sys.argv[2] == "check":
            print("missing")
        elif sys.argv[2] != "remove":
            sys.exit("Missing private Git account directory or file.")
    except (TypeError, ValueError, OSError):
        sys.exit("Cannot access private Git accounts. Check ownership and permissions (0700 directory, 0600 files).")
