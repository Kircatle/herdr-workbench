import { exec } from "herdr";

export const oid = value => typeof value === "string" && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value);
const status = { A: "added", D: "removed", M: "modified", R: "renamed", T: "typechanged" };
const plus = "+".charCodeAt(0), minus = "-".charCodeAt(0);

export async function reviewGit({ cwd, on }, ...args) {
  const result = await exec("git", ["--no-lazy-fetch", "--no-replace-objects", "--no-optional-locks",
    "-c", "core.fsmonitor=false", ...args], { cwd, on, timeout: 30000 }).catch(() => null);
  if (result?.code !== 0 || result.truncated || typeof result.stdout !== "string") return null;
  // Herdr caps output at 8 MiB, possibly in the middle of a patch or log.
  const output = result.stdout, limit = 8 * 1024 * 1024;
  if (output.length * 3 >= limit) {
    let bytes = 0;
    for (const char of output) {
      const code = char.codePointAt(0);
      bytes += code < 128 ? 1 : code < 2048 ? 2 : code < 65536 ? 3 : 4;
      if (bytes >= limit) return null;
    }
  }
  return output;
}

// With --raw -z -p, the NUL-delimited names precede the patches in exactly
// the same order. Never try to split a "diff --git" header into two paths.
export function parseCommitDiff(output) {
  if (!output) return [];
  const start = output.indexOf("\0\0");
  if (start < 0 || !output.endsWith("\n")) return null;
  const fields = output.slice(0, start).split("\0");
  const patches = output.slice(start + 2).split(/^diff --git /m);
  if (patches[0] !== "") return null;
  const files = [];
  let cursor = 1;
  for (let i = 0; i < fields.length;) {
    const code = /^:[0-7]+ [0-7]+ [a-f0-9]+ [a-f0-9]+ ([ADMRT])\d*$/.exec(fields[i++])?.[1];
    if (!code) return null;
    const previous = code === "R" ? fields[i++] : null;
    const filename = fields[i++];
    if (!filename || filename.includes("\ufffd") || (code === "R" && !previous)) return null;
    const file = { filename, status: status[code], additions: 0, deletions: 0 };
    if (previous) file.previous_filename = previous;
    // Git represents a change of file type as a deletion and an addition.
    const count = code === "T" ? 2 : 1;
    for (let n = 0; n < count; n++) {
      const part = patches[cursor++];
      if (!part) return null;
      const hunk = part.indexOf("\n@@ -");
      if (hunk < 0) continue;
      const text = part.slice(hunk + 1);
      file.patch = (file.patch ?? "") + text;
      // The first line is a hunk header. Scan only the prefix of each
      // following line without splitting a large patch into strings.
      for (let end = text.indexOf("\n"); end !== -1; end = text.indexOf("\n", end + 1)) {
        const prefix = text.charCodeAt(end + 1);
        if (prefix === plus) file.additions++;
        else if (prefix === minus) file.deletions++;
      }
    }
    files.push(file);
  }
  return cursor === patches.length ? files : null;
}

export async function readCommitDiff(context, start, head) {
  const command = start ? ["diff"] : ["diff-tree", "--root", "-r", "--no-commit-id"];
  const output = await reviewGit(context, ...command, "--raw", "-z", "--patch", "--find-renames", "--no-color",
    "--no-ext-diff", "--no-textconv", "--no-relative", "--submodule=short", "--ignore-submodules=none",
    "--unified=3", ...(start ? [start, head] : [head]), "--");
  return output == null ? null : parseCommitDiff(output);
}

// Review the saved commits from their common ancestor, excluding changes
// unique to the target. Only GitVerse supplies a remote comparison helper.
export async function commitFiles(request, pr, context, checkRevision) {
  const base = pr.base?.sha, head = pr.head?.sha, refs = pr.diff_refs;
  if (!context?.cwd || !oid(head) || (refs?.head_sha != null && refs.head_sha !== head)) return null;
  const git = (...args) => reviewGit(context, ...args);
  async function readDiff(start) {
    const files = await readCommitDiff(context, start, head);
    // GitLab may report a capped count such as "1000+". Other providers
    // omit counts entirely. Only an exact count can rule out a local patch.
    const count = pr.changed_files;
    const exact = typeof count === "string" && /^\d+$/.test(count) ? Number(count) : count;
    return typeof exact === "number" && files?.length !== exact ? null : files;
  }

  // GitLab already names the exact merge base for this diff version.
  if (refs?.base_sha != null) return oid(refs.base_sha) ? readDiff(refs.base_sha) : null;
  if (!oid(base)) return null;
  const ancestor = (await git("merge-base", "--all", base, head))?.trim();
  if (oid(ancestor)) return readDiff(ancestor);
  if (!request || await git("cat-file", "-e", head + "^{commit}") == null) return null;

  // If the target tip is missing locally, GitVerse can supply the merge
  // base. Check the live revision in parallel with this remote lookup.
  async function compare() {
    const comparison = await request("GET", "/compare/" + base + "..." + head).catch(() => null);
    const start = comparison?.merge_base_commit?.sha;
    if (comparison?.base_commit?.sha !== base || !oid(start)) return null;
    return readDiff(start);
  }
  const [files] = await Promise.all([compare(), checkRevision?.()]);
  return files;
}
