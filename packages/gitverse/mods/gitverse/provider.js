import { client } from "./api.js";
import { github } from "./github.js";
import { gitlab } from "./gitlab.js";
import { bitbucket } from "./bitbucket.js";
import { bitbucketServer } from "./bitbucket-server.js";
import { commitFiles } from "./gitverse-diff.js";
import { checkTarget, comment, commits, completeSummary, files, lineComments, merge, mergeBlock, pull, pulls, revision, submitReview, thread } from "./review.js";
import { canDeleteBranch, createBranch, deleteBranch, getBranch, hasCommit, listBranches, validBranchName } from "./branches.js";

function discussionKey(pr) {
  if (!completeSummary("gitverse", pr) || typeof pr.updated_at !== "string" || !pr.updated_at ||
      ![pr.comments, pr.review_comments].every(n => Number.isSafeInteger(n) && n >= 0)) return;
  return JSON.stringify([pr.id, revision(pr), pr.updated_at, pr.state, pr.merged, pr.comments, pr.review_comments]);
}

function gitverse(http, repo) {
  const path = "/repos/" + encodeURIComponent(repo.owner) + "/" + encodeURIComponent(repo.repo);
  const request = (method, route, body) => http(method, path + route, body);
  function refreshDiscussion(pr, previous) {
    // Matching summaries allow a smaller timeline check. They cannot
    // establish that there are no new approvals or edits on their own.
    const key = discussionKey(pr);
    const cached = key && previous?.ready && key === discussionKey(previous.pr) && previous.discussion;
    return thread(request, pr, 1, true, cached);
  }
  return {
    info: () => request("GET", ""),
    pulls: (state, page) => pulls(request, state, page),
    pull: n => pull(request, n),
    prCommits: pr => commits(request, pr),
    files: (pr, page, context) => files(request, pr, page, repo.remote ? context : null,
      repo.profile.api === "https://api.gitverse.ru" && pr.changed_files >= 50 ? 100 : 50),
    thread: (pr, page) => thread(request, pr, page),
    // The public v1 endpoint for inline comments accepts POST only. Keep
    // confirmed local posts and the review links instead of polling it.
    ...(repo.profile.api === "https://api.gitverse.ru" ? {
      async refreshPull(number, listed, previous) {
        const complete = listed?.number === number && completeSummary("gitverse", listed);
        const pr = complete ? listed : await pull(request, number);
        // A request can close between the Open list and its detail GET.
        if (pr.state !== "open" || pr.merged) return { pr };
        return { pr, discussion: await refreshDiscussion(pr, previous) };
      },
    } : { lineComments: (pr, firstDiscussion) => lineComments(request, pr, firstDiscussion) }),
    comment: (pr, body, target, requireOpen = false) => comment(request, pr, body, target, requireOpen),
    submitReview: (pr, event, body, pending) => submitReview(request, pr, event, body, pending),
    listBranches: (page, query) => listBranches(request, page, query),
    getBranch: name => getBranch(request, name),
    createBranch: (name, source) => createBranch(request, name, source),
    deleteBranch: async b => deleteBranch(request, b, (await request("GET", "")).default_branch),
    createPull: (head, base, title) => request("POST", "/pulls", { head, base, title }),
    async mergeReason(pr, info) {
      const reason = mergeBlock(pr, info);
      if (reason) return reason;
      await checkTarget(request, pr.base);
    },
    async merge(pr, transport) {
      const sha = await merge(request, repo, pr, transport);
      return { message: "Pushed " + sha.slice(0, 8) + " to " + pr.base.ref + ". Check the request status on GitVerse." };
    },
  };
}

// GitVerse already guards its two-phase reviews and Git pushes. For REST
// providers enforce the same invariants here, independently of the UI.
export function guarded(api, projectRemote = false) {
  async function read(number) {
    if (!Number.isSafeInteger(number) || number < 1) throw new Error("Invalid request number.");
    const pr = await api.pull(number);
    if (pr?.number !== number) throw new Error("The server returned a different request.");
    return pr;
  }
  async function verify(pr, open = false) {
    const latest = await read(pr.number);
    if (!pr.head?.sha || !pr.base?.sha || revision(pr) !== revision(latest))
      throw new Error("The request changed. Refresh and review the latest diff.");
    if (open && (latest.state !== "open" || latest.merged)) throw new Error("This request is closed.");
    return latest;
  }
  const mergeReason = pr => pr.state !== "open" || pr.merged ? "This request is closed." :
    pr.draft ? "Mark this request ready before merging." :
      pr.mergeable === false ? "Resolve merge conflicts on the server first." : null;
  return {
    ...api, pull: read, mergeReason,
    async files(pr, page, context) {
      // A project remote binds the selected repository to this checkout.
      // Manually entered, unrelated repositories must use their own API.
      if (projectRemote && context?.cwd && page === 1) {
        const items = await commitFiles(null, pr, context);
        if (items) return { items, hasMore: false };
      }
      const result = await api.files(pr, page);
      await verify(pr);
      return result;
    },
    async comment(pr, body, target, requireOpen = false) {
      if (!body.trim()) throw new Error("Write a comment first.");
      const latest = await verify(pr, requireOpen);
      return api.comment(latest, body, target);
    },
    ...(api.commentBatch && {
      async commentBatch(pr, items, summary) {
        if (summary !== undefined && !summary.trim()) throw new Error("Write a review summary first.");
        if (!Array.isArray(items) || !items.length) throw new Error("Add an inline comment first.");
        const comments = Array.from(items, item => {
          const { body, target } = item ?? {};
          if (typeof body !== "string" || !body.trim()) throw new Error("Write a comment first.");
          if (!target || target.reply != null || typeof target.path !== "string" || !target.path ||
              !Number.isSafeInteger(target.line) || target.line < 1 || !["LEFT", "RIGHT"].includes(target.side))
            throw new Error("Select a line for each inline comment.");
          return { body, target: { ...target } };
        });
        const latest = await verify(pr, true);
        return api.commentBatch(latest, comments, summary);
      },
    }),
    async submitReview(pr, event, body, pending) {
      if (event !== "APPROVED" && event !== "REQUEST_CHANGES") throw new Error("Unknown review action.");
      if (event === "REQUEST_CHANGES" && !body.trim()) throw new Error("Describe the requested changes.");
      const latest = await verify(pr, true);
      return api.submitReview(latest, event, body, pending);
    },
    async merge(pr) {
      const latest = await verify(pr, true);
      const reason = mergeReason(latest);
      if (reason) throw new Error(reason);
      return api.merge(latest);
    },
    createBranch(name, source) {
      if (!validBranchName(name) || name.startsWith("refs/") || !hasCommit(source))
        throw new Error("Choose a valid new branch name and source commit.");
      return api.createBranch(name, source);
    },
    async deleteBranch(branch) {
      const info = await api.info();
      if (!canDeleteBranch(branch, info.default_branch)) throw new Error("Cannot delete this branch.");
      const current = await api.getBranch(branch.name);
      if (!canDeleteBranch(current, info.default_branch) || current.name !== branch.name ||
          current.commit.sha !== branch.commit.sha) throw new Error("The branch changed. Refresh before deleting.");
      return api.deleteBranch(current);
    },
  };
}

export function provider(repo, token) {
  const http = client(repo.profile, token);
  const kind = repo.profile.kind;
  const api = kind === "gitverse" ? gitverse(http, repo) :
    guarded({ github, gitlab, bitbucket, server: bitbucketServer }[kind](http, repo), !!repo.remote);
  if (repo.remote) api.localFiles = (pr, context) => commitFiles(null, pr, context);
  return api;
}
