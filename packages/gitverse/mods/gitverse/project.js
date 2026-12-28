import { oid } from "./gitverse-diff.js";
import { parseRemote, resolveRemote } from "./hosts.js";
import { exec, focused, panes, shared, spaces } from "herdr";

// An editor tab can be on a different machine from the space's shell.
export function projectContext() {
  const focus = focused();
  // A shell in the PR worktree still belongs to the original review.
  const review = globalThis[Symbol.for("herdr.git-reviews")]?.mode?.(focus?.space);
  if (review) return { cwd: review.context.cwd, on: review.context.on };
  const pane = focus?.pane && panes().find(p => p.pane === focus.pane);
  const doc = pane?.mod === "files-code" && shared("files-code.documents")?.[focus.pane];
  if (doc?.root) return { cwd: doc.diff?.cwd || doc.root, on: doc.on ?? null };

  const space = spaces().find(s => s.active);
  const block = focus?.pane === null && focus.terminal;
  const cwd = pane?.cwd || focus?.cwd || (!block && space?.folder);
  if (!cwd) return null;
  const on = block ? (block.includes("/") ? block.split("/")[0] : null) : space?.machine ?? null;
  if (!on) {
    const folders = shared("remote.folders") ?? {};
    const base = Object.keys(folders).filter(path => cwd === path || cwd.startsWith(path + "/"))
      .sort((a, b) => b.length - a.length)[0];
    if (base) {
      const { machine, root } = folders[base];
      return machine && root ? { cwd: root, on: machine } : null;
    }
  }
  return { cwd, on };
}

async function runGit({ cwd, on }, command, args, timeout = 10000) {
  try { return await exec(command, args, { cwd, on, timeout }); }
  catch { return null; } // Errors from the host can include Git diagnostics.
}

function checkAccount(valid) {
  try { if (typeof valid === "function" && valid() === true) return; }
  catch { /* The account is no longer available. */ }
  throw new Error("Git accounts changed. Reopen Git reviews.");
}

function checkOrigin(url, effective) {
  // Git applies includes and insteadOf mappings. A cached project must not
  // redirect a fetch to an unrelated host or a local transport.
  if (!url || effective?.code !== 0 || effective.truncated || effective.stdout?.replace(/\r?\n$/, "") !== url)
    throw new Error("Cannot verify the configured origin. Check Git URL rewrites.");
}

async function fetchOrigin(context, url, valid, ids) {
  // Never pass a clone URL (which may include credentials) to a command or
  // print Git diagnostics. Restrict transports even after Git's URL rewrites.
  if (!url || /^[\w.+-]+::/.test(url) || (/^[\w.+-]+:\/\//.test(url) && !/^(?:https?|ssh|git|file):\/\//i.test(url)))
    throw new Error("Unsupported Git origin. Use a standard Git URL or a local repository.");
  const helper = await runGit(context, "git", ["config", "--show-scope", "--null", "--name-only", "--get-regexp",
    "^remote\\.origin\\.vcs$|^credential(\\..+)?\\.helper$"]);
  if (helper?.code === 0) {
    const fields = helper.stdout?.split("\0");
    if (helper.truncated || !fields || fields.length < 3 || fields.length % 2 !== 1 || fields.at(-1) !== "")
      throw new Error("Could not verify Git configuration on the project machine.");
    for (let i = 0; i < fields.length - 1; i += 2) {
      if (fields[i + 1] === "remote.origin.vcs") throw new Error("Cannot fetch origin with a custom remote helper.");
      if (fields[i] === "local" || fields[i] === "worktree")
        throw new Error("Cannot fetch origin with a project credential helper.");
    }
  } else if (helper?.code !== 1) throw new Error("Could not verify Git configuration on the project machine.");
  if (valid) checkAccount(valid);

  // Ignore configured fetch mappings (including mirrors targeting local
  // heads). Refresh updates origin tracking refs. History supplies literal
  // object IDs without destinations and leaves every ref untouched.
  const result = await runGit(context, "env", [
    "GIT_TERMINAL_PROMPT=0", "GIT_ASKPASS=false", "GCM_INTERACTIVE=never", "SSH_ASKPASS=false",
    "GIT_SSH_COMMAND=ssh -o BatchMode=yes -o StrictHostKeyChecking=yes",
    valid ? "GIT_ALLOW_PROTOCOL=https:http:ssh" : "GIT_ALLOW_PROTOCOL=https:http:ssh:git:file", "GIT_NO_LAZY_FETCH=1",
    "git", "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false",
    ...(ids ? ["-c", "remote.origin.followRemoteHEAD=never"] : []),
    "fetch", "--quiet", "--atomic", "--no-tags", "--no-prune", "--no-prune-tags",
    "--no-recurse-submodules", "--no-write-fetch-head", "--no-auto-maintenance",
    "--upload-pack=git-upload-pack", "--refmap=", "origin", ...(ids ?? ["+refs/heads/*:refs/remotes/origin/*"]),
  ], 60000);
  if (result?.code !== 0)
    throw new Error("Git fetch origin failed. Check the origin URL, connection and Git credentials on the project machine.");
}

export async function fetchReviewObjects(context, repo, ids, valid) {
  if (!context?.cwd || repo?.remote !== "origin" || repo.profile?.kind !== "gitverse" || !repo.profile.site)
    throw new Error("Open the matching GitVerse origin to retrieve review commits.");
  const wanted = Array.isArray(ids) && ids.length <= 2 ? [...ids] : [];
  if (!wanted.length || !wanted.every(id => oid(id) && id.length === wanted[0].length))
    throw new Error("Invalid review revision. Refresh the review.");
  checkAccount(valid);
  const [local, effective, format] = await Promise.all([
    runGit(context, "git", ["config", "--local", "--null", "--get-all", "remote.origin.url"]),
    runGit(context, "git", ["remote", "get-url", "origin"]),
    runGit(context, "git", ["rev-parse", "--show-object-format"]),
  ]);
  const url = local?.code === 0 && !local.truncated && local.stdout?.split("\0")[0];
  checkOrigin(url, effective);
  const current = resolveRemote({ remote: "origin", ...parseRemote(url) }, [repo.profile]);
  if (current?.profile !== repo.profile || current.owner !== repo.owner || current.repo !== repo.repo)
    throw new Error("The project origin no longer matches this GitVerse review.");
  // Git can interpret a hash of the wrong length as a branch name.
  if (format?.code !== 0 || format.stdout?.trim() !== (wanted[0].length === 40 ? "sha1" : "sha256"))
    throw new Error("The review revision does not match the repository's object format.");
  await fetchOrigin(context, url, valid, wanted);
  checkAccount(valid);
}

async function sharedFetch(context, url, origin, batch) {
  checkAccount(batch.valid);
  const [common, effective] = await Promise.all([
    runGit(context, "git", ["rev-parse", "--path-format=absolute", "--git-common-dir"]),
    runGit(context, "git", ["remote", "get-url", "origin"]),
  ]);
  checkAccount(batch.valid);
  checkOrigin(url, effective);
  const dir = common?.code === 0 && common.stdout?.replace(/\r?\n$/, "");
  if (!dir || !/^(?:\/|[a-z]:[\\/])/i.test(dir) || /[\x00-\x1f\x7f]/.test(dir))
    throw new Error("Could not determine the Git directory on the project machine.");
  // Linked worktrees and subfolders share tracking refs. Separate clones
  // of the same provider project must each receive their own objects.
  const key = JSON.stringify([context.on ?? null, dir, origin.scheme, origin.host, origin.parts]);
  if (!batch.fetches.has(key)) batch.fetches.set(key, fetchOrigin(context, url, batch.valid));
  await batch.fetches.get(key);
}

export async function repositories(context, refresh = false, batch) {
  if (!context?.cwd) return [];
  const result = await runGit(context, "git", ["config", "--local", "--null", "--get-regexp", "^remote\\..+\\.url$"]);
  if (!result) throw new Error("Could not read Git remotes. Check the project machine and refresh.");
  // No matching keys or no repository is a valid empty snapshot. A failure
  // reading a repository must never erase a previously discovered origin.
  if (result.code === 1 || (result.code === 128 &&
      /--local can only be used inside a git repository|not a git repository/i.test(result.stderr))) return [];
  if (result.code !== 0) throw new Error("Could not read Git remotes. Check the repository and refresh.");
  const seen = new Set(), repos = [];
  for (const record of result.stdout.split("\0")) {
    const match = /^remote\.([^\s:\\?#]+)\.url\n([\s\S]*)$/.exec(record);
    if (!match || seen.has(match[1])) continue;
    const [, remote, url] = match;
    seen.add(remote); // Git fetches from the first URL for each remote.
    const repo = parseRemote(url);
    const parsed = { remote, ...repo };
    if (refresh && remote === "origin") {
      if (!batch) await fetchOrigin(context, url);
      else if (repo && batch.allowed(parsed)) await sharedFetch(context, url, parsed, batch);
    }
    if (repo || remote === "origin") repos.push(parsed);
  }
  return repos.sort((a, b) => Number(b.remote === "origin") - Number(a.remote === "origin"));
}
