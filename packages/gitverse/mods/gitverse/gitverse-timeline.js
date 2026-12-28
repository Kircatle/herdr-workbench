import { oid } from "./gitverse-diff.js";

// GitVerse returns regular pushes as an oldest-first list of new commits.
// A force push has a separate [previous tip, replacement tip] record. It
// can accompany a regular record for the same new tip in the same second.
function push(item) {
  try {
    const { is_force_push: force, commit_ids: ids } = JSON.parse(item.body);
    if (typeof force !== "boolean" || !Array.isArray(ids) || !ids.length ||
        (force && ids.length !== 2) || !ids.every(id => oid(id) && id.length === ids[0].length)) return;
    return { to: ids.at(-1), ...(force ? { from: ids[0], force } : { added: ids.length }),
      author: item.user?.login || item.user?.name, at: item.created_at };
  } catch { /* Some installations omit the push data. */ }
}

function changes(events) {
  const ordered = events.sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at) || a.id - b.id);
  const rows = [];
  for (const { event } of ordered) {
    // Never bridge an undecodable push with a guessed pair.
    if (!event) { rows.push(null); continue; }
    const last = rows.at(-1);
    if (last && last.to === event.to && last.at === event.at) {
      if (event.force) rows[rows.length - 1] = event;
    } else rows.push(event);
  }
  const result = [];
  let previous;
  for (const row of rows) {
    if (!row) { previous = undefined; continue; }
    const from = row.from ?? previous;
    if (from && from !== row.to && from.length === row.to.length) result.push({ ...row, from });
    previous = row.to;
  }
  return result.reverse().slice(0, 32);
}

export async function gitverseTimeline(request, number, onEvent) {
  if (!Number.isSafeInteger(number) || number < 1) throw new Error("Invalid pull request number.");
  const pushes = [], seen = new Set();
  const size = 50;
  for (let page = 1; page <= 100; page++) {
    const rows = await request("GET", "/issues/" + number + "/timeline?per_page=" + size + "&page=" + page);
    if (!Array.isArray(rows) || rows.length > size) throw new Error("Invalid GitVerse timeline.");
    const before = seen.size;
    for (const row of rows) {
      if (!Number.isSafeInteger(row?.id) || row.id <= 0) throw new Error("Invalid GitVerse event.");
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      if (row.type !== "pull_push") {
        onEvent?.(row);
        continue;
      }
      if (typeof row.created_at !== "string" || !Number.isFinite(Date.parse(row.created_at)))
        throw new Error("Invalid GitVerse push time.");
      const event = push(row);
      onEvent?.(row, !!event);
      pushes.push({ id: row.id, created_at: row.created_at, event });
    }
    if (rows.length < size) return changes(pushes);
    if (before === seen.size) break;
  }
  throw new Error("Incomplete GitVerse timeline.");
}

// A submitted review identifies its own snapshot, which can differ from
// both endpoints of a later force push. It is not itself a push event.
export function sinceReview(pr, review) {
  const from = review?.commit_id, to = pr?.head?.sha;
  if (review?.state && review.submitted_at && !/^(PENDING|DRAFT|DELETED)$/i.test(review.state) &&
      oid(from) && oid(to) && from.length === to.length && from !== to)
    return { kind: "review", from, to };
}
