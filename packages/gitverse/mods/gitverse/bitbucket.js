import { unpublished } from "./published.js";

// Bitbucket Cloud v2. Keep every request on this repository, even when
// responses contain absolute URLs for links or subsequent pages.
const user = account => ({ login: account?.display_name || account?.nickname || "Bitbucket" });

function pullRequest(item) {
  if (!Number.isSafeInteger(item?.id) || item.id < 1) throw new Error("Invalid Bitbucket pull request.");
  const side = ref => ({
    ref: ref?.branch?.name, sha: ref?.commit?.hash, repo: { full_name: ref?.repository?.full_name },
  });
  const head = side(item.source), base = side(item.destination);
  if (head.repo.full_name && head.repo.full_name !== base.repo.full_name)
    head.label = head.repo.full_name + ":" + head.ref;
  return {
    number: item.id, title: item.title, body: item.description ?? item.summary?.raw ?? "",
    state: item.state === "OPEN" ? "open" : "closed", merged: item.state === "MERGED",
    draft: !!item.draft, user: user(item.author), updated_at: item.updated_on, head, base,
  };
}

function branch(item) {
  if (!item?.name || !item.target?.hash) throw new Error("Invalid Bitbucket branch.");
  // Cloud refs have no per-branch protection flag. Bitbucket enforces
  // deletion restrictions on DELETE. Listing its rules requires admin access.
  return { name: item.name, commit: { sha: item.target.hash }, protected: item.protected === true };
}

// Git can quote paths and escape non-ASCII bytes as octal. An undecodable
// path must never attach a patch (and its line comments) to another file.
function diffPath(path) {
  if (!path.startsWith('"')) return path;
  try {
    const escaped = path.replace(/\\\\|\\([0-7]{3})|%/g, (match, octal) =>
      octal ? "%" + parseInt(octal, 8).toString(16).padStart(2, "0") : match === "%" ? "%25" : match);
    return decodeURIComponent(JSON.parse(escaped));
  } catch { return ""; }
}

function patches(raw) {
  const byPath = new Map();
  for (const block of raw.split(/^diff --git /m)) {
    const at = block.search(/^@@ /m);
    if (at < 0) continue; // binary, permissions-only or rename without edits
    const names = /^--- (.+?)\t?\r?\n\+\+\+ (.+?)\t?\r?$/m.exec(block.slice(0, at));
    if (!names) continue;
    const path = diffPath(names[2] === "/dev/null" ? names[1] : names[2]);
    if (/^[ab]\//.test(path)) byPath.set(path.slice(2), block.slice(at));
  }
  return byPath;
}

function lineComments(comments) {
  const lines = [];
  for (const c of comments.values()) {
    if (unpublished(c) || typeof c.content?.raw !== "string" || !c.content.raw.trim()) continue;
    // Newest-first pages often contain a reply before its parent. Follow
    // the IDs locally only after all pages are in, never the supplied URLs.
    let parent = c, inline = c.inline;
    const seen = new Set();
    while (parent) {
      if (seen.has(parent.id) || seen.size >= 100 || parent.inline?.outdated || parent.outdated || parent.pending) {
        inline = null;
        break;
      }
      seen.add(parent.id);
      inline ??= parent.inline;
      parent = comments.get(parent.parent?.id);
    }
    if (typeof inline?.path !== "string" || !inline.path) continue;
    const { from: old, to: next, path } = inline, line = next ?? old;
    if (!Number.isSafeInteger(line) || line < 1) continue;
    lines.push({ id: c.id, path, line, side: next == null ? "LEFT" : "RIGHT",
      ...(old != null && { old }), ...(next != null && { next }),
      body: c.content.raw, author: user(c.user).login, createdAt: c.created_on ?? "",
      ...(c.parent?.id != null && { replyTo: c.parent.id }) });
  }
  return lines;
}

export function bitbucket(http, { owner, repo }) {
  const root = "/repositories/" + encodeURIComponent(owner) + "/" + encodeURIComponent(repo);
  const requests = root + "/pullrequests", branches = root + "/refs/branches";
  const firstPages = new WeakMap();
  const prPath = number => {
    if (!Number.isSafeInteger(number) || number < 1) throw new Error("Invalid pull request number.");
    return requests + "/" + number;
  };
  async function list(path, page = 1) {
    if (!Number.isSafeInteger(page) || page < 1) throw new Error("Invalid Bitbucket page.");
    const data = await http("GET", path + (path.includes("?") ? "&" : "?") + "pagelen=50&page=" + page);
    if (!Array.isArray(data?.values)) throw new Error("Expected a list from Bitbucket.");
    return { items: data.values, hasMore: !!data.next };
  }

  async function comment(pr, body, target) {
    if (!body.trim()) throw new Error("Write a comment first.");
    const payload = { content: { raw: body } };
    if (target?.reply) payload.parent = { id: target.reply };
    else if (target?.path) {
      const line = target.side === "LEFT" ? "from" : "to";
      payload.inline = { path: target.path, [line]: target.line };
    }
    return http("POST", prPath(pr.number) + "/comments", payload);
  }

  return {
    async info() {
      const info = await http("GET", root);
      return { full_name: info.full_name, default_branch: info.mainbranch?.name };
    },

    async pulls(state, page) {
      const filter = state === "closed" ? "MERGED&state=DECLINED&state=SUPERSEDED" : "OPEN";
      const result = await list(requests + "?state=" + filter + "&sort=-updated_on", page);
      return { ...result, items: result.items.map(pullRequest) };
    },

    async pull(number) {
      const item = await http("GET", prPath(number));
      if (item?.id !== number) throw new Error("Bitbucket returned a different pull request.");
      return pullRequest(item);
    },

    async files(pr, page) {
      // Bitbucket's PR diff endpoints redirect. Use the reviewed commits
      // directly. The topic diff compares source..destination to the merge base.
      const hashes = [pr.head?.sha, pr.base?.sha];
      if (!hashes.every(sha => /^[0-9a-f]{7,64}$/i.test(sha)))
        throw new Error("Missing Bitbucket pull request commits.");
      const spec = hashes.join("..") + "?topic=true&renames=true";
      const [stats, raw] = await Promise.all([
        list(root + "/diffstat/" + spec, page),
        http("GET", root + "/diff/" + spec, undefined, "text"),
      ]);
      const changes = patches(raw);
      const items = stats.items.map(file => {
        const filename = file.new?.path || file.old?.path;
        if (!filename) throw new Error("Missing filename in Bitbucket diff.");
        return {
          filename, previous_filename: file.old?.path !== filename ? file.old?.path : null,
          additions: file.lines_added, deletions: file.lines_removed, status: file.status,
          patch: changes.get(filename) ?? "",
        };
      });
      return { items, hasMore: stats.hasMore };
    },

    async thread(pr, page = 1) {
      const path = prPath(pr.number);
      // Participant states can change after review without a new comment.
      const [result, detail] = await Promise.all([
        list(path + "/comments?sort=-created_on", page),
        page === 1 ? http("GET", path + "?fields=participants") : null,
      ]);
      const comments = result.items.filter(c => !unpublished(c)).map(c => ({
        id: c.id, body: c.content?.raw ?? "", user: user(c.user), created_at: c.created_on,
        path: c.inline?.path, line: c.inline?.to ?? c.inline?.from, reply_to: c.parent?.id,
      }));
      const items = [];
      for (const p of detail?.participants ?? []) {
        const state = p.approved ? "APPROVED" : p.state?.toUpperCase();
        if (state === "APPROVED" || state === "CHANGES_REQUESTED")
          items.push({ user: user(p.user), state, submitted_at: p.participated_on });
      }
      const discussion = { comments, reviews: { items, hasMore: result.hasMore }, page };
      if (page === 1) firstPages.set(discussion, { number: pr.number, head: pr.head?.sha, base: pr.base?.sha, result });
      return discussion;
    },

    async lineComments(pr, firstDiscussion) {
      const route = prPath(pr.number) + "/comments?sort=-created_on";
      const saved = firstPages.get(firstDiscussion), comments = new Map();
      let result = saved?.number === pr.number && saved.head === pr.head?.sha && saved.base === pr.base?.sha
        ? saved.result : await list(route);
      for (let page = 1; ; page++) {
        for (const c of result.items) {
          if (Number.isSafeInteger(c?.id) && c.id > 0 && !comments.has(c.id)) comments.set(c.id, c);
        }
        if (!result.hasMore) return lineComments(comments);
        if (page >= 150) throw new Error("Too many Bitbucket comments.");
        result = await list(route, page + 1);
      }
    },

    comment,

    async submitReview(pr, event, body = "") {
      if (event !== "APPROVED" && event !== "REQUEST_CHANGES") throw new Error("Unknown review action.");
      const text = body.trim();
      if (event === "REQUEST_CHANGES" && !text) throw new Error("Describe the requested changes.");
      // Cloud's review endpoints accept no text. A successful comment
      // remains published even when the separate review request fails.
      if (text) await comment(pr, body);
      try {
        await http("POST", prPath(pr.number) + (event === "APPROVED" ? "/approve" : "/request-changes"));
      } catch (error) {
        if (!text) throw error;
        return { message: "Comment posted. Review unconfirmed. Check Bitbucket before retrying. " + error.message };
      }
      return { state: event };
    },

    async merge(pr) {
      const result = await http("POST", prPath(pr.number) + "/merge", { close_source_branch: false });
      if (result?.state === "MERGED") return { merged: true };
      // A 202 (merge queue) can have no body, with only a Location header.
      return { merged: false, message: "Merge submitted. Check the status on Bitbucket before retrying." };
    },

    async listBranches(page, query = "") {
      const filter = query ? "&q=" + encodeURIComponent("name ~ " + JSON.stringify(query)) : "";
      const result = await list(branches + "?sort=name" + filter, page);
      return { ...result, items: result.items.map(branch) };
    },

    async getBranch(name) {
      const ref = await http("GET", branches + "/" + encodeURIComponent(name));
      if (ref?.name !== name) throw new Error("Bitbucket returned a different branch.");
      return branch(ref);
    },

    async createBranch(name, source) {
      return http("POST", branches, { name, target: { hash: source.commit.sha } });
    },

    async deleteBranch(ref) {
      return http("DELETE", branches + "/" + encodeURIComponent(ref.name));
    },

    async createPull(head, base, title) {
      const item = await http("POST", requests, {
        title, source: { branch: { name: head } }, destination: { branch: { name: base } },
      });
      return pullRequest(item);
    },
  };
}
