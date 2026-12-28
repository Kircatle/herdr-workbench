import { appHome, exec } from "herdr";
import { getBranch } from "./branches.js";
import { commitFiles } from "./gitverse-diff.js";
import { gitverseCommits } from "./gitverse-commits.js";
import { gitverseTimeline } from "./gitverse-timeline.js";
import { unpublished } from "./published.js";

const pullPath = number => {
  if (!Number.isSafeInteger(number) || number < 1) throw new Error("Invalid pull request number.");
  return "/pulls/" + number;
};

async function pageOf(request, path, page, size, key = "per_page") {
  const url = path + (path.includes("?") ? "&" : "?") + key + "=" + size + "&page=" + page;
  const items = await request("GET", url);
  if (!Array.isArray(items)) throw new Error("Expected a list from GitVerse.");
  return { items, hasMore: items.length === size };
}

export function pulls(request, state, page) {
  return pageOf(request, "/pulls?state=" + state + "&sort=updated&direction=desc", page, 30);
}

// A GitVerse list can already contain the complete review. Other providers
// may omit diff refs, merge status or version fields needed by later actions.
export function completeSummary(kind, item) {
  return kind === "gitverse" && !!(item.head?.sha && item.base?.sha && item.head.ref && item.base.ref &&
    item.head.repo?.full_name && item.base.repo?.full_name && item.state && "mergeable" in item &&
    Number.isSafeInteger(item.changed_files));
}

export async function pull(request, number) {
  const pr = await request("GET", pullPath(number));
  if (pr?.number !== number) throw new Error("GitVerse returned a different pull request.");
  return pr;
}

export function revision(pr) {
  return JSON.stringify([pr.number, pr.base?.ref, pr.base?.sha, pr.head?.ref, pr.head?.sha, pr.diff_refs?.base_sha]);
}

// Check the reviewed branch tips before commenting, approving or merging.
async function verify(request, pr, requireOpen = false) {
  const latest = await pull(request, pr.number);
  if (!pr.head?.sha || !pr.base?.sha || revision(pr) !== revision(latest))
    throw new Error("The pull request changed. Refresh and check the new diff.");
  if (requireOpen && (latest.state !== "open" || latest.merged)) throw new Error("This pull request is closed.");
  return latest;
}

export async function commits(request, pr) {
  const rows = await gitverseCommits(request, pr);
  await verify(request, pr);
  return rows;
}

export async function files(request, pr, page, context, pageSize = 50) {
  const path = pullPath(pr.number) + "/files";
  // After a fast-forward GitVerse can return the same SHA for both tips.
  // An empty local comparison cannot describe a non-empty merged request.
  const identical = pr.head?.sha && pr.base?.sha === pr.head.sha && pr.changed_files > 0;
  if (page === 1 && context?.cwd && !identical) {
    const local = await commitFiles(request, pr, context, () => verify(request, pr));
    if (local) return { items: local, hasMore: false };
  }
  // The API serves each page by PR number. Even after a local attempt,
  // check the revision again only once the server has returned this page.
  const result = await pageOf(request, path, page, pageSize);
  await verify(request, pr);
  return result;
}

// A refresh can supply a previous discussion after checking the account,
// request and revision. Only complete refresh reads get a marker. Saved
// pages, copied objects and reads after posting cannot supply one.
const threadChecks = new WeakMap();
const timestamp = value => typeof value === "string" && /^\d{4}-\d\d-\d\dT/.test(value) && Number.isFinite(Date.parse(value));

function eventKey(row) {
  return JSON.stringify([row?.id, row?.type, row?.created_at, row?.updated_at, row?.review_id,
    row?.body, row?.user?.id, row?.user?.login, row?.user?.name]);
}

function quietCheck(events) {
  let latest, second = 0, unique = false;
  for (const row of events) {
    if (!timestamp(row.created_at)) return;
    const at = Math.floor(Date.parse(row.created_at) / 1000);
    if (at < second) continue;
    unique = at > second;
    latest = row;
    second = at;
  }
  if (!unique) return;
  const since = new Date((second - 1) * 1000).toISOString().replace(".000Z", "Z");
  return { since, event: eventKey(latest) };
}

// Timeline comments contain the original comment ID, text and edit time.
// Review events omit approval state and the stale flag, so always read
// reviews independently. Only keep event identities/timestamps in memory.
function activityCheck(events, pr, comments, reviews) {
  if (reviews.hasMore || comments.length !== pr.comments || reviews.items.length !== pr.review_comments) return;
  const notes = new Map(comments.map(item => [item?.id, item]));
  const ids = new Set(reviews.items.map(item => item?.id));
  if (notes.size !== comments.length || ids.size !== reviews.items.length) return;
  const markers = [];
  for (const row of events) {
    if (typeof row.type !== "string" || !row.type || !timestamp(row.created_at)) return;
    if (row.type === "comment") {
      const item = notes.get(row.id);
      if (!item || typeof row.body !== "string" || item.body !== row.body || !timestamp(row.updated_at) ||
          item.updated_at !== row.updated_at || item.created_at !== row.created_at ||
          // The comments endpoint omits the display name shown in the timeline.
          item.user?.login !== row.user?.login || item.user?.id !== row.user?.id) return;
      notes.delete(row.id);
    } else if (row.type === "review") {
      if (!Number.isSafeInteger(row.review_id) || row.review_id < 1 || !ids.delete(row.review_id)) return;
    }
    markers.push([row.id, row.type, row.review_id, row.created_at, row.updated_at]);
  }
  if (!notes.size && !ids.size) return JSON.stringify(markers);
}

// Only a freshly fetched GitVerse PR can establish an empty discussion.
// Review counts can omit approvals, so also check the timeline. If it is
// incomplete or contains any activity beyond pushes, read reviews as usual.
export async function thread(request, pr, page = 1, fresh = false, previous) {
  const path = pullPath(pr.number);
  const first = fresh && page === 1;
  const empty = first && pr.comments === 0 && pr.review_comments === 0;
  const check = first && previous?.page === 1 && !previous.historyError && !previous.reviews?.hasMore &&
    threadChecks.get(previous);
  if (empty && check?.since) {
    // Include the previous event itself. Any additional event (even in
    // the same second), absent boundary or unsupported filter needs a
    // full read. A two-row result may already be truncated.
    try {
      const rows = await request("GET", "/issues/" + pr.number +
        "/timeline?per_page=2&page=1&since=" + encodeURIComponent(check.since));
      if (Array.isArray(rows) && rows.length === 1 && eventKey(rows[0]) === check.event) return previous;
    } catch { /* Fall back to the regular paginated timeline. */ }
  }
  const events = [];
  let onlyPushes = true, complete = true;
  const readReviews = () => pageOf(request, path + "/reviews", page, 30, "limit");
  const readComments = () => request("GET", "/issues/" + pr.number + "/comments");
  let [comments, reviews, history] = await Promise.all([
    empty ? [] : check?.activity ? null : readComments(), empty ? { items: [], hasMore: false } : readReviews(),
    // A host without timeline support should still show comments and reviews.
    page === 1 && gitverseTimeline(request, pr.number, (row, validPush) => {
      if (validPush === false) complete = false;
      if (first) events.push(row);
      if (row.review_id || (row.type !== "pull_push" && row.type !== "pull_ref")) onlyPushes = false;
    }).then(updates => ({ updates }),
      () => ({ historyError: "Could not load GitVerse updates. Try Refresh." })),
  ]);
  let marker;
  if (empty && (!onlyPushes || history.historyError)) {
    [comments, reviews] = await Promise.all([readComments(), readReviews()]);
  } else if (!empty && check?.activity) {
    if (!history.historyError && activityCheck(events, pr, previous.comments, reviews) === check.activity) {
      comments = previous.comments;
      marker = check;
    } else comments = await readComments();
  }
  if (!Array.isArray(comments)) throw new Error("Expected comments from GitVerse.");
  const discussion = { comments, reviews, page, ...history };
  if (first && complete && !history.historyError) {
    marker ??= empty ? onlyPushes && quietCheck(events) : { activity: activityCheck(events, pr, comments, reviews) };
    if (marker?.since || marker?.activity) threadChecks.set(discussion, marker);
  }
  return discussion;
}

async function commentPages(request, path, key, first) {
  const rows = new Map();
  for (let page = 1; ; page++) {
    const result = page === 1 && first ? first : await pageOf(request, path, page, 30, key);
    const size = rows.size;
    for (const item of result.items) {
      if (Number.isSafeInteger(item?.id) && item.id > 0) rows.set(item.id, item);
    }
    if (!result.hasMore) return rows;
    if (rows.size === size) throw new Error("GitVerse repeated a page of review data.");
    if (page >= 150) throw new Error("Too many pages of GitVerse review data.");
  }
}

function lineComment(item, pr, review) {
  if (unpublished(item) || unpublished(review) || item.subject_type === "file" ||
      typeof item.body !== "string" || !item.body.trim()) return;
  const valid = n => Number.isSafeInteger(n) && n > 0;
  const replyTo = item.in_reply_to_id ?? item.in_reply_to;
  const result = {
    id: item.id, body: item.body, author: item.user?.login || item.user?.name || "Unknown",
    createdAt: item.created_at || "",
  };
  const commit = item.commit_id || item.original_commit_id;
  if (item.outdated || review?.stale || (commit && pr.head?.sha && commit !== pr.head.sha))
    result.outdated = true;
  // Replies inherit their parent's anchor, including across page boundaries.
  if (valid(replyTo)) return { ...result, replyTo };
  // position is a diff offset. Only file line numbers are safe to place in
  // a locally generated diff, which can have entirely different hunks.
  const old = valid(item.old_position) ? item.old_position : null;
  const next = valid(item.new_position) ? item.new_position : null;
  const line = valid(item.line) ? item.line : old ?? next ?? item.original_line;
  const side = item.side ?? (old ? "LEFT" : "RIGHT");
  if (!valid(item.line) && !old && !next && valid(item.original_line)) result.outdated = true;
  if (!valid(line) || typeof item.path !== "string" || !item.path || !["LEFT", "RIGHT", "previous"].includes(side))
    return;
  return { ...result, path: item.path, line, side: side === "previous" ? "LEFT" : side };
}

export async function lineComments(request, pr, firstDiscussion) {
  const path = pullPath(pr.number);
  const first = firstDiscussion?.page === 1 ? firstDiscussion.reviews : undefined;
  let comments;
  try {
    // GitVerse documents POST here. Not every installation exposes GET.
    comments = await commentPages(request, path + "/comments", "per_page");
  } catch (error) {
    if (error.status !== 404 && error.status !== 405) throw error;
    throw new Error("GitVerse inline comments are unavailable (" + error.status + "). Check the request on GitVerse.");
  }
  const reviews = [...comments.values()].some(c => c.pull_request_review_id)
    ? await commentPages(request, path + "/reviews", "limit", first) : new Map();
  const result = [];
  for (const item of comments.values()) {
    const review = reviews.get(item.pull_request_review_id);
    if (item.pull_request_review_id && !review) continue;
    const note = lineComment(item, pr, review);
    if (note) result.push(note);
  }
  return result;
}

// A page can end anywhere in a hunk. Keep the next character offset and
// both line numbers so moving in either direction needs only one page.
export function diffRows(patch, page) {
  patch ??= "";
  const rows = [], limit = page?.limit ?? Infinity;
  let { offset = 0, before, after } = page?.cursor ?? {};
  while (offset < patch.length && rows.length < limit) {
    const newline = patch.indexOf("\n", offset);
    const text = patch.slice(offset, newline < 0 ? patch.length : newline).replace(/\r$/, "");
    offset = newline < 0 ? patch.length : newline + 1;
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
    if (header) {
      before = Number(header[1]);
      after = Number(header[2]);
    } else if (before !== undefined && /^[ +\-]/.test(text)) {
      const old = text[0] === "+" ? null : before++;
      const next = text[0] === "-" ? null : after++;
      rows.push({ text, old, next, side: next == null ? "LEFT" : "RIGHT", line: next ?? old });
      continue;
    }
    rows.push({ text });
  }
  if (!page) return rows;
  return { rows, next: offset < patch.length ? { offset, before, after } : null };
}

export async function comment(request, pr, body, target, requireOpen = false) {
  if (!body.trim()) throw new Error("Write a comment first.");
  const path = pullPath(pr.number);
  await verify(request, pr, requireOpen);
  if (!target?.path) {
    const payload = { body };
    if (target?.reply) payload.reply_to = target.reply;
    return request("POST", "/issues/" + pr.number + "/comments", payload);
  }
  if (target.reply) return request("POST", path + "/comments", { body, in_reply_to: target.reply });
  const { path: filename, side, line } = target;
  return request("POST", path + "/comments", { body, path: filename, side, line, commit_id: pr.head.sha });
}

export async function submitReview(request, pr, event, body, pending) {
  if (event !== "APPROVED" && event !== "REQUEST_CHANGES") throw new Error("Unknown review action.");
  if (event === "REQUEST_CHANGES" && !body.trim()) throw new Error("Describe the requested changes.");
  await verify(request, pr, true);
  const path = pullPath(pr.number) + "/reviews";
  // Resume only a draft this dialog created for the exact revision. A failed
  // second request must not create a new draft on every attempt.
  const key = revision(pr);
  if (!pending.has(key)) {
    const draft = await request("POST", path, { event: "PENDING", commit_id: pr.head.sha });
    if (!Number.isSafeInteger(draft?.id) || draft.id < 1 || draft.state !== "PENDING" ||
        (draft.commit_id && draft.commit_id !== pr.head.sha))
      throw new Error("Check the review on GitVerse. No matching pending review was returned.");
    pending.set(key, draft.id);
  }
  const submitted = await request("POST", path + "/" + pending.get(key) + "/events",
    body.trim() ? { event, body } : { event });
  pending.delete(key);
  if (submitted?.state !== event && !(event === "REQUEST_CHANGES" && submitted?.state === "CHANGES_REQUESTED"))
    throw new Error("Check the review status on GitVerse before retrying.");
  return submitted;
}

export function mergeBlock(pr, info) {
  if (pr.state !== "open" || pr.merged) return "This pull request is closed.";
  if (pr.draft) return "Mark the pull request ready on GitVerse first.";
  if (pr.mergeable !== true) return "GitVerse has not confirmed a conflict-free merge.";
  if (info.allow_merge_commit !== true || info.permissions?.push !== true)
    return "Merge commits or direct pushes are unavailable.";
  if (!info.full_name || [pr.head, pr.base].some(side => side?.repo?.full_name !== info.full_name))
    return "Use GitVerse to merge across repositories.";
  return null;
}

export async function checkTarget(request, base) {
  const target = await getBranch(request, base.ref);
  if (target.protected !== false) throw new Error("Use GitVerse to merge into a protected branch.");
  if (target.commit.sha !== base.sha) throw new Error("Target branch changed. Refresh before merging.");
}

export async function merge(request, repo, pr, transport) {
  const [latest, info] = await Promise.all([verify(request, pr), request("GET", "")]);
  const reason = mergeBlock(latest, info);
  if (reason) throw new Error(reason);
  const { base, head } = latest;
  await checkTarget(request, base);
  const site = repo.profile?.site, ssh = repo.profile?.ssh || "";
  const result = await exec("python3", ["-I", appHome() + "/mods/gitverse/merge.py",
    repo.owner, repo.repo, String(pr.number), base.ref, base.sha, head.ref, head.sha, transport,
    ...(site && (site !== "https://gitverse.ru" || ssh) ? [site, ssh] : [])],
    { timeout: 300000 });
  if (result.code) throw new Error(result.stderr.trim().slice(0, 350) || "Merge failed. Check the remote branch.");
  return result.stdout.trim();
}
