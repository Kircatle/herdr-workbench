import { exec } from "herdr";
import { helperCall, withInput } from "./input.js";

// The receiver runs on the project machine. All content stays off the
// command line. In particular, never source .env or pass it to Git.
const receiver = String.raw`
import fcntl, json, os, re, stat, subprocess, sys
from pathlib import Path

action, project, worktree, sha, branch = sys.argv[1:]
target = Path(worktree)
env = {k: os.environ[k] for k in ("PATH", "HOME", "LANG", "LC_ALL", "LC_CTYPE") if k in os.environ}
env.update(GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=os.devnull, GIT_ATTR_NOSYSTEM="1",
           GIT_ALLOW_PROTOCOL="", GIT_NO_LAZY_FETCH="1", GIT_TERMINAL_PROMPT="0")

def require(condition):
    if not condition:
        raise ValueError()

def git(cwd, *args):
    return subprocess.run(["git", "--no-lazy-fetch", "--no-replace-objects", "--no-optional-locks",
                           "-c", "core.hooksPath=" + os.devnull, "-c", "core.fsmonitor=false",
                           *args], cwd=cwd, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, check=True, timeout=10).stdout

def regular(info):
    require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1)

def verify(directory):
    folder = os.fstat(directory)
    require(target.resolve(strict=True) == target and os.path.samestat(target.stat(), folder))
    require(folder.st_uid == os.getuid() and not folder.st_mode & 0o022)
    regular((target / ".git").lstat())
    common = Path(git(project, "rev-parse", "--path-format=absolute", "--git-common-dir").decode().rstrip("\r\n")).resolve(strict=True)
    paths = git(target, "rev-parse", "--path-format=absolute", "--show-toplevel",
                "--git-common-dir", "--absolute-git-dir").decode().splitlines()
    root, shared, admin = [Path(p).resolve(strict=True) for p in paths]
    require(root == target and shared == common and admin.parent == common / "worktrees")
    for name in ("herdr-review-ready", "gitdir", "HEAD"):
        regular((admin / name).lstat())
    backlink = (admin / "gitdir").read_text().rstrip("\r\n")
    require((admin / backlink).resolve(strict=True) == target / ".git")
    # Local fixes may advance the worktree. Only accept the branch created
    # for this checkout and descendants of the reviewed commit.
    head = git(target, "rev-parse", "--verify", "HEAD").strip().decode()
    marker = admin / "herdr-review-branch"
    if branch:
        require(re.fullmatch("herdr/" + re.escape(target.name) + r"(?:-(?:[2-9]|[1-9][0-9]+))?", branch))
        ref = "refs/heads/" + branch
        regular(marker.lstat())
        require(marker.read_bytes() == (ref + " " + sha + "\n").encode())
        require((admin / "HEAD").read_text().strip() == "ref: " + ref)
        require(git(target, "symbolic-ref", "HEAD").strip().decode() == ref)
        git(target, "merge-base", "--is-ancestor", sha, head)
    else:
        require(not marker.exists() and (admin / "HEAD").read_text().strip() == sha == head)
    # Include spelling variants on case-insensitive filesystems, even if
    # a tracked file has been staged for deletion.
    index = git(target, "ls-files", "--cached", "-z", "--", ":(top,glob).*")
    tree = git(target, "ls-tree", "--full-tree", "--name-only", "-z", sha)
    if head != sha:
        tree += git(target, "ls-tree", "--full-tree", "--name-only", "-z", head)
    require(not any(p.lower() == b".env" for p in (tree + index).split(b"\0")))

def current(directory, stream):
    info = os.fstat(stream.fileno())
    regular(info)
    require(info.st_uid == os.getuid() and stat.S_IMODE(info.st_mode) == 0o600)
    require(os.path.samestat(info, os.stat(".env", dir_fd=directory, follow_symlinks=False)))
    stream.seek(0)
    data = stream.read()
    require(b"\0" not in data)
    return data

def save(directory, stream, before):
    update = json.load(sys.stdin.buffer)
    expected, text = update["expected"].encode(), update["text"].encode()
    require(b"\0" not in text)
    if before != expected:
        return "changed"
    name = ".herdr-env-" + os.urandom(16).hex()
    fd = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=directory)
    created = os.fstat(fd)
    try:
        with os.fdopen(fd, "wb") as out:
            os.fchmod(fd, 0o600)
            out.write(text)
            out.flush()
            os.fsync(fd)
            verify(directory)
            regular(os.fstat(fd))
            require(os.path.samestat(os.fstat(fd), os.stat(name, dir_fd=directory, follow_symlinks=False)))
            if current(directory, stream) != expected:
                return "changed"
            os.replace(name, ".env", src_dir_fd=directory, dst_dir_fd=directory)
            name = None
            return "saved"
    finally:
        if name and os.path.samestat(created, os.stat(name, dir_fd=directory, follow_symlinks=False)):
            os.unlink(name, dir_fd=directory)

def main():
    directory = os.open(target, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        verify(directory)
        regular(os.stat(".env", dir_fd=directory, follow_symlinks=False))
        fd = os.open(".env", os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
        with os.fdopen(fd, "rb") as stream:
            fcntl.flock(fd, (fcntl.LOCK_SH if action == "read" else fcntl.LOCK_EX) | fcntl.LOCK_NB)
            before = current(directory, stream)
            if action == "read":
                return json.dumps(before.decode())
            return save(directory, stream, before)
    finally:
        os.close(directory)

try:
    print(main())
except Exception:
    sys.exit(1)
`;

function location(session) {
  const { cwd, on } = session?.context ?? {};
  const absolute = path => typeof path === "string" && path.startsWith("/") && !/[\x00-\x1f]/.test(path);
  if (session?.env !== "ready" || !absolute(cwd) || !absolute(session.worktree) ||
      typeof session.headSha !== "string" || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(session.headSha))
    throw new Error("Review .env is unavailable. Reopen this review.");
  return { cwd, on, paths: [cwd, session.worktree, session.headSha, session.branch ?? ""] };
}

export async function readReviewEnv(session) {
  const { cwd, on, paths } = location(session);
  try {
    const result = await exec("python3", ["-IBS", "-c", receiver, "read", ...paths], { cwd, on, timeout: 30000 });
    if (result.code === 0 && !result.truncated) {
      const text = JSON.parse(result.stdout);
      if (typeof text === "string") return text;
    }
  } catch {}
  throw new Error("Cannot read review .env. Check the worktree and reopen this review.");
}

export async function writeReviewEnv(session, text, expected) {
  const { cwd, on, paths } = location(session);
  let status;
  if (typeof text === "string" && typeof expected === "string") {
    try {
      status = await withInput(JSON.stringify({ text, expected }), stage =>
        helperCall(["analyze", stage, on ?? "", cwd, "30", "-IBSc", receiver, "write", ...paths]));
    } catch {}
  }
  if (status === "changed")
    throw Object.assign(new Error("Review .env changed on disk. Reopen it before saving."), { code: "changed" });
  if (status !== "saved") throw new Error("Cannot save review .env. Check the worktree and reopen this review.");
}
