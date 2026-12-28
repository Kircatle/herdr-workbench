import test from "node:test";
import assert from "node:assert/strict";
import {
  canDeleteBranch, createBranch, deleteBranch, getBranch, listBranches,
} from "../packages/gitverse/mods/gitverse/branches.js";

const topic = { name: "topic/№7#fix", commit: { sha: "ef".repeat(20) }, protected: false };
const main = { ...topic, name: "main" };

test("GitVerse branches page at 50 with an encoded search filter", async () => {
  const full = Array.from({ length: 50 }, (_, i) => ({ ...topic, name: "feature/" + i }));
  const calls = [];
  const request = async (...args) => {
    calls.push(args);
    return calls.length === 1 ? full : [topic];
  };
  assert.deepEqual(await listBranches(request), { items: full, hasMore: true });
  assert.deepEqual(await listBranches(request, 2, "topic/№7&x"), { items: [topic], hasMore: false });
  assert.deepEqual(calls, [
    ["GET", "/branches?page=1&per_page=50"],
    ["GET", "/branches?page=2&per_page=50&q=topic%2F%E2%84%967%26x"],
  ]);
  await assert.rejects(listBranches(assert.fail, 0), /page/);
  await assert.rejects(listBranches(async () => ({ error: "unavailable" })), /invalid branch list/);
});

test("GitVerse creates a remote head pinned to the selected commit, including protected sources", async () => {
  const calls = [];
  const request = async (...args) => calls.push(args);
  await createBranch(request, "feature/ревью", { ...main, protected: true });
  assert.deepEqual(calls, [
    ["POST", "/git/refs", { ref: "refs/heads/feature/ревью", sha: main.commit.sha }],
  ]);
  for (const name of ["", "HEAD", "refs/tags/v1", "-x", "/x", "x/", "x//y", "a..b", "a.lock/x", "a/.b",
    "x.", "a@{b", "a b", "a\nb", "a~b", "a^b", "a:b", "a?b", "a*b", "a[b", "a\\b"]) {
    await assert.rejects(createBranch(assert.fail, name, main), /valid branch name/);
  }
  await assert.rejects(createBranch(assert.fail, "feature", { commit: {} }), /source branch/);
});

test("GitVerse looks up an exact branch as one path component and deletes only under heads/", async () => {
  const calls = [];
  const request = async (...args) => {
    calls.push(args);
    if (args[0] === "GET") return topic;
  };
  assert.equal(canDeleteBranch(topic, "main"), true);
  await deleteBranch(request, topic, "main");
  assert.deepEqual(calls, [
    ["GET", "/branches/topic%2F%E2%84%967%23fix"],
    ["DELETE", "/git/refs/heads/topic/%E2%84%967%23fix"],
  ]);
  await assert.rejects(getBranch(async () => main, topic.name), /verify/);
});

test("GitVerse refuses to delete default, protected, stale or unverifiable branches", async () => {
  for (const branch of [main, { ...topic, protected: true }, { ...topic, protected: undefined },
    { ...topic, name: "../tags/v1" }, { ...topic, commit: null }]) {
    assert.equal(canDeleteBranch(branch, "main"), false);
    await assert.rejects(deleteBranch(assert.fail, branch, "main"), /Cannot delete/);
  }
  await assert.rejects(deleteBranch(assert.fail, topic, null), /Cannot delete/);
  for (const changed of [{ ...topic, protected: true }, { ...topic, commit: { sha: "ab".repeat(20) } }]) {
    const request = async method => {
      assert.equal(method, "GET");
      return changed;
    };
    await assert.rejects(deleteBranch(request, topic, "main"), /branch changed/);
  }
});
