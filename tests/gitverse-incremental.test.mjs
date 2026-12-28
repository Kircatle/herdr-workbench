import test from "node:test";
import assert from "node:assert/strict";
import { history } from "./gitverse-history-host.mjs";
import { functionsFrom } from "./mod-view.mjs";

const { thread } = functionsFrom(new URL("../packages/gitverse/mods/gitverse/review.js", import.meta.url),
  { ...history }, ["thread"]);
const pr = { number: 4, comments: 0, review_comments: 0 };
const first = "2026-12-28T09:58:00Z", last = "2026-12-28T10:00:00Z";
const push = (id, created_at) => ({ id, type: "pull_push", created_at,
  body: JSON.stringify({ commit_ids: [String(id).repeat(40)], is_force_push: false }) });
const earlier = push(1, first), latest = push(2, last);
const note = { id: 3, body: "Question", created_at: first, updated_at: first };
const activity = { id: 4, type: "review", review_id: 5, created_at: last };
const lookup = "/issues/4/timeline?per_page=2&page=1&since=2026-12-28T09%3A59%3A59Z";
const timeline = "/issues/4/timeline?per_page=50&page=1";
const reviews = "/pulls/4/reviews?limit=30&page=1", comments = "/issues/4/comments";

function fixture(active = false) {
  const calls = [];
  const data = {
    [timeline]: active ? [{ ...note, type: "comment" }, activity] : [latest, earlier],
    [lookup]: [latest],
    [comments]: active ? [note] : [],
    [reviews]: active ? [{ id: 5, state: "COMMENTED" }] : [],
  };
  async function request(method, path) {
    calls.push(path);
    assert.equal(method, "GET");
    if (data[path] instanceof Error) throw data[path];
    return structuredClone(data[path]);
  }
  const summary = active ? { ...pr, comments: 1, review_comments: 1 } : pr;
  return { calls, data, read: (previous, fresh = true) => thread(request, summary, 1, fresh, previous) };
}

test("A quiet repeat refresh checks only the newest event, retaining the existing push comparisons", async () => {
  const { calls, read } = fixture();
  const current = await read();
  assert.equal(current.updates.length, 1);
  assert.equal(await read(current), current);
  assert.deepEqual(calls.splice(0), [timeline, lookup]);
  await read({ ...current });
  assert.deepEqual(calls.splice(0), [timeline], "only a complete in-memory refresh can seed a probe");
  const ordinary = await read(current, false);
  await read(ordinary);
  assert.deepEqual(calls, [comments, reviews, timeline, timeline]);
});

test("A same-second approval, edited event, missing boundary or failed probe requires a full read", async () => {
  for (const result of [[latest, activity], [activity], [{ ...latest, body: "edited" }], [], null, new Error("offline")]) {
    const { calls, read, data } = fixture();
    const current = await read();
    data[lookup] = result;
    data[timeline].push(activity);
    data[reviews] = [{ id: 5, state: "APPROVED" }];
    const next = await read(current);
    assert.deepEqual(calls, [timeline, lookup, timeline, comments, reviews]);
    assert.equal(next.reviews.items[0].state, "APPROVED");
  }
});

test("An ambiguous last second or partial timeline cannot seed a probe", async () => {
  for (const rows of [[], [earlier, push(2, first)], [null], [{ id: 1, type: "pull_ref" }],
    [{ ...latest, body: "broken" }], new Error("offline")]) {
    const { calls, read, data } = fixture();
    data[timeline] = rows;
    const previous = await read();
    calls.length = 0;
    data[timeline] = [latest];
    assert.equal((await read(previous)).historyError, undefined);
    assert.deepEqual(calls, [timeline]);
  }
});

test("An unchanged comment can be reused while a review changes without any new event", async () => {
  const { calls, read, data } = fixture(true);
  const previous = await read();
  assert.deepEqual(calls.splice(0), [comments, reviews, timeline]);
  data[reviews][0].state = "APPROVED";
  const current = await read(previous);
  assert.equal(current.comments, previous.comments);
  assert.equal(current.reviews.items[0].state, "APPROVED");
  assert.deepEqual(calls, [reviews, timeline]);
});

test("Edits, deletions and failed checks never reuse stale discussion text", async () => {
  for (const rows of [[{ ...note, type: "comment", body: "Edited" }, activity],
    [{ ...note, type: "comment", updated_at: last }, activity], [activity], new Error("offline")]) {
    const { calls, read, data } = fixture(true);
    const previous = await read();
    data[timeline] = rows;
    data[comments] = [{ ...note, body: "New text" }];
    const current = await read(previous);
    assert.equal(current.comments[0].body, "New text");
    assert.equal(!!current.historyError, rows instanceof Error);
    assert.deepEqual(calls.slice(3), [reviews, timeline, comments]);
  }
});

test("Incomplete or inconsistent comments, reviews or activity cannot seed incremental checks", async () => {
  for (const mutate of [
    data => data[comments][0] = { ...note, id: 8 },
    data => data[reviews][0].id = 6,
    data => data[reviews] = Array.from({ length: 30 }, (_, id) => ({ id: id + 1 })),
    data => data[timeline] = [activity],
    data => data[timeline] = new Error("offline"),
  ]) {
    const { calls, read, data } = fixture(true);
    mutate(data);
    await read(await read());
    assert.deepEqual(calls.slice(3), [comments, reviews, timeline]);
  }
});
