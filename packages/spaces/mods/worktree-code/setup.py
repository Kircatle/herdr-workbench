"""Run inside an isolated Python process on the machine that owns both checkouts."""
import json
import os
import re
import shutil
import stat
import subprocess
import sys
import unicodedata
from contextlib import ExitStack
from pathlib import Path


class Blocked(Exception):
    pass


def require(condition):
    if not condition:
        raise Blocked()


def worktree_rules(raw):
    rules = json.loads(raw)
    if rules is None:
        return {"copy": [".env"], "link": [".venv", "venv"]}
    require(isinstance(rules, dict) and set(rules) == {"copy", "link"})
    seen = set()
    for mode, paths in rules.items():
        require(isinstance(paths, list))
        for path in paths:
            require(isinstance(path, str) and not re.search(r"^[A-Za-z]:|^~|[\\\x00-\x1f\x7f]", path))
            key = unicodedata.normalize("NFC", path).casefold()
            for part in key.split("/"):
                require(part == part.strip() and part not in ("", ".", "..", ".git"))
                require(mode != "link" or part != ".env")
            require(len(seen) < 64 and key not in seen)
            require(not any(p.startswith(key + "/") or key.startswith(p + "/") for p in seen))
            seen.add(key)
    return rules


def check_folder(fd, folder):
    info = os.fstat(fd)
    require(folder.resolve(strict=True) == folder and os.path.samestat(info, folder.lstat()))
    require(info.st_uid == os.getuid() and not info.st_mode & 0o022)


def folder_fd(stack, folder, parent=None, create=False):
    name = folder.name if parent is not None else folder
    if create:
        try:
            os.mkdir(name, mode=0o700, dir_fd=parent)
        except FileExistsError:
            pass
    fd = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent)
    stack.callback(os.close, fd)
    check_folder(fd, folder)
    return fd


def file_info(fd, name, private=False):
    try:
        info = os.stat(name, dir_fd=fd, follow_symlinks=False)
    except FileNotFoundError:
        return None
    require(info.st_uid == os.getuid() and not info.st_mode & 0o022 and info.st_mode & 0o400)
    if private:
        require(stat.S_IMODE(info.st_mode) == 0o600)
    if name.casefold() == ".env" or not stat.S_ISDIR(info.st_mode):
        require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1)
    return info


def unchanged(before, after):
    return (after and os.path.samestat(before, after) and before.st_size == after.st_size and
            before.st_ctime_ns == after.st_ctime_ns and before.st_mtime_ns == after.st_mtime_ns)


def copy_file(src, dst, name, expected, before_publish):
    # Publish a complete, independent file. A competing create (including a
    # dangling symlink) must never be overwritten, even during a manual retry.
    incoming = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=src)
    with os.fdopen(incoming, "rb") as source:
        require(unchanged(expected, os.fstat(incoming)))
        temporary = ".herdr-" + os.urandom(16).hex()
        flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW
        outgoing = os.open(temporary, flags, 0o600, dir_fd=dst)
        created = os.fstat(outgoing)
        private = name.casefold() == ".env"
        try:
            with os.fdopen(outgoing, "wb") as copy:
                os.fchmod(outgoing, 0o600 if private or not expected.st_mode & 0o100 else 0o700)
                shutil.copyfileobj(source, copy)
            before_publish()
            require(unchanged(expected, file_info(src, name)))
            written = os.stat(temporary, dir_fd=dst, follow_symlinks=False)
            require(os.path.samestat(created, written) and written.st_nlink == 1 and written.st_size == expected.st_size)
            os.link(temporary, name, src_dir_fd=dst, dst_dir_fd=dst, follow_symlinks=False)
        finally:
            if os.path.samestat(created, os.stat(temporary, dir_fd=dst, follow_symlinks=False)):
                os.unlink(temporary, dir_fd=dst)
        require(os.path.samestat(created, file_info(dst, name, private)))


def copy_directory(src, dst, source, target):
    # Both parents are pinned. Never merge into a directory that already
    # exists, follow a link inside a copy, or copy embedded Git metadata.
    with ExitStack() as stack:
        incoming = folder_fd(stack, source, src)
        os.mkdir(target.name, mode=0o700, dir_fd=dst)
        outgoing = folder_fd(stack, target, dst)
        for name in os.listdir(incoming):
            require(name.casefold() != ".git")
            info = file_info(incoming, name)
            if stat.S_ISDIR(info.st_mode):
                copy_directory(incoming, outgoing, source / name, target / name)
            else:
                copy_file(incoming, outgoing, name, info, lambda: check_folder(outgoing, target))


def setup_worktree(top, target, raw, git, verify, *, new, review=False, manual=False, revisions=("HEAD",)):
    """Rules apply on creation only. A PR may also inspect or explicitly copy .env later."""
    try:
        require(os.name == "posix" and hasattr(os, "O_NOFOLLOW"))
        rules = worktree_rules(raw) if new else {"copy": [], "link": []}
    except (Blocked, TypeError, ValueError):
        return "blocked", True

    def untracked(root, path, refs):
        # Include staged deletions, committed files, case aliases and submodules.
        spec = ":(top,icase,literal)" + path
        require(not git("ls-files", "--cached", "-z", "--", spec, cwd=root))
        for rev in set(refs):
            parent = path.rpartition("/")[0]
            args = ("--", parent + "/") if parent else ()
            tree = git("--literal-pathspecs", "ls-tree", "--full-tree", "--name-only", "-z", rev, *args, cwd=root)
            require(all(entry.casefold() != path.casefold() for entry in tree.split("\0")))

    def prepare_one(path, action):
        env = path == ".env"
        parts = path.split("/")
        name = parts[-1]
        with ExitStack() as stack:
            dst = folder_fd(stack, target)
            if env:
                untracked(target, path, revisions)
                if file_info(dst, name, private=True):
                    return "ready"
            if top == target:
                return "missing"
            source = top
            if action == "link" and (top / path).is_symlink():
                # An existing worktree may already have the link we created.
                # Link directly to the same relative path in its original
                # checkout, never through a chain or into another project.
                untracked(top, path, ("HEAD",))
                linked = Path(os.readlink(top / path))
                require(linked.is_absolute())
                source = linked.parents[len(parts) - 1]
                require(source not in (top, target) and linked == source / path)
                listing = git("worktree", "list", "--porcelain", "-z", cwd=top)
                require(any(record.split("\0", 1)[0] == "worktree " + str(source)
                            for record in listing.split("\0\0")))
            require(source / path != target and source / path not in target.parents)
            src = folder_fd(stack, source)
            origin, destination = source, target
            try:
                for part in parts[:-1]:
                    origin /= part
                    src = folder_fd(stack, origin, src)
            except FileNotFoundError:
                return "missing"
            info = file_info(src, name)
            if not info:
                return "missing"
            if action == "link" and name in (".venv", "venv"):
                require(stat.S_ISDIR(info.st_mode))
            untracked(source, path, ("HEAD",))
            if not action:
                return "available"
            if not env:
                untracked(target, path, revisions)
            for part in parts[:-1]:
                destination /= part
                dst = folder_fd(stack, destination, dst, create=True)

            def before_publish():
                verify()
                if env:
                    untracked(top, path, ("HEAD",))
                    untracked(target, path, revisions)
                check_folder(src, origin)
                check_folder(dst, destination)
                require(unchanged(info, file_info(src, name)))

            if action == "link":
                before_publish()
                os.symlink(str(origin / name), name, dir_fd=dst)
            elif stat.S_ISDIR(info.st_mode):
                before_publish()
                copy_directory(src, dst, origin / name, destination / name)
            else:
                copy_file(src, dst, name, info, before_publish)
            return "ready"

    actions = {path: mode for mode, paths in rules.items() for path in paths}
    if manual:
        actions[".env"] = "copy"
    elif review:
        actions.setdefault(".env", None)
    env_status, warning = "missing", False
    for path, action in actions.items():
        try:
            status = prepare_one(path, action)
        except (Blocked, FileExistsError):
            status = "blocked"
        except (Exception, SystemExit):
            # A missing tool or failed copy must not disable the terminal or
            # prevent an independent rule from running.
            status = "error"
        if path == ".env":
            env_status = status
        if action and status in ("blocked", "error"):
            warning = True
    return env_status, warning


def setup_regular():
    top = Path.cwd()
    target = Path(sys.argv[1])
    env = {k: os.environ[k] for k in ("HOME", "PATH", "LANG", "LC_ALL", "LC_CTYPE") if k in os.environ}
    env.update(GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=os.devnull, GIT_ALLOW_PROTOCOL="",
               GIT_NO_LAZY_FETCH="1", GIT_TERMINAL_PROMPT="0")

    def git(*args, cwd):
        return subprocess.run(["git", "--no-replace-objects", "--no-optional-locks",
                               "-c", "core.fsmonitor=false", "-c", "core.hooksPath=" + os.devnull, *args],
                              cwd=cwd, env=env, check=True, timeout=20, stdin=subprocess.DEVNULL,
                              stdout=subprocess.PIPE, stderr=subprocess.DEVNULL).stdout.decode().rstrip("\r\n")

    def roots(folder):
        paths = git("rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir",
                    "--absolute-git-dir", cwd=folder).splitlines()
        return [Path(p).resolve(strict=True) for p in paths]

    def verify():
        root, common, _ = roots(top)
        dest, shared, admin = roots(target)
        require(root == top and dest == target and common == shared and admin.parent == common / "worktrees")
        require(stat.S_ISREG((target / ".git").lstat().st_mode))
        backlink = (admin / "gitdir").read_text().rstrip("\r\n")
        require((admin / backlink).resolve(strict=True) == target / ".git")
        require(git("rev-parse", "--verify", "HEAD", cwd=target) == head)

    try:
        require(target.is_absolute() and not target.is_symlink())
        target = target.resolve(strict=True)
        require(top != target and target not in top.parents)
        head = git("rev-parse", "--verify", "HEAD", cwd=target)
        verify()
        _, warning = setup_worktree(top, target, sys.argv[2], git, verify, new=True)
        if warning:
            sys.exit(1)
    except Exception:
        sys.exit(1)
