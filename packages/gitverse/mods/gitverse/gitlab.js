import { unpublished } from "./published.js";

// GitLab REST v4. The host and optional installation subpath belong to http.
const user = author => ({ login: author?.username, name: author?.name });

function normalize(mr) {
  if (!Number.isSafeInteger(mr?.iid) || mr.iid < 1) throw new Error("Invalid GitLab merge request.");
  const refs = mr.diff_refs;
  return {
    number: mr.iid, title: mr.title, body: mr.description, user: user(mr.author),
    state: mr.state === "opened" ? "open" : "closed", merged: mr.state === "merged",
    draft: mr.draft ?? mr.work_in_progress, updated_at: mr.updated_at, html_url: mr.web_url,
    changed_files: mr.changes_count || null, mergeable: mr.has_conflicts ? false :
      mr.detailed_merge_status === "mergeable" ? true : null,
    head: { ref: mr.source_branch, sha: mr.sha || refs?.head_sha },
    base: { ref: mr.target_branch, sha: refs?.start_sha }, diff_refs: refs,
  };
}

function file(change) {
  const patch = change.diff || "";
  const hunk = patch.search(/^@@ /m);
  const lines = hunk < 0 ? "" : patch.slice(hunk);
  return {
    filename: change.new_path, previous_filename: change.renamed_file ? change.old_path : null,
    status: change.new_file ? "added" : change.deleted_file ? "removed" : change.renamed_file ? "renamed" : "modified",
    patch, additions: lines.match(/^\+/gm)?.length ?? 0, deletions: lines.match(/^-/gm)?.length ?? 0,
  };
}

function branch(item) {
  if (!item?.name || !item.commit?.id) throw new Error("Invalid GitLab branch.");
  return { name: item.name, commit: { sha: item.commit.id }, protected: item.protected };
}

function headSha(pr) {
  const sha = pr.head?.sha;
  if (!sha || (pr.diff_refs && pr.diff_refs.head_sha !== sha))
    throw new Error("GitLab is updating the diff. Refresh before continuing.");
  return sha;
}

function position(pr, target) {
  const refs = pr.diff_refs;
  if (!refs?.base_sha || !refs.start_sha || !refs.head_sha)
    throw new Error("GitLab has not prepared this diff. Refresh before commenting.");
  const pos = {
    position_type: "text", base_sha: refs.base_sha, start_sha: refs.start_sha, head_sha: headSha(pr),
    old_path: target.previousPath || target.path, new_path: target.path,
  };
  // GitLab requires both coordinates on context lines, which can be offset.
  if (target.side === "LEFT") pos.old_line = target.line;
  else {
    pos.new_line = target.line;
    if (target.old != null) pos.old_line = target.old;
  }
  return pos;
}

// GitLab's discussion ID is a reply destination. Each note has its own
// numeric ID and replies normally omit the root note's position.
function collectLines(pr, discussion, lines) {
  const refs = pr.diff_refs, root = discussion.notes?.[0];
  if (!root?.position || root.outdated || discussion.outdated) return;
  for (const note of discussion.notes) {
    if (note.system || unpublished(note) || note.outdated ||
        !Number.isSafeInteger(note.id) || note.id < 1 || lines.has(note.id) ||
        typeof note.body !== "string" || !note.body.trim()) continue;
    const pos = note.position ?? root.position;
    if ((pos.position_type && pos.position_type !== "text") || pos.outdated ||
        (pos.head_sha && pos.head_sha !== pr.head?.sha) ||
        (pos.base_sha && refs?.base_sha && pos.base_sha !== refs.base_sha) ||
        (pos.start_sha && pos.start_sha !== (refs?.start_sha ?? pr.base?.sha))) continue;
    const path = pos.new_path || pos.old_path;
    const old = pos.old_line ?? pos.line_range?.end?.old_line;
    const next = pos.new_line ?? pos.line_range?.end?.new_line;
    const line = next ?? old;
    if (typeof path !== "string" || !path || !Number.isSafeInteger(line) || line < 1) continue;
    lines.set(note.id, { id: note.id, path, line, side: next == null ? "LEFT" : "RIGHT",
      ...(old != null && { old }), ...(next != null && { next }),
      body: note.body, author: note.author?.username || note.author?.name || "Unknown", createdAt: note.created_at ?? "",
      ...(note !== root && { replyTo: root.id }) });
  }
}

export function gitlab(http, repo) {
  const root = "/projects/" + encodeURIComponent(repo.owner + "/" + repo.repo);
  const mrs = root + "/merge_requests";
  const branches = root + "/repository/branches";
  const firstPages = new WeakMap();
  const path = number => {
    if (!Number.isSafeInteger(number) || number < 1) throw new Error("Invalid GitLab merge request number.");
    return mrs + "/" + number;
  };

  async function list(url, page, size, convert) {
    const params = "per_page=" + size + "&page=" + page;
    const items = await http("GET", url + (url.includes("?") ? "&" : "?") + params);
    if (!Array.isArray(items)) throw new Error("Expected a list from GitLab.");
    return { items: convert ? items.map(convert) : items, hasMore: items.length === size };
  }

  async function requestChanges(mr, body) {
    if (!body.trim()) throw new Error("Describe the requested changes.");
    // Versions before 19.7 ignore ids and publish ALL unrelated draft notes.
    const { version } = await http("GET", "/version");
    const match = /^(\d+)\.(\d+)\./.exec(version);
    if (!match || +match[1] < 19 || (+match[1] === 19 && +match[2] < 7))
      throw new Error("Request changes in GitLab. Selecting drafts safely requires GitLab 19.7 or newer.");
    const drafts = await http("GET", mr + "/draft_notes?per_page=1");
    if (!Array.isArray(drafts) || drafts.length)
      throw new Error("Finish the pending review in GitLab first. No drafts were published.");
    const me = await http("GET", "/user");
    await http("POST", mr + "/draft_notes/bulk_publish", { ids: [], reviewer_state: "requested_changes", note: body });
    // If this account cannot request changes GitLab can record a plain review.
    const reviewers = await http("GET", mr + "/reviewers").catch(() => []);
    if (reviewers?.some(r => r.user?.id === me.id && r.state === "requested_changes"))
      return { state: "CHANGES_REQUESTED" };
    return { message: "Review sent. GitLab did not confirm a change request. Check the review on GitLab." };
  }

  return {
    async info() {
      const project = await http("GET", root);
      return { full_name: project.path_with_namespace, default_branch: project.default_branch };
    },
    async pulls(state, page = 1) {
      const filter = state === "open" ? "opened" : state;
      return list(mrs + "?state=" + encodeURIComponent(filter) + "&order_by=updated_at&sort=desc", page, 30, normalize);
    },
    async pull(number) {
      const result = normalize(await http("GET", path(number)));
      if (result.number !== number) throw new Error("GitLab returned a different merge request.");
      return result;
    },
    async files(pr, page = 1) {
      return list(path(pr.number) + "/diffs?unidiff=true", page, 50, file);
    },
    async thread(pr, page = 1) {
      const mr = path(pr.number);
      const [discussions, approvals, reviewers] = await Promise.all([
        list(mr + "/discussions", page, 50),
        page === 1 ? http("GET", mr + "/approvals") : null,
        page === 1 ? http("GET", mr + "/reviewers") : [],
      ]);
      const comments = [];
      for (const discussion of discussions.items) {
        for (const note of discussion.notes) {
          if (note.system || unpublished(note)) continue;
          const pos = note.position ?? discussion.notes[0].position;
          // Replies address a discussion, not an individual note.
          comments.push({ id: discussion.id, user: user(note.author), body: note.body, created_at: note.created_at,
            path: pos?.new_path ?? pos?.old_path, line: pos?.new_line ?? pos?.old_line });
        }
      }
      const items = (approvals?.approved_by ?? []).map(a =>
        ({ state: "APPROVED", user: user(a.user), submitted_at: a.approved_at }));
      for (const review of reviewers) {
        if (review.state === "requested_changes")
          items.push({ state: "CHANGES_REQUESTED", user: user(review.user) });
      }
      const result = { comments, reviews: { items, hasMore: discussions.hasMore }, page };
      if (page === 1) firstPages.set(result, { number: pr.number, head: pr.head?.sha, base: pr.base?.sha, discussions });
      return result;
    },
    async lineComments(pr, firstDiscussion) {
      const url = path(pr.number) + "/discussions", saved = firstPages.get(firstDiscussion);
      const lines = new Map();
      let result = saved?.number === pr.number && saved.head === pr.head?.sha && saved.base === pr.base?.sha
        ? saved.discussions : await list(url, 1, 50);
      for (let page = 1; ; page++) {
        for (const discussion of result.items) collectLines(pr, discussion, lines);
        if (!result.hasMore) return [...lines.values()];
        if (page >= 150) throw new Error("Too many GitLab discussions.");
        result = await list(url, page + 1, 50);
      }
    },
    async comment(pr, body, target) {
      if (!body.trim()) throw new Error("Write a comment first.");
      const mr = path(pr.number);
      if (target?.reply) {
        if (!/^[\w-]+$/.test(target.reply)) throw new Error("Invalid GitLab discussion ID.");
        return http("POST", mr + "/discussions/" + target.reply + "/notes", { body });
      }
      if (target?.path) return http("POST", mr + "/discussions", { body, position: position(pr, target) });
      return http("POST", mr + "/notes", { body });
    },
    async submitReview(pr, event, body = "") {
      const mr = path(pr.number);
      if (event === "REQUEST_CHANGES") return requestChanges(mr, body);
      if (event !== "APPROVED") throw new Error("Unknown review action.");
      await http("POST", mr + "/approve", { sha: headSha(pr) });
      if (body.trim()) {
        try { await http("POST", mr + "/notes", { body }); }
        catch { return { state: "APPROVED", message: "Approved. Check GitLab before resending the review comment." }; }
      }
      return { state: "APPROVED" };
    },
    async merge(pr) {
      const result = await http("PUT", path(pr.number) + "/merge",
        { sha: headSha(pr), should_remove_source_branch: false });
      return result?.state === "merged" ? { merged: true }
        : { merged: false, message: "GitLab has not confirmed the merge. Refresh to check its status." };
    },
    async listBranches(page = 1, query = "") {
      return list(branches + (query ? "?search=" + encodeURIComponent(query) : ""), page, 50, branch);
    },
    async getBranch(name) {
      const result = branch(await http("GET", branches + "/" + encodeURIComponent(name)));
      if (result.name !== name) throw new Error("GitLab returned a different branch.");
      return result;
    },
    async createBranch(name, source) {
      return http("POST", branches, { branch: name, ref: source.commit.sha });
    },
    async deleteBranch(selected) {
      return http("DELETE", branches + "/" + encodeURIComponent(selected.name));
    },
    async createPull(head, base, title) {
      return normalize(await http("POST", mrs, { source_branch: head, target_branch: base, title }));
    },
  };
}
