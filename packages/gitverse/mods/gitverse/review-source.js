import { exec } from "herdr";

const limit = 2_000_000;
const tooLarge = "This file exceeds the 2 million character limit. Use Split.";
const unavailable = "The reviewed file or commit is missing locally. Try Refresh or switch to Split.";
const incomplete = "Git returned an incomplete file. Use Split.";
const missingFolder = "This folder is unavailable at the reviewed commit. Try Refresh or switch to Split.";
const invalidFolder = "Git returned an incomplete or invalid folder listing. Use Split.";
const oid = value => typeof value === "string" && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value);

function validPath(path) {
  return typeof path === "string" && !/[\x00-\x1f\x7f\\\ufffd\ud800-\udfff]|^[A-Za-z]:/u.test(path) &&
    path.split("/").every(part => part && part !== "." && part !== "..");
}

// Herdr returns decoded strings. Compare the UTF-8 size against the stored
// blob size to catch even a truncation that ends at a valid line boundary.
function byteLength(text) {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.codePointAt(i);
    bytes += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4;
    if (c >= 0x10000) i++;
  }
  return bytes;
}

function reviewHead(pr) {
  const head = pr?.head?.sha;
  if (!oid(head) || (pr.diff_refs?.head_sha != null && pr.diff_refs.head_sha !== head))
    throw new Error("The review revision is invalid or out of date. Refresh the review or use Split.");
  return head;
}

function reader(context, missing, invalid) {
  if (!context?.cwd) throw new Error(missing);
  const { cwd, on } = context;
  return async (...args) => {
    let result;
    try {
      result = await exec("git", ["--no-lazy-fetch", "--no-replace-objects", "--no-optional-locks",
        "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", ...args], { cwd, on, timeout: 30000 });
    } catch { throw new Error(missing); }
    if (result?.code !== 0) throw new Error(missing);
    if (typeof result.stdout !== "string" || result.truncated) throw new Error(invalid);
    return result.stdout;
  };
}

export async function reviewFolder(context, pr, path = "") {
  if (path !== "" && !validPath(path)) throw new Error("Invalid review folder path. Use Split.");
  const git = reader(context, missingFolder, invalidFolder);
  const head = reviewHead(pr), tree = head + "^{commit}" + (path ? ":" + path : "");
  // ls-tree accepts a commit as well as a tree. Reject gitlinks even if the
  // linked commit happens to be present in this repository's object store.
  if (path && (await git("cat-file", "-t", tree)).trim() !== "tree") throw new Error(missingFolder);
  const output = await git("ls-tree", "-z", "--full-tree", tree);
  if (!output) return [];
  if (!output.endsWith("\0") || byteLength(output) >= 8 * 1024 * 1024) throw new Error(invalidFolder);
  const items = [], seen = new Set();
  for (const record of output.slice(0, -1).split("\0")) {
    const match = /^(040000 tree|100644 blob|100755 blob|120000 blob|160000 commit) ([0-9a-f]+)\t([\s\S]+)$/.exec(record);
    if (!match || match[2].length !== head.length) throw new Error(invalidFolder);
    const [, type, , name] = match;
    if (!validPath(name) || name.includes("/") || seen.has(name)) throw new Error(invalidFolder);
    seen.add(name);
    if (type !== "160000 commit") items.push({ name, dir: type === "040000 tree" });
  }
  return items;
}

export async function reviewSource(context, pr, file) {
  const git = reader(context, unavailable, incomplete);
  const head = reviewHead(pr), refs = pr.diff_refs;
  const removed = /^(?:deleted|removed|D)$/i.test(file?.status);
  const path = removed ? file?.previous_filename ?? file?.filename : file?.filename;
  if (!validPath(path) || !validPath(file?.filename)) throw new Error("Invalid review file path. Use Split.");

  let revision = head;
  if (removed) {
    // GitLab pins the common ancestor. Other services expose the target tip,
    // which can include unrelated edits made after the branches diverged.
    const base = refs?.base_sha ?? pr.base?.sha;
    if (!oid(base) || base.length !== head.length) throw new Error("Invalid review base. Use Split.");
    revision = refs?.base_sha ?? (await git("merge-base", "--all", base, head)).trim();
    if (!oid(revision) || revision.length !== head.length) throw new Error("No unique merge base. Use Split.");
  }
  // A full commit ID followed by ':' addresses one literal repository path.
  // Raw blob access never follows symlinks or applies checkout filters.
  const object = revision + "^{commit}:" + path;
  const size = (await git("cat-file", "-s", object)).trim();
  if (!/^\d+$/.test(size)) throw new Error(incomplete);
  if (Number(size) > 3 * limit) throw new Error(tooLarge);
  const text = await git("cat-file", "blob", object);
  if (text.length > limit) throw new Error(tooLarge);
  if (/[\x00-\x08\x0e-\x1f\x7f\ufffd\ud800-\udfff]/u.test(text))
    throw new Error("Full file view requires UTF-8 text. Use Split.");
  if (byteLength(text) !== Number(size)) throw new Error(incomplete);
  return text;
}
