import { appHome, exec, readTextFile, shared } from "herdr";

const pending = new Map();
const errors = {
  2: "Open this repository in a Git checkout on the project machine.",
  3: "The reviewed commit is missing locally. Try Refresh or fetch the request branch on the project machine.",
  4: "Choose an absolute worktrees.directory outside the project checkouts, or use ~/.herdr/worktrees.",
  5: "The review worktree is busy, incomplete or no longer on its review branch. Check it on the project machine.",
  6: "Could not prepare the review worktree. Check disk space, permissions and local Git objects. Try Refresh.",
  7: "Review worktrees require Git with --no-lazy-fetch on the project machine.",
  8: "Git cannot create a local review branch under herdr/. Check the local branches on the project machine.",
  9: "The review worktree has local changes or untracked files. Save them elsewhere before refreshing.",
  10: "The request history changed. A fast-forward is not possible.",
  11: "A Git operation is in progress in the review worktree. Finish it before refreshing.",
  12: "The review branch has local commits. Refresh cannot move it automatically.",
  13: "The update would overwrite local or ignored files in the review worktree.",
  14: "Git could not fast-forward the review branch. Check the worktree and its locks.",
};

// One isolated process on the project's machine resolves paths and controls
// the environment for every Git subprocess. Only the path, branch and status leave it.
const prepare = String.raw`
import hashlib, json, os, re, shutil, stat, subprocess, sys, unicodedata
from pathlib import Path

directory, label, identity, sha, action, expected_path, rules, advance, expected_branch = sys.argv[1:]
origin = Path.cwd()
git_bin = shutil.which("git")
if not git_bin:
    sys.exit(7)
git_bin = os.path.abspath(git_bin)
env = {k: os.environ[k] for k in ("PATH", "HOME", "USERPROFILE", "TMPDIR", "TMP", "TEMP",
       "SYSTEMROOT", "COMSPEC", "LANG", "LC_ALL", "LC_CTYPE") if k in os.environ}
env.update(GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=os.devnull, GIT_ATTR_NOSYSTEM="1",
           GIT_ALLOW_PROTOCOL="", GIT_NO_LAZY_FETCH="1", GIT_TERMINAL_PROMPT="0", GIT_LFS_SKIP_SMUDGE="1")

def command(*args):
    return [git_bin, "--no-lazy-fetch", "--no-replace-objects", "--no-optional-locks",
            "-c", "core.hooksPath=" + os.devnull, "-c", "core.fsmonitor=false",
            "-c", "core.attributesFile=" + os.devnull, "-c", "submodule.recurse=false",
            "-c", "fetch.recurseSubmodules=false", "-c", "core.sparseCheckout=false",
            "-c", "core.untrackedCache=false", "-c", "status.submoduleSummary=false", *args]

def git(*args, cwd=origin, error=6, optional=False, commands=None):
    r = subprocess.run(command(*args), cwd=cwd, env=dict(env, LC_ALL="C") if commands else env,
                       stdin=subprocess.DEVNULL if commands is None else None, input=commands,
                       stdout=subprocess.PIPE, stderr=subprocess.PIPE if commands else subprocess.DEVNULL, timeout=120)
    if commands and r.returncode and b"unknown command: symref-update " in r.stderr:
        return None
    if r.returncode and not (optional and r.returncode == 1):
        sys.exit(7 if r.returncode == 129 else error)
    return r.stdout.decode("utf-8").rstrip("\r\n")

def roots(cwd):
    paths = git("rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir",
                "--absolute-git-dir", cwd=cwd, error=2).splitlines()
    if len(paths) != 3 or not all(os.path.isabs(p) for p in paths):
        sys.exit(2)
    return [Path(p).resolve(strict=True) for p in paths]

def checkouts():
    listing = git("worktree", "list", "--porcelain", "-z", error=2)
    if not listing.endswith("\0\0"):
        sys.exit(2)
    for record in listing[:-2].split("\0\0"):
        path, *fields = record.split("\0")
        if not path.startswith("worktree "):
            sys.exit(2)
        yield Path(path[9:]).resolve(), fields

def regular(file):
    try:
        info = file.lstat()
    except FileNotFoundError:
        sys.exit(5)
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
        sys.exit(5)
    return info

def verify():
    if not target.is_dir() or target.resolve() != target:
        sys.exit(5)
    regular(target / ".git")
    top, shared, admin = roots(target)
    if top != target or shared != common or admin.parent != common / "worktrees":
        sys.exit(5)
    regular(admin / "gitdir")
    regular(admin / "HEAD")
    backlink = (admin / "gitdir").read_text().rstrip("\r\n")
    if (admin / backlink).resolve() != target / ".git":
        sys.exit(5)
    return admin

def verify_tip(admin, ref):
    if (admin / "HEAD").read_text().rstrip("\r\n") != "ref: " + ref or \
       git("symbolic-ref", "HEAD", cwd=target, error=5) != ref:
        sys.exit(5)
    head = git("rev-parse", "--verify", "HEAD^{commit}", cwd=target, error=5)
    if head != sha:
        git("merge-base", "--is-ancestor", sha, head, cwd=target, error=5)
    return head

def free_ref():
    # A removed worktree may have left its own commits behind. Even if the
    # old tip matches, only the worktree's private marker can attest ownership.
    refs = git("for-each-ref", "--format=%(refname)", "refs/heads/herdr", error=5).splitlines()
    if "refs/heads/herdr" in refs or (common / "refs/heads/herdr").is_symlink():
        sys.exit(8)
    occupied.update("/".join(name.split("/")[:4]) for name in refs)
    number = 1
    while True:
        ref = base_ref if number == 1 else base_ref + "-" + str(number)
        if ref not in occupied and not os.path.lexists(common / ref) and \
           not git("symbolic-ref", "-q", "--no-recurse", ref, optional=True, error=5):
            return ref
        number += 1

def attach(admin):
    # Old Herdr worktrees have an empty ready marker and a detached HEAD.
    # Preserve that exact tip, including commits made before this upgrade.
    if regular(admin / "herdr-review-ready").st_size:
        sys.exit(5)
    marker = admin / "herdr-review-branch"
    if os.path.lexists(marker):
        ref = git("symbolic-ref", "HEAD", cwd=target, error=5)
        if existing is None or ref in occupied or "branch " + ref not in existing or \
           not re.fullmatch(re.escape(base_ref) + r"(?:-(?:[2-9]|[1-9][0-9]+))?", ref):
            sys.exit(5)
        if advance and ref != "refs/heads/" + expected_branch:
            sys.exit(5)
        head = verify_tip(admin, ref)
        bindings = [(ref + " " + sha + "\n").encode()]
        if advance and head == advance:
            bindings.append((ref + " " + advance + "\n").encode())
        if regular(marker).st_size != len(bindings[0]) or marker.read_bytes() not in bindings:
            sys.exit(5)
        if "HEAD " + head not in existing:
            sys.exit(5)
        return ref
    if advance:
        sys.exit(5)
    head = git("rev-parse", "--verify", "HEAD^{commit}", cwd=target, error=5)
    if (admin / "HEAD").read_text().rstrip("\r\n") != head:
        sys.exit(5)
    if existing is None:
        if head != sha:
            sys.exit(5)
    elif "detached" not in existing or "HEAD " + head not in existing:
        sys.exit(5)
    if head != sha:
        git("merge-base", "--is-ancestor", sha, head, cwd=target, error=5)
    ref = free_ref()
    # Create only, then point HEAD at the same object without touching files
    # or the index. Git before symref-update rejects the entire transaction.
    commands = ("start\noption no-deref\ncreate " + ref + " " + head +
                "\noption no-deref\nsymref-update HEAD " + ref + " oid " + head + "\ncommit\n")
    if git("update-ref", "--stdin", cwd=target, error=5, commands=commands.encode()) is None:
        git("update-ref", "--no-deref", ref, head, "", cwd=target, error=5)
        if (admin / "HEAD").read_text().rstrip("\r\n") != head or \
           git("rev-parse", "--verify", ref, cwd=target, error=5) != head:
            sys.exit(5)
        git("symbolic-ref", "HEAD", ref, cwd=target, error=5)
    if verify_tip(admin, ref) != head:
        sys.exit(5)
    with marker.open("xb") as out:
        out.write((ref + " " + sha + "\n").encode())
    return ref

def mask_drivers():
    # Conditional includes can change the effective filters in a linked
    # checkout. Mask every configured driver there before reading any files.
    keys = git("config", "--null", "--name-only", "--get-regexp",
               r"^(filter\..*\.(process|clean|smudge|required)|merge\..*\.driver|diff\..*\.(command|textconv))$",
               cwd=target, optional=True)
    keys = set(filter(None, keys.split("\0")))
    env["GIT_CONFIG_COUNT"] = str(len(keys))
    for i, key in enumerate(keys):
        env["GIT_CONFIG_KEY_" + str(i)] = key
        env["GIT_CONFIG_VALUE_" + str(i)] = "false" if key.endswith(".required") else ""

def populate():
    mask_drivers()
    git("read-tree", "--no-sparse-checkout", "--no-recurse-submodules", sha, cwd=target)
    git("checkout-index", "--all", cwd=target)

def folder_for(revision):
    key = json.dumps([str(common), identity, label, revision]).encode()
    return parent / (label + "-" + revision[:12] + "-" + hashlib.sha256(key).hexdigest()[:16])

def idle(admin):
    for name in ("index.lock", "HEAD.lock", "MERGE_HEAD", "MERGE_AUTOSTASH", "CHERRY_PICK_HEAD",
                 "REVERT_HEAD", "REBASE_HEAD", "rebase-apply", "rebase-merge", "sequencer", "BISECT_START"):
        if os.path.lexists(admin / name):
            sys.exit(11)
    regular(admin / "index")

def folded(path):
    return unicodedata.normalize("NFC", path).casefold().rstrip("/")

def clean(head):
    # Ignore rules are not permission to overwrite local files. Check both
    # sides of file/directory transitions, including case aliases on macOS.
    changes = git("diff-tree", "--no-commit-id", "--no-renames", "--no-ext-diff", "--no-textconv",
                  "--ignore-submodules=none", "-r", "--raw", "--no-abbrev", "-z", head, advance, cwd=target)
    names, parents, objects = set(), set(), set()
    fields = iter(changes.split("\0"))
    for header in fields:
        if not header:
            break
        before, after, old_oid, new_oid, _ = header.split()
        path = next(fields)
        if before == ":160000":
            module = target / path
            if module.is_symlink() or (module.exists() and any(module.iterdir())):
                sys.exit(13)
        # A partial clone can have both commits but still lack a blob.
        # Check both directions before writing the first working file.
        if before not in (":000000", ":160000"):
            objects.add(old_oid)
        if after not in ("000000", "160000"):
            objects.add(new_oid)
        name = folded(path)
        names.add(name)
        while "/" in name:
            name = name.rsplit("/", 1)[0]
            parents.add(name)
    if objects:
        types = git("cat-file", "--batch-check=%(objecttype)", cwd=target, error=3,
                    commands=("\n".join(objects) + "\n").encode())
        if types.splitlines() != ["blob"] * len(objects):
            sys.exit(3)

    git("diff-index", "--cached", "--quiet", "--no-ext-diff", "--no-textconv", "--ignore-submodules=none",
        head, "--", cwd=target, error=9)
    entries = git("ls-files", "-v", "-z", cwd=target)
    if any(not item.startswith("H ") for item in filter(None, entries.split("\0"))):
        sys.exit(9)  # skip-worktree or assume-unchanged can hide local edits.
    try:
        configured = worktree_rules(rules)
    except Exception:
        configured = {"copy": [], "link": []}
    status = git("status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignored=matching",
                 "--ignore-submodules=all", cwd=target)
    for entry in filter(None, status.split("\0")):
        if entry[:3] not in ("?? ", "!! "):
            sys.exit(9)
        path = entry[3:].rstrip("/")
        name = folded(path)
        if name in parents or name in names or any(p.as_posix() in names for p in Path(name).parents):
            sys.exit(13)
        if entry.startswith("!! "):
            continue
        file = target / path
        if path in configured["link"] and file.is_symlink():
            linked = os.readlink(file)
            # Creating a PR from another worktree links directly to the
            # original checkout, never through the intermediate symlink.
            source = top / path
            if linked == str(source) or (source.is_symlink() and linked == os.readlink(source) and
                    any(root != target and linked == str(root / path) for root, _ in checkouts())):
                continue
        if path == ".env" or any(path == p or path.startswith(p + "/") for p in configured["copy"]):
            regular(file)
            continue
        sys.exit(9)

def change_tip(admin, ref):
    # A two-tree checkout never invokes merge drivers. It also refuses
    # untracked files (including ignored files) without a force/reset flag.
    checkout = ("read-tree", "-m", "-u", "--no-recurse-submodules", "--no-sparse-checkout")
    # checkout-index may leave stat data empty. Refresh only after verifying
    # both the index and the working files, never on the source checkout.
    git("update-index", "--ignore-submodules", "--refresh", cwd=target, error=9)
    git(*checkout, "-n", sha, advance, cwd=target, error=13)
    changed = False
    try:
        with subprocess.Popen(command("update-ref", "--stdin"), cwd=target, env=dict(env, LC_ALL="C"),
                              stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as transaction:
            def send(line):
                transaction.stdin.write((line + "\n").encode())
                transaction.stdin.flush()
            def expect(step):
                send(step)
                if transaction.stdout.readline() != (step + ": ok\n").encode():
                    sys.exit(14)
            # Hold the ref at the verified old tip throughout checkout. Closing
            # stdin without 'commit' releases all locks if read-tree fails.
            expect("start")
            send("option no-deref")
            send("update " + ref + " " + advance + " " + sha)
            expect("prepare")
            if verify() != admin or verify_tip(admin, ref) != sha:
                sys.exit(5)
            git(*checkout, sha, advance, cwd=target, error=14)
            changed = True
            expect("commit")
    except (OSError, SystemExit, subprocess.SubprocessError):
        # If Git refused the commit after checkout, reverse just that
        # transition. Recheck the ref and index and keep read-tree's normal
        # dirty-file protection. A lost response can also mean it succeeded.
        if changed and verify() == admin:
            head = verify_tip(admin, ref)
            if head == advance:
                return
            if head == sha:
                git("diff-index", "--cached", "--quiet", "--no-ext-diff", "--no-textconv",
                    "--ignore-submodules=none", advance, "--", cwd=target, error=14)
                git(*checkout, advance, sha, cwd=target, error=14)
        sys.exit(14)

def fast_forward(admin, ref):
    if git("rev-parse", "--verify", "--end-of-options", advance + "^{commit}", cwd=target, error=3) != advance:
        sys.exit(3)
    git("merge-base", "--is-ancestor", sha, advance, cwd=target, error=10)
    head = verify_tip(admin, ref)
    if head not in (sha, advance):
        sys.exit(12)
    idle(admin)
    mask_drivers()
    clean(head)
    marker = admin / "herdr-review-branch"
    lock = admin / "herdr-review-branch.lock"
    out = lock.open("xb")
    try:
        with out:
            out.write((ref + " " + advance + "\n").encode())
        # The directory and branch keep the identity of their first PR
        # revision. Save it independently of the moving review marker.
        if not os.path.lexists(initial):
            with initial.open("xb") as seed:
                seed.write((sha + "\n").encode())
        if head != advance:
            change_tip(admin, ref)
        if verify() != admin or verify_tip(admin, ref) != advance:
            sys.exit(14)
        os.replace(lock, marker)
    except BaseException:
        lock.unlink()
        raise

try:
    top, common, _ = roots(origin)
    commit = sha + "^{commit}"
    if git("rev-parse", "--verify", "--end-of-options", commit, error=3) != sha:
        sys.exit(3)
    root = Path(directory).expanduser()
    if not root.is_absolute():
        sys.exit(4)
    name = common.parent.name if common.name in (".git", ".bare") else common.name
    parent = root.resolve() / (name or "repository")
    target = Path(expected_path) if expected_path else folder_for(sha)
    if expected_path and (target.parent != parent or target.as_posix() != expected_path or \
       not re.fullmatch(re.escape(label) + r"-[0-9a-f]{12}-[0-9a-f]{16}", target.name)):
        sys.exit(5)
    base_ref = "refs/heads/herdr/" + target.name
    if parent.is_symlink() or target.is_symlink() or target.resolve() != target:
        sys.exit(4)
    existing = None
    occupied = set()
    for path, fields in checkouts():
        if path in target.parents:
            sys.exit(4)
        if path == target:
            existing = fields
        else:
            occupied.update(field[7:] for field in fields if field.startswith("branch "))
    if existing is None:
        if expected_path:
            sys.exit(5)
        if top in target.parents or common in target.parents or top == target:
            sys.exit(4)
        parent.mkdir(parents=True, exist_ok=True)
        if parent.resolve() != parent:
            sys.exit(4)
        # Reserve a new directory exclusively. Never adopt an empty directory
        # or overwrite a partial checkout left by another process.
        target.mkdir(mode=0o700)
        git("worktree", "add", "--quiet", "--detach", "--no-guess-remote", "--no-checkout", str(target), commit)
        admin = verify()
        if (admin / "HEAD").read_text().rstrip("\r\n") != sha:
            sys.exit(5)
        populate()
        (verify() / "herdr-review-ready").touch(exist_ok=False)
    admin = verify()
    initial = admin / "herdr-review-origin"
    original = sha
    if os.path.lexists(initial):
        if regular(initial).st_size != len(sha) + 1:
            sys.exit(5)
        original = initial.read_text().rstrip("\n")
        if not re.fullmatch("[0-9a-f]+", original) or len(original) != len(sha):
            sys.exit(5)
        git("merge-base", "--is-ancestor", original, sha, cwd=target, error=5)
    if target != folder_for(original):
        sys.exit(5)
    ref = attach(admin)
    if advance:
        fast_forward(admin, ref)
        sha = advance
    branch = ref[len("refs/heads/"):]
    # Opening an existing checkout never reapplies the creation rules.
    # A manual Copy once still works, including after disabling all rules.
    status, warning = "error", True
    if "setup_worktree" in globals():
        status, warning = setup_worktree(top, target, rules, git, lambda: verify_tip(verify(), ref),
                                         new=existing is None, review=True, manual=action == "copy",
                                         revisions=(sha, "HEAD"))
    print(json.dumps({"path": target.as_posix(), "branch": branch, "env": status, "warning": warning}))
except FileExistsError:
    sys.exit(5)
except (OSError, RuntimeError, UnicodeError, subprocess.SubprocessError):
    sys.exit(6)
`;

async function create({ cwd, on }, label, identity, sha, action, expectedPath, advance, expectedBranch) {
  let directory;
  try {
    const raw = await readTextFile(appHome() + "/settings.json");
    directory = (raw == null ? {} : JSON.parse(raw))?.worktrees?.directory ?? "~/.herdr/worktrees";
  } catch { throw new Error("Could not read worktrees.directory in Herdr settings."); }
  if (typeof directory !== "string" || /[\x00-\x1f]/.test(directory)) throw new Error(errors[4]);
  directory = directory.replace(/\\/g, "/");
  if (!/^(?:~(?:\/|$)|\/|[A-Za-z]:\/)/.test(directory)) throw new Error(errors[4]);
  // Read the installed helper locally even when the checkout lives on SSH.
  // Missing support should leave the PR terminal usable.
  const helper = await readTextFile(appHome() + "/mods/worktree-code/setup.py").catch(() => null);
  const rules = JSON.stringify(shared("worktree-code.rules") ?? null);
  let result;
  try {
    result = await exec("python3", ["-I", "-B", "-S", "-c", (helper ?? "") + "\n" + prepare,
      directory, label, identity, sha, action, expectedPath, rules.length <= 8192 ? rules : "{}", advance, expectedBranch],
      { cwd, on, timeout: 300000 });
  } catch { throw new Error("Cannot start review worktree preparation. Check Python 3 and the project machine connection."); }
  if (result?.code === 127) throw new Error("Install Python 3 on the project machine to prepare a review worktree.");
  if (result?.code !== 0) throw new Error(errors[result?.code] ?? errors[6]);
  let path, env, branch, warning;
  try { ({ path, env, branch, warning } = JSON.parse(result.stdout)); } catch { throw new Error(errors[6]); }
  if (typeof path !== "string" || !/^(?:\/|[A-Za-z]:\/)/.test(path) || /[\x00-\x1f]/.test(path)) throw new Error(errors[6]);
  const name = path.split("/").pop(), base = "herdr/" + name;
  if (!name.startsWith(label + "-") || !/^[a-f0-9]{12}-[a-f0-9]{16}$/.test(name.slice(label.length + 1)) ||
      (expectedPath ? path !== expectedPath : !name.startsWith(label + "-" + sha.slice(0, 12) + "-")) ||
      (expectedBranch && branch !== expectedBranch) ||
      typeof branch !== "string" || !branch.startsWith(base) || !/^(?:-(?:[2-9]|[1-9][0-9]+))?$/.test(branch.slice(base.length)))
    throw new Error(errors[6]);
  if (action === "skip") return path;
  if (!["ready", "available", "missing", "blocked", "error"].includes(env)) env = "error";
  const resultInfo = { path, env, branch };
  if (warning && !expectedPath && action !== "copy") resultInfo.warning = helper
    ? "Some worktree files could not be prepared. Check permissions and Worktree settings."
    : "Install the Worktree settings mod to prepare files automatically.";
  return resultInfo;
}

async function schedule(ctx, repo, pr, options, advance = "", branch = "") {
  if (!ctx?.cwd || ![repo?.remote, repo?.owner, repo?.repo, repo?.profile?.kind, repo?.profile?.site]
    .every(value => typeof value === "string" && value.trim()))
    throw new Error("Open a project with this repository configured as a Git remote.");
  const sha = pr?.head?.sha;
  if (!Number.isSafeInteger(pr?.number) || pr.number < 1 || typeof sha !== "string" ||
      !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(sha)) throw new Error("Invalid review revision. Refresh the review.");
  const label = (repo.profile.kind === "gitlab" ? "mr-" : "pr-") + pr.number;
  // No server URL, account data or clone URL in the process arguments.
  let identity = 2166136261;
  for (const char of JSON.stringify([repo.profile.kind, repo.profile.site, repo.owner, repo.repo]))
    identity = Math.imul(identity ^ char.codePointAt(0), 16777619);
  const expectedPath = options?.existingPath ?? "";
  const key = JSON.stringify([ctx.on, ctx.cwd, identity, label, expectedPath || sha]);
  const action = advance ? "advance" : options === undefined ? "skip" : options?.copyEnv === true ? "copy" : "check";
  const operation = JSON.stringify([action, sha, advance, branch]);
  const running = pending.get(key);
  if (running?.operation === operation) return running.job;
  const start = () => create(ctx, label, String(identity >>> 0), sha, action, expectedPath, advance, branch);
  const job = running ? running.job.then(start) : start();
  pending.set(key, { job, operation });
  try { return await job; }
  finally { if (pending.get(key)?.job === job) pending.delete(key); }
}

export function prepareWorktree(ctx, repo, pr, options) {
  return schedule(ctx, repo, pr, options);
}

export async function fastForwardWorktree(ctx, repo, previous, pr, { existingPath, branch } = {}) {
  const next = pr?.head?.sha;
  if (typeof existingPath !== "string" || !/^(?:\/|[A-Za-z]:\/)/.test(existingPath) || /[\x00-\x1f]/.test(existingPath) ||
      typeof branch !== "string" || !/^herdr\/(?:pr|mr)-\d+-[0-9a-f]{12}-[0-9a-f]{16}(?:-\d+)?$/.test(branch))
    throw new Error(errors[5]);
  if (previous?.number !== pr?.number || typeof next !== "string" ||
      !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(next) || next.length !== previous?.head?.sha?.length)
    throw new Error("Invalid review revision. Refresh the review.");
  return schedule(ctx, repo, previous, { existingPath }, next, branch);
}
