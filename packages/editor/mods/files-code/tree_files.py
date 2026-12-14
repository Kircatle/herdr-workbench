"""Perform one operation on an entry in the working directory."""
import ctypes
import errno
import os
import shutil
import sys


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


def main():
    action, name, *args = sys.argv[1:]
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
