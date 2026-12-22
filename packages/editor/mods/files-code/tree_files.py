"""Perform one operation on an entry in the working directory."""
import ctypes
import errno
import json
import os
import re
import shutil
import sys
import tempfile


def entry(name):
    if (not name.strip() or name in {".", ".."} or name.lower() == ".git"
            or "/" in name or os.path.basename(name) != name or "\0" in name):
        raise ValueError("Enter a single file or folder name.")
    if os.name == "nt":
        from pathlib import PureWindowsPath
        if (PureWindowsPath(name).is_reserved() or name.endswith((" ", "."))
                or any(c in '<>:"|?*' or ord(c) < 32 for c in name)):
            raise ValueError("This name cannot be used on Windows.")
    return name


def rename(source, target):
    # Plain POSIX rename replaces its destination. Ask the kernel to fail on
    # collision, including if another process creates the target concurrently.
    if os.name == "nt":
        os.rename(source, target)
        return
    libc = ctypes.CDLL(None, use_errno=True)
    old, new = os.fsencode(source), os.fsencode(target)
    if sys.platform == "darwin":
        status = libc.renamex_np(old, new, 4)  # RENAME_EXCL
    elif hasattr(libc, "renameat2"):
        status = libc.renameat2(-100, old, -100, new, 1)  # AT_FDCWD, RENAME_NOREPLACE
    else:
        raise ValueError("This system does not support renaming without overwriting.")
    if status:
        code = ctypes.get_errno()
        raise OSError(code, os.strerror(code), target)


def relative(path):
    # A tree path under the working directory ("." is the directory itself).
    parts = path.split("/")
    if path != "." and (os.path.isabs(path) or "\0" in path or any(p in {"", ".", ".."} for p in parts)):
        raise ValueError("Invalid path.")
    return path


def move(source, folder):
    if not os.path.lexists(source):
        raise ValueError("This entry no longer exists.")
    if not os.path.isdir(folder):
        raise ValueError("The destination folder no longer exists.")
    origin, destination = os.path.realpath(source), os.path.realpath(folder)
    if os.path.isdir(source) and not os.path.islink(source) and (
            destination == origin or destination.startswith(origin + os.sep)):
        raise ValueError("A folder cannot be moved into itself.")
    target = os.path.join(folder, os.path.basename(source))
    try:
        rename(source, target)
    except OSError as error:
        if error.errno != errno.EXDEV:
            raise
        # Another file system: copy and remove, still refusing to replace.
        if os.path.lexists(target):
            raise OSError(errno.EEXIST, os.strerror(errno.EEXIST), target)
        shutil.move(source, target)


def copy_names(name, folder):
    stem, ext = (name, "") if folder else os.path.splitext(name)
    match = re.fullmatch(r"(.+) copy(?: (\d+))?", stem, re.DOTALL)
    first = 1
    if match:
        stem = match[1]
        first = int(match[2] or 1) + 1
    for n in range(first, first + 999):
        yield stem + (" copy" if n == 1 else f" copy {n}") + ext


def copy_entry(source, duplicate):
    if not duplicate and not os.path.isabs(source):
        raise ValueError("Choose an absolute path to add.")
    name = entry(os.path.basename(source))
    if not duplicate and os.path.lexists(name):
        raise FileExistsError(errno.EEXIST, os.strerror(errno.EEXIST), name)
    folder = os.path.isdir(source)
    recursive = folder and not os.path.islink(source)
    if recursive:
        origin, destination = os.path.realpath(source), os.getcwd()
        if origin == destination or destination.startswith(origin.rstrip(os.sep) + os.sep):
            raise ValueError("A folder cannot be copied into itself.")

    # Stage in the destination folder. Publish only a complete copy, and
    # never replace another process's file, even if it appeared mid-copy.
    with tempfile.TemporaryDirectory(prefix=".herdr-copy-", dir=".") as temp:
        staged = os.path.join(temp, "item")
        if recursive:
            shutil.copytree(source, staged, symlinks=True)
        else:
            shutil.copy2(source, staged, follow_symlinks=False)
        for target in copy_names(name, folder) if duplicate else [name]:
            try:
                rename(staged, target)
                return target
            except FileExistsError:
                if not duplicate:
                    raise
    raise ValueError("Could not find an unused copy name.")


def main():
    action, name, *args = sys.argv[1:]
    if action in {"duplicate", "add"}:
        if action == "duplicate":
            entry(name)
        print(json.dumps(copy_entry(name, action == "duplicate")))
        return
    if action == "move":
        move(relative(name), relative(args[0]))
        return
    entry(name)
    if action == "file":
        with open(name, "xb"):
            pass
    elif action == "folder":
        os.mkdir(name)
    elif action == "rename":
        target = entry(args[0])
        if name != target:
            rename(name, target)
    elif action == "delete":
        if os.path.islink(name) or not os.path.isdir(name):
            os.unlink(name)
        else:
            shutil.rmtree(name)
    else:
        raise ValueError("Unknown file action.")


if __name__ == "__main__":
    try:
        main()
    except OSError as error:
        detail = "An entry with that name already exists." if error.errno in (errno.EEXIST, errno.ENOTEMPTY) else str(error)
        sys.exit(detail)
    except ValueError as error:
        sys.exit(str(error))
