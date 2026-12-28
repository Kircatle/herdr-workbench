import test from "node:test";
import assert from "node:assert/strict";
import { functionsFrom } from "./mod-view.mjs";

const mod = new URL("../packages/gitverse/mods/gitverse/", import.meta.url);
const { oid } = functionsFrom(new URL("gitverse-diff.js", mod), {}, ["oid"]);
const { gitverseCommits } = functionsFrom(new URL("gitverse-commits.js", mod), { oid }, ["gitverseCommits"]);
const id = (n, width = 40) => n.toString(16).padStart(width, "0");
const date = "2026-12-25T05:31:01Z";
const pr = { number: 11, merged: true, base: { sha: id(6) }, head: { sha: id(5) } };

function commit(n, ...parents) {
  return {
    sha: id(n), parents: parents.map(i => ({ sha: id(i) })),
    commit: { author: { name: "Мария", email: "private@example.invalid", date }, message: "Commit " + n + "\n" },
    author: { login: "private" }, url: "https://example.invalid/private",
  };
}

test("GitVerse merged PR history starts at the saved head and follows both sides of a merge", async () => {
  const rows = [commit(1), commit(2, 1), commit(3, 2), commit(4, 2), commit(5, 3, 4)];
  // The author clock on the shared ancestor is ahead of both children.
  rows[1].commit.author.date = "2026-12-26T00:00:00Z";
  rows[2].commit.committer = { date: "2026-12-25T06:00:00Z" };
  rows[4].commit.message = "Merge\n\nПодробности\tand punctuation\n";
  const result = structuredClone(await gitverseCommits(async () => rows, pr));
  assert.deepEqual(result.map(c => c.sha), [5, 3, 4, 2, 1].map(n => id(n)));
  assert.deepEqual(result[0], { sha: id(5), parents: [id(3), id(4)], author: "Мария", date,
    message: "Merge\n\nПодробности\tand punctuation" });
  assert.deepEqual(result.at(-1).parents, []);
  assert.doesNotMatch(JSON.stringify(result), /private/);
});

test("GitVerse pages through the entire request before sorting and preserves the external parent", async () => {
  const first = Array.from({ length: 50 }, (_, i) => commit(i + 2, i + 1));
  const pages = [first, [commit(52, 51)]], calls = [];
  const rows = await gitverseCommits(async (...args) => {
    calls.push(args);
    return pages.shift();
  }, { ...pr, head: { sha: id(52) }, commits: 51 });
  assert.deepEqual(calls, [["GET", "/pulls/11/commits?per_page=50&page=1"],
    ["GET", "/pulls/11/commits?per_page=50&page=2"]]);
  assert.equal(rows.length, 51);
  assert.equal(rows[0].sha, id(52));
  assert.equal(rows.at(-1).parents[0], id(1));
});

test("GitVerse checks request numbers and full matching object IDs before making a request", async () => {
  let calls = 0;
  const request = async () => { calls++; };
  for (const invalid of [{ number: 0 }, { number: "11/commits" }, { head: { sha: "HEAD" } },
    { base: { sha: id(6, 64) } }, { diff_refs: { head_sha: id(7) } }, { commits: -1 }, { commits: 5001 }])
    await assert.rejects(gitverseCommits(request, { ...pr, ...invalid }));
  assert.equal(calls, 0);
  const row = { ...commit(5), sha: id(5, 64), parents: [{ sha: id(4, 64) }] };
  const [result] = await gitverseCommits(async () => [row],
    { ...pr, base: { sha: id(6, 64) }, head: { sha: id(5, 64) } });
  assert.equal(result.parents[0], id(4, 64));
});

test("GitVerse refuses incomplete, stale and disconnected lists without displaying response details", async () => {
  const head = commit(5, 4);
  for (const page of [null, { message: "private" }, [], [null], [commit(4)], [head, head],
    [commit(3), head], [commit(4, 5), head], [commit(4, 4), head], [commit(5, 5)],
    [{ ...head, sha: id(5).slice(0, 8) }], [{ ...head, parents: null }], [{ ...head, parents: [null] }],
    [{ ...head, parents: [{ sha: id(4, 64) }] }], [{ ...head, commit: { ...head.commit, message: null } }],
    [{ ...head, commit: { ...head.commit, committer: { date: "invalid" } } }],
    [{ ...head, commit: { ...head.commit, author: { name: "private", date: "invalid" } } }]])
    await assert.rejects(gitverseCommits(async () => page, pr), /incomplete or inconsistent/);
  for (const commits of [0, 2])
    await assert.rejects(gitverseCommits(async () => [head], { ...pr, commits }), /incomplete/);
  await assert.rejects(gitverseCommits(async () => { throw new Error("private"); }, pr),
    error => /GitVerse/.test(error.message) && !/private/.test(error.message));
  for (const empty of [{ commits: 0 }, { changed_files: 0 }])
    assert.equal((await gitverseCommits(async () => [], { ...pr, ...empty })).length, 0);
});

test("GitVerse rejects duplicate pages and enforces the 5,000 commit limit without a declared total", async () => {
  const rows = Array.from({ length: 5001 }, (_, i) => commit(i + 2, i + 1));
  let calls = 0;
  await assert.rejects(gitverseCommits(async () => { calls++; return rows.slice(0, 50); }, pr), /incomplete/);
  assert.equal(calls, 2);
  await assert.rejects(gitverseCommits(async () => rows.slice(0, 51), pr), /incomplete/);
  function read(count) {
    return gitverseCommits(async (_, path) => {
      const start = (Number(path.split("&page=")[1]) - 1) * 50;
      return rows.slice(start, Math.min(count, start + 50));
    }, { ...pr, head: { sha: id(count + 1) } });
  }
  assert.equal((await read(5000)).length, 5000);
  await assert.rejects(read(5001), /5,000/);
});
