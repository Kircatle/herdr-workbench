import { oid, readCommitDiff, reviewGit } from "./gitverse-diff.js";

const maxCommits = 5000;
const unavailable = "Commit history is unavailable on the project machine. Try Refresh.";
const incomplete = "Git returned incomplete commit history. Try Refresh.";

// A shallow boundary must never appear as a root commit. Walk the recorded
// parent links so missing history fails instead of producing a partial list.
const history = (context, ...args) => reviewGit(context, "--shallow-file", "/dev/null", ...args);

async function readVerified(context, from, to, load, fetchMissing) {
  if (!context?.cwd || !oid(to) || (from !== "" && (!oid(from) || from.length !== to.length)))
    throw new Error("Invalid review revision. Refresh the review.");
  // Check the resolved IDs too. A SHA-1-sized prefix can resolve to a longer
  // SHA-256 ID, and Git accepts trees and annotated tags in place of commits.
  const ids = from && from !== to ? [from, to] : [to];
  // Overlap the two read-only commands on the project machine. A fetch
  // changes the available objects, so repeat both reads after it succeeds.
  const read = () => Promise.all([
    history(context, "rev-list", "--no-walk=unsorted", "--parents", ...ids.map(id => id + "^{commit}"), "--"),
    load(),
  ]);
  let [output, result] = await read();
  if (output == null && fetchMissing) {
    // Only the explicit selection of a historical diff may fetch objects.
    // Identify missing endpoints first and revalidate both after the fetch.
    const types = await Promise.all(ids.map(id => reviewGit(context, "cat-file", "-t", id)));
    const missing = ids.filter((id, i) => types[i] == null);
    if (missing.length) {
      await fetchMissing(missing);
      [output, result] = await read();
    }
  }
  const lines = output?.trimEnd().split("\n");
  if (lines?.length !== ids.length || ids.some((id, i) => lines[i].split(" ")[0] !== id) ||
      (from === "" && lines[0] !== to)) throw new Error(unavailable);
  return result;
}

export async function prCommits(context, pr) {
  const base = pr?.base?.sha, head = pr?.head?.sha;
  if (!oid(base) || (pr.diff_refs?.head_sha != null && pr.diff_refs.head_sha !== head))
    throw new Error("Invalid review revision. Refresh the review.");
  // Date order keeps children ahead of their parents on all sides of merges.
  // NUL fields preserve multiline commit messages, tabs and punctuation.
  const output = await readVerified(context, base, head, () => history(context, "log",
    "--date-order", "--max-count=" + (maxCommits + 1),
    "--no-show-signature", "--no-notes", "--no-patch", "--no-color", "--encoding=UTF-8",
    "-z", "--format=%H%x00%P%x00%an%x00%aI%x00%B", base + ".." + head, "--"));
  if (output == null) throw new Error(unavailable);
  if (!output) return [];
  const fields = output.split("\0");
  if (fields.pop() !== "" || fields.length % 5) throw new Error(incomplete);
  if (fields.length > 5 * maxCommits) throw new Error("This request exceeds the 5,000 commit limit.");
  const commits = [];
  const valid = id => oid(id) && id.length === head.length;
  for (let i = 0; i < fields.length; i += 5) {
    const [sha, parentIds, author, date, message] = fields.slice(i, i + 5);
    const parents = parentIds ? parentIds.split(" ") : [];
    if ((!i && sha !== head) || !valid(sha) || !parents.every(valid) || !Number.isFinite(Date.parse(date)))
      throw new Error(incomplete);
    commits.push({ sha, parents, author, date, message: message.trimEnd() });
  }
  return commits;
}

// Compare the saved snapshots themselves, even after a squash or force push.
// Only a true root commit may use the empty tree as its parent.
export async function compareCommits(context, from, to, fetchMissing) {
  const files = await readVerified(context, from, to, () => readCommitDiff(context, from, to), fetchMissing);
  if (!files) throw new Error("Could not compare these commits on the project machine. Try Refresh.");
  return files;
}
