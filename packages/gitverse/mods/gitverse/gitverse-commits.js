import { oid } from "./gitverse-diff.js";

const pageSize = 50, maxCommits = 5000;
const incomplete = "GitVerse returned incomplete or inconsistent commit history. Try Refresh.";
const tooMany = "This request exceeds the 5,000 commit limit.";

// GitVerse lists the oldest commits first. Start at the reviewed head and
// release each parent only after all of its children, even with clock skew.
function newestFirst(commits, head) {
  for (const { row } of commits.values()) {
    for (const id of row.parents) {
      const parent = commits.get(id);
      if (parent) parent.children++;
    }
  }
  const tip = commits.get(head);
  if (!tip || tip.children) throw new Error(incomplete);
  const ready = [tip], rows = [];
  while (ready.length) {
    const { row } = ready.pop(), waiting = ready.length;
    rows.push(row);
    for (const id of row.parents) {
      const parent = commits.get(id);
      if (parent && --parent.children === 0) ready.push(parent);
    }
    if (ready.length > 1 && ready.length > waiting) ready.sort((a, b) => a.time - b.time || a.index - b.index);
  }
  // A cycle or an unrelated commit cannot belong to this head's history.
  if (rows.length !== commits.size) throw new Error(incomplete);
  return rows;
}

export async function gitverseCommits(request, pr) {
  const number = pr?.number, head = pr?.head?.sha, expected = pr?.commits;
  if (!Number.isSafeInteger(number) || number < 1) throw new Error("Invalid pull request number.");
  const valid = id => oid(id) && id.length === head.length;
  if (!oid(head) || !valid(pr.base?.sha) || (pr.diff_refs?.head_sha != null && pr.diff_refs.head_sha !== head))
    throw new Error("Invalid review revision. Refresh the review.");
  if (expected != null && (!Number.isSafeInteger(expected) || expected < 0)) throw new Error(incomplete);
  if (expected > maxCommits) throw new Error(tooMany);

  const path = "/pulls/" + number + "/commits?per_page=" + pageSize + "&page=";
  const commits = new Map();
  for (let page = 1; ; page++) {
    let items;
    try { items = await request("GET", path + page); }
    catch { throw new Error("Could not read commits from GitVerse. Try Refresh."); }
    if (!Array.isArray(items) || items.length > pageSize) throw new Error(incomplete);
    if (commits.size + items.length > maxCommits) throw new Error(tooMany);
    if (expected != null && commits.size + items.length > expected) throw new Error(incomplete);
    for (const item of items) {
      const { sha, parents, commit } = item ?? {};
      const author = commit?.author?.name, date = commit?.author?.date, message = commit?.message;
      const committed = commit?.committer?.date ?? date;
      const time = typeof committed === "string" && Date.parse(committed);
      if (!valid(sha) || commits.has(sha) || !Array.isArray(parents) || !parents.every(p => valid(p?.sha)) ||
          typeof author !== "string" || typeof message !== "string" ||
          typeof date !== "string" || !Number.isFinite(Date.parse(date)) || !Number.isFinite(time))
        throw new Error(incomplete);
      const row = { sha, parents: parents.map(p => p.sha), author, date, message: message.trimEnd() };
      commits.set(sha, { row, time, index: commits.size, children: 0 });
    }
    if (items.length < pageSize) break;
  }
  if (expected != null && commits.size !== expected) throw new Error(incomplete);
  if (!commits.size && (expected === 0 || pr.changed_files === 0)) return [];
  return newestFirst(commits, head);
}
