import assert from "node:assert/strict";
import test from "node:test";
import { history } from "./gitverse-history-host.mjs";

const { gitverseTimeline, sinceReview } = history;
const sha = n => n.toString(16).padStart(40, "0");
const at = "2026-12-28T13:51:30Z";
const event = (id, ids, force = false) => ({
  id, type: "pull_push", user: { login: "reviewer" }, created_at: at,
  body: JSON.stringify({ commit_ids: ids.map(sha), is_force_push: force }),
});

test("GitVerse push updates use the last commit of each push, and the exact previous tip for a rewrite", async () => {
  const data = [event(1, [1, 2]), event(2, [3, 4, 5]), event(3, [6]), event(4, [7]),
    event(5, [99, 7], true), event(6, [8])];
  data.splice(1, 0, { ...event(15, [21]), type: "comment" });
  const result = await gitverseTimeline(async (method, path) => {
    assert.equal(method, "GET");
    assert.equal(path, "/issues/11/timeline?per_page=50&page=1");
    return data.reverse();
  }, 11);
  assert.deepEqual(structuredClone(result), [
    { from: sha(7), to: sha(8), author: "reviewer", at, added: 1 },
    { from: sha(99), to: sha(7), author: "reviewer", at, force: true },
    { from: sha(5), to: sha(6), author: "reviewer", at, added: 1 },
    { from: sha(2), to: sha(5), author: "reviewer", at, added: 3 },
  ]);
});

test("GitVerse pairs pushes across page boundaries and bounds the saved history", async () => {
  const rows = Array.from({ length: 50 }, (_, i) => event(i + 1, [i + 1]));
  const pages = [rows, [rows.at(-1), event(51, [71, 51], true), event(52, [51])]];
  const result = await gitverseTimeline(async (method, path) => {
    assert.equal(path, "/issues/7/timeline?per_page=50&page=" + (3 - pages.length));
    return pages.shift();
  }, 7);
  assert.equal(result.length, 32);
  assert.equal(result[0].from, sha(71));
  assert.equal(result[0].to, sha(51));
  assert.equal(result[1].from, sha(49));
  assert.equal(result[1].to, sha(50));
  await assert.rejects(gitverseTimeline(async () => rows, 7), /Incomplete/);
  assert.equal((await gitverseTimeline(async () => [event(1, [1, 2])], 7)).length, 0);
});

test("Bad GitVerse events never turn arbitrary comments or an unknown push into a comparison", async () => {
  await assert.rejects(gitverseTimeline(assert.fail, "1/2"), /Invalid/);
  await assert.rejects(gitverseTimeline(async () => [null], 1), /Invalid/);
  await assert.rejects(gitverseTimeline(async () => [{ ...event(1, [1]), created_at: "bad" }], 1), /Invalid/);
  for (const body of ["not JSON", "null", JSON.stringify({commit_ids: ["--options", sha(3)], is_force_push: true}),
    event(1, [4, 5, 6], true).body, event(1, []).body]) {
    const rows = [event(1, [1]), { ...event(2, [2]), body }, event(3, [3])];
    assert.equal((await gitverseTimeline(async () => rows, 1)).length, 0);
  }
});

test("Only a published GitVerse review of a different revision gets a since-review comparison", () => {
  const pr = { head: { sha: sha(3) } };
  const row = { state: "REQUEST_CHANGES", commit_id: sha(2), submitted_at: at, stale: true };
  assert.deepEqual({ ...sinceReview(pr, row) }, { kind: "review", from: sha(2), to: sha(3) });
  for (const override of [{ state: "PENDING" }, { state: undefined }, { submitted_at: undefined },
    { commit_id: sha(3) }, { commit_id: "--all" }, { commit_id: "f".repeat(64) }])
    assert.equal(sinceReview(pr, { ...row, ...override }), undefined);
});
