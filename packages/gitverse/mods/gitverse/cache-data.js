import { validBranchName } from "./branches.js";
import { unpublished } from "./published.js";

// Both new responses and disk reads cross this boundary. Rebuild only the
// display model, including revision and reply IDs. Never spread provider rows.
function check(valid) {
  if (!valid) throw new Error("Invalid cached review.");
}

const positive = n => Number.isSafeInteger(n) && n > 0;
const sha = s => typeof s === "string" && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(s);
const id = n => positive(n) || (typeof n === "string" && /^[\w-]{1,128}$/.test(n));
const text = s => typeof s === "string" ? s : undefined;
const user = value => ({ login: text(value?.login) ?? text(value?.name) });

function path(name) {
  check(typeof name === "string" && !/[\x00-\x1f\x7f\\]|^[A-Za-z]:/.test(name) &&
    name.split("/").every(part => part && part !== "." && part !== ".."));
  return name;
}

function fields(row, strings, counts = [], flags = []) {
  check(row && typeof row === "object" && !Array.isArray(row));
  const result = {};
  for (const key of strings) if (typeof row[key] === "string") result[key] = row[key];
  for (const key of counts) if (Number.isSafeInteger(row[key]) && row[key] >= 0) result[key] = row[key];
  for (const key of flags) if (typeof row[key] === "boolean") result[key] = row[key];
  return result;
}

function side(row) {
  // Bitbucket Cloud also serves abbreviated commit hashes.
  check(validBranchName(row?.ref) && typeof row.sha === "string" && /^[a-f0-9]{7,64}$/i.test(row.sha));
  const result = fields(row, ["ref", "sha", "label"]);
  if (text(row.repo?.full_name)) result.repo = { full_name: row.repo.full_name };
  return result;
}

export function packPull(row) {
  check(positive(row?.number) && ["open", "closed"].includes(row.state));
  const pr = fields(row, ["title", "body", "updated_at", "state"],
    ["number", "id", "version", "comments", "review_comments", "commits", "additions", "deletions", "changed_files"],
    ["merged", "draft", "mergeable"]);
  if (row.mergeable === null) pr.mergeable = null;
  if (typeof row.changed_files === "string" && /^\d+\+?$/.test(row.changed_files)) pr.changed_files = row.changed_files;
  pr.user = user(row.user);
  pr.base = side(row.base);
  pr.head = side(row.head);
  if (row.diff_refs != null) {
    const { base_sha, start_sha, head_sha } = row.diff_refs;
    check(sha(base_sha) && start_sha === pr.base.sha && head_sha === pr.head.sha &&
      base_sha.length === start_sha.length && base_sha.length === head_sha.length);
    pr.diff_refs = { base_sha, start_sha, head_sha };
  }
  return pr;
}

function entry(row) {
  const result = fields(row, ["body", "state", "created_at", "updated_at", "submitted_at"],
    ["line", "comments_count"], ["stale", "dismissed"]);
  result.user = user(row.user);
  if (id(row.id)) result.id = row.id; // GitLab replies use string discussion IDs.
  if (row.path) result.path = path(row.path);
  if (sha(row.commit_id)) result.commit_id = row.commit_id;
  return result;
}

function inline(row) {
  check(positive(row.id) && text(row.body)?.trim());
  const result = fields(row, ["body", "author", "createdAt"], ["id", "replyTo", "old", "next"], ["outdated"]);
  if (row.replyTo != null) check(positive(row.replyTo));
  // GitVerse replies inherit their parent's position, even across API pages.
  if (row.path || !row.replyTo) {
    check(positive(row.line) && ["LEFT", "RIGHT"].includes(row.side));
    result.path = path(row.path);
    result.line = row.line;
    result.side = row.side;
  }
  return result;
}

function update(row) {
  check(sha(row?.from) && sha(row.to) && row.from.length === row.to.length && row.from !== row.to &&
    typeof row.at === "string" && Number.isFinite(Date.parse(row.at)));
  return fields(row, ["from", "to", "at", "author"], ["added", "removed"], ["force"]);
}

export function packCard(card, comments = card?.comments) {
  const d = card?.discussion, reviews = d?.reviews;
  check(card?.ready === true && positive(d?.page) && !d.historyError && Array.isArray(d.comments) &&
    Array.isArray(reviews?.items) && typeof reviews.hasMore === "boolean");
  const hidden = new Set(reviews.items.filter(unpublished).map(r => r.id).filter(id));
  const visible = row => !unpublished(row) && !hidden.has(row?.pull_request_review_id);
  const discussion = { page: d.page, comments: d.comments.filter(visible).map(entry),
    reviews: { items: reviews.items.filter(visible).map(entry), hasMore: reviews.hasMore } };
  if (d.updates != null) {
    check(Array.isArray(d.updates));
    discussion.updates = d.updates.map(update);
  }
  check(comments === undefined || Array.isArray(comments));
  return { pr: packPull(card.pr), discussion, ready: true, comments: comments?.filter(visible).map(inline) };
}

// Only complete, already deduplicated comparisons belong in the cache.
export function packFiles(files) {
  check(Array.isArray(files) && files.length <= 5000);
  const seen = new Set();
  let size = 0;
  return files.map(file => {
    const name = path(file?.filename);
    check(!seen.has(name) && !file.truncated && (file.patch == null || typeof file.patch === "string"));
    seen.add(name);
    size += file.patch?.length ?? 0;
    check(size <= 12000000);
    const result = fields(file, ["filename", "status", "patch"], ["additions", "deletions"]);
    if (file.previous_filename) result.previous_filename = path(file.previous_filename);
    return result;
  });
}
