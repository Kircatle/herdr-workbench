import { unpublished } from "./published.js";

// Bitbucket Data Center (and Server) uses two API namespaces under /rest.
const encode = encodeURIComponent;
const shortRef = name => name?.replace(/^refs\/heads\//, "");
const branchName = ref => ref?.displayId ?? shortRef(ref?.id);
const fullName = repo => repo?.project?.key && repo.slug ? repo.project.key + "/" + repo.slug : "";
const author = user => ({ login: user?.name ?? user?.slug ?? user?.displayName });
const date = ms => Number.isFinite(ms) ? new Date(ms).toISOString() : "";
const oid = value => typeof value === "string" && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value);
const pathOf = path => typeof path === "string" ? path : path?.components?.join("/") ||
  (typeof path?.toString === "string" ? path.toString : undefined);

function pullRequest(pr) {
  if (!Number.isSafeInteger(pr?.id) || pr.id < 1) throw new Error("Invalid Bitbucket pull request.");
  const ref = side => ({
    ref: branchName(side), sha: side?.latestCommit, repo: { full_name: fullName(side?.repository) },
  });
  const head = ref(pr.fromRef), base = ref(pr.toRef);
  if (head.repo.full_name && head.repo.full_name !== base.repo.full_name)
    head.label = head.repo.full_name + ":" + head.ref;
  return {
    number: pr.id, version: pr.version, title: pr.title, body: pr.description, user: author(pr.author?.user),
    state: pr.state === "OPEN" ? "open" : "closed", merged: pr.state === "MERGED", draft: !!pr.draft,
    updated_at: date(pr.updatedDate), head, base,
  };
}

function branch(ref) {
  if (!branchName(ref) || !ref.latestCommit) throw new Error("Invalid Bitbucket branch.");
  // Branch permission rules are enforced by branch-utils on the server.
  return { name: branchName(ref), commit: { sha: ref.latestCommit }, protected: !!ref.protected };
}

// The JSON diff carries paths separately from the hunks, including for renames
// and non-ASCII paths. A truncated line must never look like a complete diff.
function checkDiff(part) {
  if (part.truncated === true || part.truncated === "true")
    throw new Error("Bitbucket truncated this diff. Open the pull request in Bitbucket to review all changes.");
}

function changedFile(diff) {
  checkDiff(diff);
  const from = pathOf(diff.source), to = pathOf(diff.destination);
  if (!from && !to) throw new Error("Missing filename in Bitbucket diff.");
  const status = !from ? "added" : !to ? "removed" : from === to ? "modified" : "renamed";
  const lines = [];
  let additions = 0, deletions = 0;
  for (const hunk of diff.hunks ?? []) {
    checkDiff(hunk);
    lines.push("@@ -" + hunk.sourceLine + "," + hunk.sourceSpan +
      " +" + hunk.destinationLine + "," + hunk.destinationSpan + " @@");
    for (const segment of hunk.segments) {
      checkDiff(segment);
      const prefix = { ADDED: "+", REMOVED: "-", CONTEXT: " " }[segment.type];
      if (!prefix) throw new Error("Unrecognized Bitbucket diff segment.");
      if (prefix === "+") additions += segment.lines.length;
      if (prefix === "-") deletions += segment.lines.length;
      for (const line of segment.lines) {
        checkDiff(line);
        lines.push(prefix + line.line);
      }
    }
  }
  return { filename: to ?? from, previous_filename: status === "renamed" ? from : undefined,
    status, additions, deletions, patch: lines.join("\n") };
}

// A rescope can also mean just the target branch advanced. Only a change
// to the source tip represents another version of the submitted code.
function updates(items) {
  const result = [];
  for (const event of items) {
    const { previousFromHash: from, fromHash: to, createdDate } = event;
    if (event.action !== "RESCOPED" || !oid(from) || !oid(to) || from === to || from.length !== to.length ||
        !Number.isFinite(createdDate) || !Number.isFinite(new Date(createdDate).getTime())) continue;
    const count = n => Number.isSafeInteger(n) && n >= 0 ? n : undefined;
    result.push({ from, to, at: date(createdDate), author: event.user?.displayName || author(event.user).login,
      added: count(event.added?.total), removed: count(event.removed?.total) });
  }
  return result;
}

function discussion({ items, hasMore }, page, detail) {
  const comments = [], reviews = [], seen = new Set();
  for (const entry of items) if (entry.commentAction === "DELETED") seen.add(entry.comment?.id);
  function addComment(comment, anchor, parent) {
    if (seen.has(comment.id) || unpublished(comment)) return;
    seen.add(comment.id);
    comments.push({ id: comment.id, body: comment.text, user: author(comment.author),
      created_at: date(comment.createdDate), path: pathOf(anchor?.path), line: anchor?.line,
      reply_to: comment.parent?.id ?? parent });
    for (const reply of comment.comments ?? []) addComment(reply, anchor, comment.id);
  }
  for (const activity of items) {
    if (activity.comment) addComment(activity.comment, activity.commentAnchor ?? activity.comment.anchor);
  }
  // NEEDS_WORK does not always create an activity, and an earlier approval
  // may already have been withdrawn. Read the current participant statuses.
  const reviewers = new Map();
  for (const entry of [...(detail?.participants ?? []), ...(detail?.reviewers ?? [])])
    reviewers.set(entry.user?.id ?? author(entry.user).login, entry);
  for (const entry of reviewers.values()) {
    const state = entry.approved ? "APPROVED" : entry.status;
    if (state !== "APPROVED" && state !== "NEEDS_WORK") continue;
    reviews.push({ user: author(entry.user), state: state === "NEEDS_WORK" ? "CHANGES_REQUESTED" : state,
      stale: !!entry.lastReviewedCommit && entry.lastReviewedCommit !== detail.fromRef.latestCommit });
  }
  return { comments, reviews: { items: reviews, hasMore }, page, updates: updates(items) };
}

function collectLines(pr, activities, lines, removed) {
  function visit(c, anchor, parent) {
    if (!Number.isSafeInteger(c?.id) || c.id < 1) return;
    if (c.deleted || c.state === "DELETED") removed.add(c.id);
    const replyTo = c.parent?.id ?? parent;
    const line = anchor?.line, path = pathOf(anchor?.path);
    const left = anchor?.fileType === "FROM" || anchor?.lineType === "REMOVED";
    if (anchor?.orphaned || anchor?.outdated || anchor?.anchorState === "ORPHANED" || c.outdated ||
        (anchor?.diffType && anchor.diffType !== "EFFECTIVE") ||
        (anchor?.toHash && anchor.toHash !== pr.head?.sha) ||
        (anchor?.fromHash && pr.base?.sha && anchor.fromHash !== pr.base.sha)) return;
    if (path && Number.isSafeInteger(line) && line > 0 && !unpublished(c) &&
        typeof c.text === "string" && c.text.trim() && !lines.has(c.id)) {
      lines.set(c.id, { id: c.id, path, line, side: left ? "LEFT" : "RIGHT",
        body: c.text, author: author(c.author).login || "Unknown", createdAt: date(c.createdDate),
        ...(replyTo != null && { replyTo }) });
    }
    // A reply may have its own unanchored activity before the parent
    // activity with the complete thread. Deduplicate by comment, not event.
    for (const child of c.comments ?? []) visit(child, child.anchor ?? anchor, c.id);
  }
  for (const activity of activities) {
    if (activity.commentAction === "DELETED") removed.add(activity.comment?.id);
    if (activity.comment) visit(activity.comment, activity.commentAnchor ?? activity.comment.anchor);
  }
}

export function bitbucketServer(http, repo) {
  const path = "/projects/" + encode(repo.owner) + "/repos/" + encode(repo.repo);
  const root = "/api/1.0" + path;
  const branchUtils = "/branch-utils/1.0" + path + "/branches";
  const pulls = root + "/pull-requests";
  const pullPath = pr => {
    if (!Number.isSafeInteger(pr?.number) || pr.number < 1) throw new Error("Invalid pull request number.");
    return pulls + "/" + pr.number;
  };
  const starts = new Map();
  const firstPages = new WeakMap();

  async function readPage(path, start, limit) {
    const result = await http("GET", path + (path.includes("?") ? "&" : "?") + "start=" + start + "&limit=" + limit);
    if (!Array.isArray(result?.values)) throw new Error("Expected a page from Bitbucket.");
    const next = result.isLastPage ? null : result.nextPageStart;
    const hasMore = Number.isSafeInteger(next) && next > start;
    if (result.isLastPage === false && !hasMore) throw new Error("Incomplete Bitbucket page. Refresh the request.");
    return { items: result.values, hasMore, next: hasMore ? next : null };
  }

  // nextPageStart is opaque. It can differ from start + limit even when a
  // page is full, and the server may impose a lower limit than requested.
  async function paged(path, page, limit = 30) {
    if (!Number.isSafeInteger(page) || page < 1) throw new Error("Invalid Bitbucket page.");
    if (page === 1) starts.set(path, [null, 0]);
    const offsets = starts.get(path) ?? [];
    if (offsets[page] === null) return { items: [], hasMore: false };
    const start = offsets[page] ?? (page - 1) * limit;
    const result = await readPage(path, start, limit);
    offsets[page + 1] = result.next;
    starts.set(path, offsets);
    return result;
  }

  async function listBranches(page = 1, query = "") {
    const filter = query ? "?boostMatches=true&filterText=" + encode(query) : "";
    const { items, hasMore } = await paged(root + "/branches" + filter, page, 50);
    return { items: items.map(branch), hasMore };
  }

  async function comment(pr, text, target) {
    if (!text.trim()) throw new Error("Write a comment first.");
    const body = { text };
    if (target?.reply) body.parent = { id: target.reply };
    else if (target?.path) {
      const left = target.side === "LEFT", context = target.old != null && target.next != null;
      body.anchor = { diffType: "EFFECTIVE", path: target.path, line: target.line,
        fileType: left ? "FROM" : "TO", lineType: context ? "CONTEXT" : left ? "REMOVED" : "ADDED" };
      if (target.previousPath) body.anchor.srcPath = target.previousPath;
    }
    return http("POST", pullPath(pr) + "/comments", body);
  }

  return {
    async info() {
      const project = await http("GET", root);
      const name = project.defaultBranch ?? branchName(await http("GET", root + "/default-branch"));
      return { full_name: fullName(project), default_branch: shortRef(name) };
    },
    async pulls(state, page = 1) {
      // Bitbucket has two distinct closed states and no CLOSED filter.
      const states = state === "closed" ? ["MERGED", "DECLINED"] : ["OPEN"];
      const pages = await Promise.all(states.map(s => paged(pulls + "?state=" + s, page)));
      const items = pages.flatMap(p => p.items).sort((a, b) => b.createdDate - a.createdDate);
      return { items: items.map(pullRequest), hasMore: pages.some(p => p.hasMore) };
    },
    async pull(number) {
      const result = await http("GET", pullPath({ number }));
      if (result?.id !== number) throw new Error("Bitbucket returned a different pull request.");
      return pullRequest(result);
    },
    async files(pr) {
      const result = await http("GET", pullPath(pr) + "/diff?withComments=false");
      checkDiff(result);
      return { items: result.diffs.map(changedFile), hasMore: false };
    },
    // A force-pushed tip listed in activities may never have reached the
    // clone. Request the two exact endpoints, even for unrelated histories.
    async compareCommits(from, to) {
      if (!oid(from) || !oid(to) || from.length !== to.length) throw new Error("Invalid Bitbucket revision.");
      const result = await http("GET", root + "/diff?since=" + from + "&until=" + to);
      checkDiff(result);
      if (!Array.isArray(result.diffs) || (result.fromHash && result.fromHash !== from) ||
          (result.toHash && result.toHash !== to)) throw new Error("Bitbucket returned a different comparison.");
      return result.diffs.map(changedFile);
    },
    async prCommits(pr) {
      const from = pr.base?.sha, to = pr.head?.sha;
      if (!oid(from) || !oid(to) || from.length !== to.length) throw new Error("Invalid Bitbucket revision.");
      const result = [], seen = new Set();
      let start = 0;
      for (let page = 1; ; page++) {
        const data = await readPage(root + "/commits?since=" + from + "&until=" + to, start, 100);
        for (const row of data.items) {
          if (!oid(row.id) || row.id.length !== to.length || seen.has(row.id) || !Array.isArray(row.parents) ||
              row.parents.some(p => !oid(p.id) || p.id.length !== to.length)) throw new Error("Incomplete Bitbucket commit list.");
          if (result.length >= 5000) throw new Error("This request exceeds the 5,000 commit limit.");
          seen.add(row.id);
          result.push({ sha: row.id, parents: row.parents.map(p => p.id), author: row.author?.displayName || row.author?.name,
            date: date(row.authorTimestamp), message: row.message ?? "" });
        }
        if (!data.hasMore) return result;
        if (page >= 100) throw new Error("Too many commits to display.");
        start = data.next;
      }
    },
    async thread(pr, page = 1) {
      const path = pullPath(pr);
      const [activities, detail] = await Promise.all([
        paged(path + "/activities", page), page === 1 ? http("GET", path) : null,
      ]);
      const result = discussion(activities, page, detail);
      if (page === 1) firstPages.set(result, { number: pr.number, head: pr.head?.sha, base: pr.base?.sha, activities });
      return result;
    },
    async lineComments(pr, firstDiscussion) {
      const route = pullPath(pr) + "/activities", saved = firstPages.get(firstDiscussion);
      const lines = new Map(), removed = new Set(), history = [];
      let result = saved?.number === pr.number && saved.head === pr.head?.sha && saved.base === pr.base?.sha
        ? saved.activities : await readPage(route, 0, 30);
      for (let page = 1; ; page++) {
        collectLines(pr, result.items, lines, removed);
        if (history.length < 32) history.push(...updates(result.items));
        if (!result.hasMore) {
          if (saved?.number === pr.number && history.length) firstDiscussion.updates = history.slice(0, 32);
          return [...lines.values()].filter(c => !removed.has(c.id));
        }
        if (page >= 150) throw new Error("Too many Bitbucket activities.");
        result = await readPage(route, result.next, 30);
      }
    },
    comment,
    async submitReview(pr, event, body) {
      if (event !== "APPROVED" && event !== "REQUEST_CHANGES") throw new Error("Unknown review action.");
      if (event === "REQUEST_CHANGES" && !body.trim()) throw new Error("Describe the requested changes.");
      // PUT /review would publish pending comments created in the web UI.
      // Update only the current participant, using the comment author's slug
      // when available. Legacy Server can approve without a configured slug.
      const status = event === "APPROVED" ? "APPROVED" : "NEEDS_WORK";
      const posted = body.trim() ? await comment(pr, body) : null;
      const slug = posted?.author?.slug || repo.username;
      try {
        if (slug && slug !== "." && slug !== "..") {
          await http("PUT", pullPath(pr) + "/participants/" + encode(slug),
            { status, lastReviewedCommit: pr.head.sha });
        } else if (status === "APPROVED") {
          await http("POST", pullPath(pr) + "/approve");
        } else throw new Error("Configure your Bitbucket user slug.");
      } catch (error) {
        if (body.trim()) return { message: "Comment posted. Review unconfirmed. Check Bitbucket before retrying. " + error.message };
        if (!slug && error.status === 404) throw new Error("Set your Bitbucket user slug in Git accounts to approve.");
        throw error;
      }
      return { state: event };
    },
    async merge(pr) {
      if (!Number.isSafeInteger(pr.version)) throw new Error("Refresh the pull request to verify its version.");
      const result = await http("POST", pullPath(pr) + "/merge?version=" + pr.version, { version: pr.version });
      return result?.state === "MERGED" ? { merged: true } :
        { merged: false, message: "Merge submitted. Check the status on Bitbucket before retrying." };
    },
    listBranches,
    async getBranch(name) {
      for (let page = 1; ; page++) {
        const { items, hasMore } = await listBranches(page, name);
        const match = items.find(b => b.name === name);
        if (match) return match;
        if (!hasMore) throw new Error("Bitbucket branch not found. Refresh the list.");
      }
    },
    async createBranch(name, source) {
      return http("POST", branchUtils, { name, startPoint: source.commit.sha });
    },
    async deleteBranch(branch) {
      return http("DELETE", branchUtils,
        { name: "refs/heads/" + branch.name, endPoint: branch.commit.sha, dryRun: false });
    },
    async createPull(head, base, title) {
      const ref = name => ({ id: "refs/heads/" + name, repository: { slug: repo.repo, project: { key: repo.owner } } });
      return pullRequest(await http("POST", pulls, { title, fromRef: ref(head), toRef: ref(base) }));
    },
  };
}
