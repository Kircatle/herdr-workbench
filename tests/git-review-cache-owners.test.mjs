import test from "node:test";
import assert from "node:assert/strict";
import { functionsFrom } from "./mod-view.mjs";
import { account, parseRemote, resolveRemote } from "../packages/gitverse/mods/gitverse/hosts.js";

const dir = new URL("../packages/gitverse/mods/gitverse/", import.meta.url);
const load = (file, host, names) => functionsFrom(new URL(file + ".js", dir), { ...host }, names);
const profile = account({ kind: "github", site: "https://code.test", slot: "test-slot", ssh: "corp" });
const space = (id, folder, machine = null) => ({ id, folder, machine, tabs: [{ id: id + "-tab" }] });

function fixture() {
  const state = { spaces: [], panes: [], machines: [{ name: null, layout: "ready" }],
    shared: { "git-reviews.origins": [], "git-accounts.changed": 1 } };
  const host = {
    resolveRemote, spaces: () => state.spaces, panes: () => state.panes, machines: () => state.machines,
    shared: key => structuredClone(state.shared[key]),
    ...load("branches", {}, ["validBranchName"]), ...load("review", {}, ["revision"]),
  };
  Object.assign(host, load("origins", host, ["cachedOrigin"]));
  Object.assign(host, load("review-restore", host, ["savedReviewTarget", "reviewRecord"]));
  const { cacheOwners } = load("cache-owners", host, ["cacheOwners"]);
  function origin(cwd, name, on = null) {
    const remote = { remote: "origin", ...parseRemote("git@corp:team/" + name + ".git") };
    state.shared["git-reviews.origins"].push({ key: JSON.stringify([on, cwd]), updatedAt: 1, remotes: [remote] });
    return resolveRemote(remote, [profile]);
  }
  return { state, origin, reviewRecord: host.reviewRecord, read: () => structuredClone(cacheOwners([profile])) };
}

test("live owners include inactive clones and exact folders in every tab, even without focus", () => {
  const { state, origin, read } = fixture();
  const repo = origin("/one", "app");
  origin("/two", "app");
  origin("/unused", "gone");
  const other = origin("/other", "utils");
  state.spaces = [space("a", "/one"), space("b", "/two"), space("c", "/one/nested"), space("d", "")];
  state.spaces[0].tabs.push({ id: "extra" });
  state.panes = [{ tab: "a-tab", cwd: "/one" }, { tab: "extra", cwd: "/other" }, { tab: "closed", cwd: "/unused" }];
  const { live, ready, owners } = read();
  assert.deepEqual(live.map(id => JSON.parse(id)), [["", "a"], ["", "b"], ["", "c"], ["", "d"]]);
  assert.deepEqual(ready, [""]);
  assert.deepEqual(owners, [
    { id: live[0], on: null, cwd: "/one", repo }, { id: live[1], on: null, cwd: "/two", repo },
    { id: live[0], on: null, cwd: "/other", repo: other },
  ]);
  state.spaces.shift();
  assert.deepEqual(read().owners, [owners[1]]);
  state.spaces.shift();
  assert.deepEqual(read().owners, []);
});

test("only ready machines allow pruning and SSH stand-ins and editors keep their layout owner's ID", () => {
  const { state, origin, read } = fixture();
  state.machines.push({ name: "build", layout: "ready" }, { name: "lost", layout: "unavailable" },
    { name: "boot", layout: "loading" });
  state.spaces = [space("a", "/stand/in/src"), space("a", "/app", "build"), space("editor", "/stand/in2")];
  state.shared["remote.folders"] = { "/stand": { machine: "build", root: "/outer" },
    "/stand/in": { machine: "build", root: "/app" } };
  state.panes = [{ pane: "file", mod: "files-code", tab: "editor-tab" }];
  state.shared["files-code.documents"] = { file: { on: "lost", root: "/root", diff: { cwd: "/doc" } } };
  const repo = origin("/app", "remote", "build"), doc = origin("/doc", "doc", "lost");
  origin("/app", "wrong");
  const { live, ready, owners } = read();
  assert.deepEqual(ready, ["", "build"]);
  assert.deepEqual(live.map(id => JSON.parse(id)), [["", "a"], ["build", "a"], ["", "editor"]]);
  assert.deepEqual(owners, [
    { id: live[0], on: "build", cwd: "/app", repo }, { id: live[1], on: "build", cwd: "/app", repo },
    { id: live[2], on: "lost", cwd: "/doc", repo: doc },
  ]);
});

test("a remaining PR space keeps its source repo only while the saved worktree and account still match", () => {
  const { state, origin, read, reviewRecord } = fixture();
  const repo = origin("/source", "app", "build");
  const pr = { number: 7, head: { ref: "topic", sha: "a".repeat(40) }, base: { ref: "main", sha: "b".repeat(40) } };
  const row = reviewRecord({ id: "review", context: { space: "source", on: "build", cwd: "/source" },
    worktree: "/review", repo: "team/app", number: 7, prefix: "PR", head: "topic", base: "main",
    headSha: pr.head.sha, updatedAt: 2 }, { repo, pr }, "pr");
  assert.ok(row);
  state.shared["git-reviews.spaces"] = [row];
  state.spaces = [space("pr", "/review/", "build")];
  const { live, owners } = read();
  assert.deepEqual(owners, [{ id: live[0], on: "build", cwd: "/source", repo }]);
  for (const stale of [space("pr", "/review"), space("pr", "/other", "build"), space("other", "/review", "build")]) {
    state.spaces = [stale];
    assert.deepEqual(read().owners, []);
  }
  state.spaces = [space("pr", "/review", "build")];
  state.shared["git-accounts.changed"]++;
  assert.deepEqual(read().owners, []);
});
