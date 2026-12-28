import { inlineSummary } from "./batch.js";
import { unpublished } from "./published.js";

const enc = encodeURIComponent;

function id(number) {
  if (!Number.isSafeInteger(number) || number < 1) throw new Error("Invalid GitHub ID.");
  return number;
}

// The native GitHub shapes also serve as the review UI's common model.
export function github(http, repo) {
  const root = "/repos/" + enc(repo.owner) + "/" + enc(repo.repo);
  const get = path => http("GET", root + path);
  const post = (path, body) => http("POST", root + path, body);
  const path = pr => "/pulls/" + id(pr.number);
  // The discussion UI replaces reply IDs with thread IDs for posting replies.
  // Retain the original page only as long as its discussion is in use.
  const firstPages = new WeakMap();
  async function list(route, page = 1, count = 30) {
    const items = await get(route + (route.includes("?") ? "&" : "?") + "per_page=" + count + "&page=" + id(page));
    if (!Array.isArray(items)) throw new Error("Expected a list from GitHub.");
    return { items, hasMore: items.length === count };
  }
  return {
    info: () => get(""),
    async pulls(state, page) {
      const result = await list("/pulls?state=" + enc(state) + "&sort=updated&direction=desc", page);
      // The list endpoint omits the single-PR endpoint's merged flag.
      result.items = result.items.map(pr => ({ ...pr, merged: pr.merged ?? (pr.merged_at != null) }));
      return result;
    },
    pull: n => get("/pulls/" + id(n)),
    files: (pr, page) => list(path(pr) + "/files", page, 50),
    async thread(pr, page = 1) {
      const [general, inline, reviews] = await Promise.all([
        list("/issues/" + id(pr.number) + "/comments", page),
        list(path(pr) + "/comments", page),
        list(path(pr) + "/reviews", page),
      ]);
      reviews.hasMore ||= general.hasMore || inline.hasMore;
      const pending = new Set(reviews.items.filter(r => r.id != null && unpublished(r)).map(r => r.id));
      reviews.items = reviews.items.filter(r => !unpublished(r));
      // GitHub accepts replies only to the top-level review comment.
      const comments = [...general.items, ...inline.items.map(c => ({ ...c, id: c.in_reply_to_id ?? c.id }))]
        .filter(c => !unpublished(c) && !pending.has(c.pull_request_review_id));
      const result = { comments, reviews, page };
      if (page === 1) firstPages.set(result, { number: pr.number, head: pr.head?.sha, base: pr.base?.sha, inline, pending });
      return result;
    },
    async lineComments(pr, firstDiscussion) {
      const route = path(pr) + "/comments", head = pr.head?.sha;
      const saved = firstPages.get(firstDiscussion);
      const first = saved?.number === pr.number && saved.head === head && saved.base === pr.base?.sha ? saved : null;
      const comments = new Map();
      let result = first?.inline ?? await list(route);
      for (let page = 1; ; page++) {
        for (const c of result.items) {
          if (Number.isSafeInteger(c?.id) && c.id > 0 && !comments.has(c.id)) comments.set(c.id, c);
        }
        if (!result.hasMore) break;
        if (page >= 150) throw new Error("Too many GitHub review comments.");
        result = await list(route, page + 1);
      }
      const current = c => c && !unpublished(c) && !c.outdated &&
        c.subject_type !== "file" && !first?.pending.has(c.pull_request_review_id) &&
        (!(c.commit_id || c.original_commit_id) || (c.commit_id || c.original_commit_id) === head);
      const lines = [];
      for (const c of comments.values()) {
        if (!current(c) || typeof c.body !== "string" || !c.body.trim()) continue;
        const replyTo = c.in_reply_to_id;
        // A null line on the root is outdated. original_line is historical,
        // even when it happens to be a valid number in the current file.
        const root = replyTo == null ? c : comments.get(replyTo);
        if (!current(root) || typeof root.path !== "string" || !root.path || !Number.isSafeInteger(root.line) || root.line < 1 ||
            (root.side !== "LEFT" && root.side !== "RIGHT")) continue;
        lines.push({ id: c.id, path: root.path, line: root.line, side: root.side,
          body: c.body, author: c.user?.login || c.user?.name || "Unknown", createdAt: c.created_at ?? "",
          ...(replyTo != null && { replyTo }) });
      }
      return lines;
    },
    comment(pr, body, target) {
      if (!target?.path) {
        // Issue comments have no native reply target.
        return post("/issues/" + id(pr.number) + "/comments", { body: target?.reply ? "@" + target.author + " " + body : body });
      }
      const url = path(pr) + "/comments";
      if (target.reply) return post(url + "/" + id(target.reply) + "/replies", { body });
      return post(url, { body, path: target.path, side: target.side, line: target.line, commit_id: pr.head.sha });
    },
    async commentBatch(pr, items, body = inlineSummary(items.length)) {
      // COMMENT requires a review body. Create and submit a new review in
      // one request, without looking up or submitting any pending review.
      const comments = items.map(({ body, target: { path, line, side } }) => ({ body, path, line, side }));
      const result = await post(path(pr) + "/reviews", {
        commit_id: pr.head.sha, event: "COMMENT", comments, body,
      });
      if (result?.state !== "COMMENTED" || (result.commit_id && result.commit_id !== pr.head.sha))
        throw new Error("Check the review on GitHub before retrying.");
      return result;
    },
    submitReview(pr, event, body) {
      return post(path(pr) + "/reviews", { commit_id: pr.head.sha,
        event: event === "APPROVED" ? "APPROVE" : "REQUEST_CHANGES", ...(body ? { body } : {}) });
    },
    async merge(pr) {
      const result = await http("PUT", root + path(pr) + "/merge", { sha: pr.head.sha });
      if (!result?.merged) throw new Error(result?.message || "GitHub declined the merge.");
      return { merged: true };
    },
    async listBranches(page, query) {
      const result = await list("/branches", page, 100);
      // List branches only supports 'protected' as a filter. Retain page
      // navigation even on a page where the local substring filter is empty.
      if (query) result.items = result.items.filter(b => b.name.toLowerCase().includes(query.toLowerCase()));
      return result;
    },
    getBranch: name => get("/branches/" + enc(name)),
    createBranch: (name, source) => post("/git/refs", { ref: "refs/heads/" + name, sha: source.commit.sha }),
    deleteBranch: b => http("DELETE", root + "/git/refs/heads/" + b.name.split("/").map(enc).join("/")),
    createPull: (head, base, title) => post("/pulls", { head, base, title }),
  };
}
