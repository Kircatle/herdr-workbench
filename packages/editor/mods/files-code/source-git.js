import { exec } from "herdr";
import { helperCall, withInput } from "./input.js";

// Status and patch reads must not take the index lock or wake the folder watch.
const read = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "diff.autoRefreshIndex=false"];
const reviewBranch = repo => repo.reviewBranch ?? repo.diff?.reviewBranch;
const privateName = path => /^\.(?:env|herdr-env-[\s\S]*|herdr-(?:[0-9a-f]{16}){1,2})$/i.test(path);
const privateFile = file => privateName(file.path) || privateName(file.original);
// Exclude the environment copy and in-flight private saves in Git itself.
// These fixed pathspecs are the only calls where pathspec magic is enabled.
const excludes = [".env", ".herdr-env-*", ...[16, 32].map(n => ".herdr-" + "[0-9a-f]".repeat(n))]
  .map(name => ":(top,glob,icase,exclude)" + name);

async function verifyWorktree(repo) {
  const branch = reviewBranch(repo);
  if (branch) {
    const location = await git(repo, ["rev-parse", "--show-toplevel", "--symbolic-full-name", "HEAD"]);
    if (location.trimEnd() !== repo.root + "\nrefs/heads/" + branch)
      throw new Error("The review worktree or its branch changed. Reopen the review.");
  }
  if (repo.canWrite && !repo.canWrite()) throw new Error("Source Control changed. Review the changes again.");
}

async function git(repo, args, { write = false, allow = [], excludePrivate = false } = {}) {
  const { root, on } = repo;
  if (write) await verifyWorktree(repo);
  const options = excludePrivate ? [] : ["--literal-pathspecs"];
  const result = await exec("git", [...options, ...(write ? [] : read), ...args, ...(excludePrivate ? excludes : [])], { cwd: root, on });
  if (result.code && !allow.includes(result.code))
    throw new Error((result.stderr || result.stdout).trim() || "Git failed");
  return result.stdout;
}

export async function repositories(cwd, on) {
  const root = (await git({ root: cwd, on }, ["rev-parse", "--show-toplevel"])).replace(/\r?\n$/, "");
  const paths = await git({ root, on }, ["config", "-z", "--file=.gitmodules", "--get-regexp", "^submodule\\..*\\.path$"], { allow: [1] });
  // An uninitialized submodule's empty directory still resolves to the parent.
  const nested = paths.split("\0").filter(Boolean).map(pair => pair.slice(pair.indexOf("\n") + 1))
    .filter(path => !/^(?:[a-z]:|[\\/])/i.test(path) && !path.split(/[\\/]/).some(p => !p || p === "." || p === ".."));
  const candidates = [...new Set(nested)].slice(0, 12).map(path => root + "/" + path);
  const active = await Promise.all(candidates.map(async path => {
    const top = await git({ root: path, on }, ["rev-parse", "--show-toplevel"]).catch(() => "");
    return top.trimEnd() === path;
  }));
  return [root, ...candidates.filter((_, i) => active[i])];
}

// Porcelain v2 uses NULs between paths. A rename supplies the original path
// separately. A partially staged file has two independent comparisons.
export function parseStatus(output) {
  const entries = output.split("\0"), repo = { staged: [], working: [], conflicts: [] };
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (entry.startsWith("# branch.head ")) repo.branch = entry.slice(14);
    if (entry.startsWith("# branch.oid ")) repo.head = entry.slice(13);
    if (entry.startsWith("# branch.upstream ")) repo.upstream = entry.slice(18);
    if (entry.startsWith("# branch.ab ")) repo.aheadBehind = entry.slice(12);
    const type = entry[0];
    if (type === "?") { repo.working.push({ path: entry.slice(2), status: "U" }); continue; }
    if (!["1", "2", "u"].includes(type)) continue;
    const fields = entry.split(" "), xy = fields[1], submodule = fields[2].startsWith("S");
    const path = fields.slice(type === "1" ? 8 : type === "2" ? 9 : 10).join(" ");
    const original = type === "2" ? entries[++i] : null;
    if (type === "u") { repo.conflicts.push({ path, status: "!", submodule }); continue; }
    for (const [at, group] of [[0, repo.staged], [1, repo.working]]) {
      const status = xy[at];
      if (status === ".") continue;
      const file = { path, status, submodule };
      if ("RC".includes(status)) file.original = original;
      group.push(file);
    }
  }
  if (repo.head === "(initial)") repo.head = null;
  if (repo.branch === "(detached)") repo.branch = repo.head.slice(0, 8);
  return repo;
}

async function readStatus(repo) {
  const snapshot = parseStatus(await git(repo, ["status", "--porcelain=v2", "--branch", "-z", "--renames", "--untracked-files=all"]));
  if (reviewBranch(repo)) {
    if (snapshot.branch !== reviewBranch(repo)) throw new Error("The review branch changed. Reopen the review.");
    snapshot.working = snapshot.working.filter(file => !privateFile(file));
    // Keep already staged files visible so the user can unstage them.
    snapshot.privateStaged = snapshot.staged.some(privateFile);
  }
  return snapshot;
}

const numstat = ["--numstat", "-z", "--no-ext-diff", "--no-textconv", "--submodule=short"];

// With -z, only the first two tabs delimit fields. Renames carry both
// paths in separate NUL records after an empty filename.
function lineCounts(records, start = 0) {
  const counts = new Map();
  for (let i = start; i < records.length; i++) {
    const match = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(records[i]);
    if (!match) continue;
    const path = match[3] || records[i += 2];
    const binary = match[1] === "-";
    counts.set(path, binary ? { binary, add: null, del: null } : { add: +match[1], del: +match[2] });
  }
  return counts;
}

async function trackedCounts(repo, files, options) {
  if (!files.length) return;
  const output = await git(repo, ["diff", ...options, ...numstat, "--"], { excludePrivate: !!reviewBranch(repo) });
  const counts = lineCounts(output.split("\0"));
  for (const file of files) Object.assign(file, counts.get(file.path));
}

// Untracked files are absent from git diff. Compare only the displayed
// page to /dev/null, with bounded concurrency even for a large checkout.
async function newFileCounts(repo, files) {
  const pending = files.values();
  async function worker() {
    for (const file of pending) {
      if (file.path.endsWith("/")) continue;
      const path = "./" + file.path;
      const output = await git(repo, ["diff", "--no-index", ...numstat, "--", "/dev/null", path],
        { allow: [1] }).catch(() => "");
      Object.assign(file, lineCounts(output.split("\0")).get(path));
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, files.length) }, worker));
}

export async function status(repo, limit = Infinity) {
  const snapshot = await readStatus(repo);
  const { staged, working, conflicts } = snapshot;
  // A failed count should never hide the status list or prevent staging.
  await Promise.all([
    trackedCounts(repo, staged, ["--cached", "--find-renames"]).catch(() => {}),
    trackedCounts(repo, working.filter(f => f.status !== "U").concat(conflicts),
      conflicts.length ? ["--ours", "--no-renames"] : ["--no-renames"]).catch(() => {}),
    newFileCounts(repo, working.slice(0, limit).filter(f => f.status === "U")),
  ]);
  return snapshot;
}

export async function history(repo, file) {
  if (!repo.head) return [];
  const log = await git(repo, ["log", "-40", "--first-parent", "-z", "--no-show-signature",
    "--format=%H%x00%an%x00%ar%x00%D%x00%s", repo.head, "--", ...(file ? [file] : [])]);
  const parts = log.split("\0"), entries = [];
  for (let i = 0; i + 4 < parts.length; i += 5) {
    const [id, author, age, refs, title] = parts.slice(i, i + 5);
    entries.push({ id, author, age, refs, title });
  }
  return entries;
}

const showCommit = id => ["show", "--first-parent", "--format=", "--no-show-signature", "--no-renames", id];

export async function commitFiles(repo, id) {
  // --raw gives the status and path pairs, then --numstat follows for the same revision.
  const parts = (await git(repo, [...showCommit(id), "--raw", ...numstat, "--"])).split("\0");
  const files = [];
  let i = 0;
  for (; parts[i]?.startsWith(":"); i += 2) files.push({ path: parts[i + 1], status: parts[i].slice(-1) });
  const counts = lineCounts(parts, i);
  for (const file of files) Object.assign(file, counts.get(file.path));
  return files;
}

const paths = file => file.original && file.status === "R" ? [file.original, file.path] : [file.path];

export async function patch(repo, kind, file, commit) {
  if (reviewBranch(repo) && privateFile(file)) throw new Error("Private environment files are excluded from review changes.");
  const options = ["--no-ext-diff", "--no-textconv", "--no-color", "--full-index", "--submodule=short", "--unified=50000",
    "--src-prefix=a/", "--dst-prefix=b/"];
  const config = ["-c", "diff.suppressBlankEmpty=false", "-c", "diff.relative=false"];
  if (kind === "working" && file.status === "U" &&
      await git(repo, ["ls-files", "--others", "--exclude-standard", "-z", "--", file.path]) === file.path + "\0") {
    // --no-index returns 1 for differences. It also detects binary files and symlinks.
    return git(repo, [...config, "diff", "--no-index", ...options, "--", "/dev/null", "./" + file.path], { allow: [1] });
  }
  const args = kind === "history" ? showCommit(commit) : ["diff", file.original ? "--find-renames" : "--no-renames"];
  if (kind === "staged") args.push("--cached");
  if (kind === "conflicts") args.push("--ours");
  return git(repo, [...config, ...args, ...options, "--", ...paths(file)]);
}

export async function changeIndex(repo, kind, file) {
  const stage = kind !== "staged" && !!reviewBranch(repo);
  if (stage && file && privateFile(file)) throw new Error("Private environment files cannot be staged in this review.");
  const args = kind !== "staged" ? ["add", "-A"]
    : repo.head ? ["restore", "--staged"] : ["rm", "--cached", "-r"];
  return git(repo, [...args, "--", ...(file ? paths(file) : ["."])], { write: true, excludePrivate: stage && !file });
}

// Keep the entire preimage as context. For a reverse apply, the preimage
// is the right side. Preserve tabs, CRLF and Git's no-final-newline marker.
export function oneChange(text, selected, reverse) {
  const lines = text.split("\n"), header = lines.findIndex(line => line.startsWith("@@ "));
  if (header < 2 || !lines[header - 2].startsWith("--- ") || !lines[header - 1].startsWith("+++ "))
    throw new Error("Expected a text comparison");
  const result = lines.slice(header - 2, header + 1);
  let index = -1, changing = false, kept = false;
  for (const line of lines.slice(header + 1)) {
    if (line.startsWith("\\")) { if (kept) result.push(line); continue; }
    if (line.startsWith("@@ ") || line.startsWith("diff --git ")) throw new Error("Expected a single file");
    if (!line) continue;
    const changed = /^[+-]/.test(line);
    if (changed && !changing) index++;
    changing = changed;
    const other = changed && index !== selected;
    kept = !other || line[0] === (reverse ? "+" : "-");
    if (kept) result.push(other ? " " + line.slice(1) : line);
  }
  if (selected < 0 || selected > index) throw new Error("Change no longer available");
  return result.join("\n") + "\n";
}

export async function applyChange(doc, expected, index, revert) {
  const { kind, entry } = doc.diff;
  if (!["staged", "working"].includes(kind) || entry.status !== "M" || entry.submodule ||
      (revert && kind !== "working") || await patch(doc, kind, entry) !== expected)
    throw new Error("Comparison changed. Review the file again.");
  const reverse = revert || kind === "staged";
  const args = ["apply", "--recount", "--whitespace=nowarn"];
  if (reverse) args.push("--reverse");
  if (!revert) args.push("--cached");
  // Use the editor's private stdin transport for remote projects as well.
  await withInput(oneChange(expected, index, reverse), async stage => {
    await verifyWorktree(doc);
    return helperCall([
      "analyze", stage, doc.on ?? "", doc.root, "30", "-IBc",
      "import subprocess,sys; sys.exit(subprocess.call(['git', *sys.argv[1:]]))", ...args
    ]);
  });
}

export async function discard(repo, file, expected) {
  if (file.status === "U" || file.status === "!" || file.submodule || !expected ||
      await patch(repo, "working", file) !== expected) throw new Error("File changed. Review it again before discarding.");
  await git(repo, ["restore", "--worktree", "--", file.path], { write: true });
}

export async function commitChanges(repo, message, all) {
  const latest = await readStatus(repo);
  if (latest.privateStaged) throw new Error("Unstage private environment files before committing.");
  const list = files => JSON.stringify(files.map(({ path, status, original, submodule }) => [path, status, original, submodule]));
  if (!message.trim() || latest.head !== repo.head || latest.branch !== repo.branch || latest.conflicts.length ||
      !(all ? latest.working : latest.staged).length ||
      list(latest.staged) !== list(repo.staged) || (all && list(latest.working) !== list(repo.working)))
    throw new Error("The change list is out of date. Review it again before committing.");
  if (all) {
    await changeIndex(repo, "working");
    if (reviewBranch(repo)) {
      const staged = await readStatus(repo);
      if (staged.privateStaged || staged.head !== latest.head || staged.conflicts.length)
        throw new Error("The index changed. Review the staged files before committing.");
    }
  }
  await git(repo, ["commit", "-m", message.trim()], { write: true });
}
