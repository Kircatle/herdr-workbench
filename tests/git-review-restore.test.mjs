import test from "node:test";
import assert from "node:assert/strict";
import { functionsFrom } from "./mod-view.mjs";

const dir = new URL("../packages/gitverse/mods/gitverse/", import.meta.url);
const load = (file, host, names) => functionsFrom(new URL(file + ".js", dir), { ...host }, names);
const { account, parseRemote, resolveRemote, services } = load("hosts", {}, ["account", "parseRemote", "resolveRemote", "services"]);
const { revision } = load("review", {}, ["revision"]);
const { validBranchName } = load("branches", {}, ["validBranchName"]);
const headSha = "a".repeat(40), baseSha = "b".repeat(40), ancestor = "c".repeat(40);

function fixture(kind = "gitlab") {
  const context = { cwd: "/projects/app", on: "build", space: "sp_18284" };
  const raw = { remote: "origin", ...parseRemote(kind === "gitlab"
    ? "https://name:secret@code.example.org/scm/org/team/app.git" : "git@gitverse.ru:team/app.git") };
  const accounts = kind === "gitlab"
    ? [account({ kind, site: "https://code.example.org/scm", slot: "private-slot", username: "private-user" })] : [];
  const repo = resolveRemote(raw, accounts);
  const info = { full_name: repo.owner + "/" + repo.repo, default_branch: "main", permissions: { push: true } };
  const pr = { number: 44, title: "private-title", body: "private-description", changed_files: "1",
    base: { ref: "main", sha: baseSha }, head: { ref: "topic/feature", sha: headSha },
    diff_refs: kind === "gitlab" ? { head_sha: headSha, base_sha: ancestor, start_sha: baseSha, extra: "secret" } : undefined };
  const session = { context, worktree: "/reviews/44", number: pr.number, id: "m3e-1",
    prefix: kind === "gitlab" ? "MR" : "PR", repo: info.full_name, head: pr.head.ref, base: pr.base.ref,
    headSha, updatedAt: 100, files: [{ patch: "secret" }], title: pr.title, env: "ready" };
  const state = { repo, pr, info, discussion: { comments: ["secret"] } };
  const inventory = { key: JSON.stringify([context.on, context.cwd]), updatedAt: 99, remotes: [raw] };
  const data = { "git-reviews.origins": [inventory], "git-accounts.changed": 123 };
  const storage = {}, reads = [], commands = [];
  const app = { data, accounts, raw, reads, commands, state, session, storage };
  function start() {
    const host = {
      account, services, validBranchName, revision, resolveRemote,
      shared: key => structuredClone(data[key]),
      appHome: () => "/fake",
      readTextFile(path) {
        reads.push(path);
        if (path === "/fake/git-hosts.json") return JSON.stringify(accounts);
        if (path === "/fake/git-hosts-private/reviews.private-slot.json") return storage.page ?? null;
        assert.fail("Unexpected access to credentials");
      },
      writeTextFile(path, text) {
        assert.equal(path, "/fake/git-hosts-private/reviews.private-slot.json");
        storage.page = text;
      },
      async exec(cmd, args, opts) {
        commands.push([cmd, Array.from(args), opts.cwd, opts.on]);
        app.onGit?.();
        if (app.missing) return { code: 1 };
        if (args.includes("merge-base")) return { code: 0, stdout: ancestor + "\n" };
        return { code: 0, stdout: ":100644 100644 aaaaaaa bbbbbbb M\0app.js\0\0diff --git a/app.js b/app.js\n@@ -1 +1 @@\n-old\n+new\n" };
      },
    };
    Object.assign(host, load("accounts", host, ["readAccounts"]), load("origins", host, ["cachedOrigin"]),
      load("snapshots", host, ["savedPage", "savePage"]), load("gitverse-diff", host, ["commitFiles"]));
    return { ...load("review-restore", host, ["reviewRecord", "validRecord", "restoreReview"]), savePage: host.savePage };
  }
  const api = start();
  const record = () => JSON.parse(JSON.stringify(api.reviewRecord(session, state, "sp_49012")));
  return { ...app, ...api, start, record, app };
}

test("a persisted GitLab review restores from the exact local diff refs and account metadata only", async () => {
  const { record, reads, commands, start, state } = fixture();
  const row = record();
  assert.equal(row.context.space, "sp_18284");
  assert.equal(row.spaceId, "sp_49012");
  assert.equal(row.revision, revision(state.pr));
  assert.doesNotMatch(JSON.stringify(row), /private|secret|patch|https:|code\.example|slot|username|api|permissions|title|description|env/i);
  assert.deepEqual([reads, commands], [[], []]);
  const { state: restored, files } = await start().restoreReview(row);
  assert.equal(files[0].filename, "app.js");
  assert.equal(revision(restored.pr), row.revision);
  assert.equal(restored.needsInfo, true);
  assert.equal(restored.cards.get(44).ready, false);
  assert.equal(restored.restoredOnly, true);
  assert.equal(restored.list.items[0].number, 44);
  assert.equal(restored.pending.size + restored.drafts.size, 0);
  assert.deepEqual(reads, ["/fake/git-hosts.json", "/fake/git-hosts-private/reviews.private-slot.json"]);
  assert.equal(commands.length, 1);
  const [cmd, args, cwd, on] = commands[0];
  assert.deepEqual([cmd, cwd, on], ["git", "/projects/app", "build"]);
  assert.ok(args.includes("--no-lazy-fetch") && args.includes("diff"));
  assert.deepEqual(args.slice(-3), [ancestor, headSha, "--"]);
});

test("a newer saved list stays independent of an older editor revision", async () => {
  const { record, savePage, state, storage, start } = fixture();
  const next = { ...state.pr, title: "Latest revision", head: { ref: state.pr.head.ref, sha: "d".repeat(40) } };
  const page = { info: state.info, mode: "pulls", page: 2, filter: "closed", updatedAt: 200,
    list: { items: [{ number: 3, title: "Other request" }, next], hasMore: true } };
  await savePage(state.repo, page);
  const disk = storage.page;
  const { state: restored } = await start().restoreReview(record());
  assert.equal(restored.updatedAt, 200);
  assert.equal(restored.restoredOnly, false);
  assert.deepEqual([restored.page, restored.filter, restored.list.hasMore], [2, "closed", true]);
  assert.equal(restored.list.items[0].number, 3);
  assert.equal(restored.list.items[1].head.sha, next.head.sha);
  assert.equal(restored.pr.head.sha, headSha);
  assert.notEqual(restored.pr.title, next.title);
  assert.equal(storage.page, disk);
  await savePage(state.repo, { ...page, updatedAt: 300, mode: "branches", branchPage: 1,
    branches: { items: [{ name: "main", commit: { sha: headSha } }] } });
  const branchDisk = storage.page;
  const { state: synthetic } = await start().restoreReview(record());
  assert.equal(synthetic.mode, "pulls");
  assert.equal(synthetic.restoredOnly, true);
  assert.equal(storage.page, branchDisk);
});

test("default GitVerse profiles need no credential read and missing commits cannot trigger a fetch", async () => {
  const { record, data, reads, commands, app, restoreReview } = fixture("gitverse");
  delete data["git-accounts.changed"];
  const row = record();
  await restoreReview(row);
  assert.deepEqual(reads, ["/fake/git-hosts.json"]);
  assert.ok(commands[0][1].includes("merge-base"));
  app.missing = true;
  await assert.rejects(restoreReview(row), /commits/);
  assert.ok(commands.every(([cmd, args]) => cmd === "git" && args.includes("--no-lazy-fetch") && !args.includes("fetch")));
});

test("malformed records are rejected before reading any project or profile", async () => {
  const { record, validRecord, restoreReview, reads, commands, state } = fixture();
  const row = record();
  assert.ok(validRecord(row));
  for (const bad of [null, { ...row, number: 45 }, { ...row, revision: "" }, { ...row, headSha: "abc" },
    { ...row, spaceId: "" }, { ...row, context: { ...row.context, space: {} } }, { ...row, worktree: "relative" },
    { ...row, prefix: "PR" }, { ...row, diff_refs: { ...row.diff_refs, head_sha: baseSha } }]) {
    assert.equal(validRecord(bad), false);
    await assert.rejects(restoreReview(bad));
  }
  state.pr.head.ref = "other";
  assert.equal(record(), null);
  assert.deepEqual([reads, commands], [[], []]);
});

test("matching remotes in another checkout or on another machine do not share a review", async () => {
  const { record, data, restoreReview, commands } = fixture();
  const [origin] = data["git-reviews.origins"];
  for (const change of [{ on: "other" }, { cwd: "/duplicate/app" }]) {
    const row = record();
    Object.assign(row.context, change);
    data["git-reviews.origins"].push({ ...origin, key: JSON.stringify([row.context.on, row.context.cwd]) });
    await assert.rejects(restoreReview(row), /repository or Git account/);
  }
  assert.deepEqual(commands, []);
});

test("changed origins, account bindings and races cannot attach a review to another identity", async () => {
  for (const change of [
    f => f.data["git-accounts.changed"]++,
    f => f.data["git-reviews.origins"] = [],
    f => f.raw.parts[1] = "other",
    f => f.raw.remote = "upstream",
    f => f.accounts[0].slot = "other-slot",
    f => f.accounts[0].api = "https://other.example.org",
    f => f.accounts[0].username = "different",
  ]) {
    const f = fixture(), row = f.record();
    change(f);
    await assert.rejects(f.restoreReview(row));
    assert.equal(f.commands.length, 0);
  }
  for (const change of [f => f.data["git-accounts.changed"]++, f => f.raw.host = "other.example.org"]) {
    const f = fixture(), row = f.record();
    f.app.onGit = () => change(f);
    await assert.rejects(f.restoreReview(row));
    assert.equal(f.commands.length, 1);
  }
});
