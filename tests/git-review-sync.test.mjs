import test from "node:test";
import assert from "node:assert/strict";
import { syncRepository } from "../packages/gitverse/mods/gitverse/sync.js";

const repo = { owner: "team/sub", repo: "app" };
const info = { full_name: "Team/Sub/App" };
const state = { mode: "pulls", repo, info };
const valid = () => true;
const summary = number => ({ number, state: "open" });
const page = (numbers, hasMore = false) => ({ items: numbers.map(summary), hasMore });
const details = pr => ({ pr: { ...pr, title: "Fresh" }, discussion: { comments: [] } });

test("A refresh starts at open page one, reuses the selected page and reads each PR once with two workers", async () => {
  const calls = [], reads = [];
  const pages = [page([1, 2], true), page([2, 3], true), page([4])];
  const request = {
    info: assert.fail, files: assert.fail, listBranches: assert.fail,
    async pulls(filter, index) {
      calls.push([filter, index]);
      assert.equal(calls.length, index);
      return pages[index - 1];
    },
  };
  const oldCards = new Map([[2, { draft: "private draft" }]]);
  const previous = Object.freeze({ ...state, list: page([12]), cards: oldCards, page: 2, pr: summary(2) });
  let active = 0, peak = 0;
  async function read(pr) {
    reads.push(pr.number);
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setImmediate(resolve));
    active--;
    return { ...details(pr), draft: "unused" };
  }
  const result = await syncRepository(request, previous, read, valid);
  assert.deepEqual(calls, [["open", 1], ["open", 2], ["open", 3]]);
  assert.equal(peak, 2);
  assert.equal(reads[0], 2);
  assert.deepEqual(reads.sort(), [1, 2, 3, 4]);
  assert.deepEqual([...result.cards.keys()].sort(), [1, 2, 3, 4]);
  assert.deepEqual(result.cards.get(2), { ...details(summary(2)), ready: true });
  assert.equal(result.list, pages[1]);
  assert.deepEqual([...result.openPages.values()], pages);
  assert.equal(result.page, 2);
  assert.equal(result.filter, "open");
  assert.deepEqual(result.issues, []);
  assert.deepEqual(oldCards.get(2), { draft: "private draft" });
  assert.deepEqual(previous.list, page([12]));
});

test("Closed and Merged filters, saved cards and linked reviews never expand the refresh queue", async () => {
  for (const filter of ["closed", "merged"]) {
    const calls = [], reads = [];
    const prior = summary(1), archived = { number: 2, state: "closed" };
    const cards = new Map([prior, archived, summary(5)].map(pr => [pr.number, { pr, ready: true }]));
    const input = { ...state, filter, page: 3, pr: archived, cards, list: page([2, 3]),
      pullPages: new Map([["open/2", { filter: "open", list: page([4]) }]]) };
    const request = {
      async pulls(kind, index) {
        calls.push([kind, index]);
        return page([index === 1 ? 1 : 6], index === 1);
      },
    };
    const result = await syncRepository(request, input, (item, previous) => {
      reads.push(item.number);
      assert.notEqual(item, prior);
      assert.equal(previous, cards.get(item.number));
      return details(item);
    }, valid, undefined, undefined, { previous: cards });
    assert.deepEqual(calls, [["open", 1], ["open", 2]]);
    assert.equal(result.page, 1);
    assert.equal(result.filter, "open");
    assert.deepEqual(result.list, page([1], true));
    assert.deepEqual([...result.open.keys()], [1, 6]);
    assert.deepEqual([...result.cards.keys()], [1, 6]);
    assert.deepEqual(reads, [1, 6]);
    assert.deepEqual(result.issues, []);
  }
});

test("A previously selected request which disappeared from Open does not trigger a detail GET", async () => {
  const request = { pulls: async () => page([]), refreshPull: assert.fail };
  const result = await syncRepository(request, { ...state, pr: summary(2), list: page([2]) }, assert.fail, valid);
  assert.equal(result.open.size, 0);
  assert.equal(result.cards.size, 0);
  assert.deepEqual(result.list, page([]));
});

test("An archived row or a PR which closes during refresh stays out of all results", async () => {
  const calls = [];
  const request = {
    async pulls() {
      return { items: [summary(1), { ...summary(2), state: "closed" }, { ...summary(3), merged: true },
        summary(4), summary(5)] };
    },
  };
  const result = await syncRepository(request, { ...state, pr: summary(4) }, item => {
    calls.push(item.number);
    if (item.number === 4) return details({ ...item, state: "closed" });
    if (item.number === 5) return details({ ...item, merged: true });
    return details(item);
  }, valid);
  assert.deepEqual(calls, [4, 1, 5]);
  assert.deepEqual([...result.cards.keys()], [1]);
  assert.deepEqual([...result.open.keys()], [1]);
  assert.deepEqual(result.list.items, [summary(1)]);
  assert.equal(result.openPages.get(1), result.list);
});

test("Only fresh Open rows can trigger GitVerse reads and only quiet requests get two extra workers", async () => {
  const rows = [1, 2, 3, 4, 5, 6, 7, 8].map(number => ({ ...summary(number),
    comments: number <= 4 ? 1 : 0, review_comments: 0 }));
  const input = { ...state, pr: summary(9), list: page([9, 10, 11]) };
  const calls = [];
  let finish, active = 0, peak = 0;
  const listing = new Promise(resolve => { finish = resolve; });
  const request = { pulls: () => listing, refreshPull: async () => {} };
  const result = syncRepository(request, input, async item => {
    calls.push(item.number);
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setImmediate(resolve));
    active--;
    return details(item);
  }, valid);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, []);
  finish({ items: rows });
  const fresh = await result;
  assert.equal(peak, 4);
  assert.deepEqual(calls.slice(0, 4), [1, 2, 5, 6]);
  assert.deepEqual(calls.sort(), rows.map(row => row.number));
  assert.deepEqual(fresh.issues, []);
});

test("Account changes during a GitVerse read stop all workers and prevent publication", async () => {
  const items = [1, 2, 3, 4, 5, 6].map(number => ({ ...summary(number), comments: 0, review_comments: 0 }));
  const calls = [];
  let current = true, finish;
  const wait = new Promise(resolve => { finish = resolve; });
  const request = { pulls: async () => ({ items }), refreshPull: async () => {} };
  const run = syncRepository(request, state, async item => {
    calls.push(item.number);
    await wait;
    return details(item);
  }, () => current, assert.fail);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, [1, 2, 3, 4]);
  current = false;
  finish();
  await assert.rejects(run, /accounts changed/);
  assert.deepEqual(calls, [1, 2, 3, 4]);
});

test("Branch mode keeps the search and resolves the selection against the fresh page", async () => {
  const branches = { items: [{ name: "main" }, { name: "mine" }], hasMore: true };
  for (const selected of ["mine", "missing"]) {
    const calls = [];
    const request = {
      async pulls(...args) { calls.push(args); return page([1]); },
      async listBranches(...args) { calls.push(args); return branches; },
    };
    const input = { ...state, mode: "branches", branch: { name: selected }, branchPage: 4, query: "m" };
    const result = await syncRepository(request, input, details, valid);
    assert.deepEqual(calls, [["open", 1], [4, "m"]]);
    assert.equal(result.branches, branches);
    assert.equal(result.branch, branches.items[selected === "mine" ? 1 : 0]);
    assert.equal(result.cards.size, 1);
  }
});

test("Account changes or a wrong repository stop the refresh before further reads", async () => {
  for (const input of [{ mode: "pulls", repo }, { ...state, needsInfo: true }]) {
    let checks = 0;
    const request = { async info() { checks++; return info; }, async pulls() { return page([]); } };
    const result = await syncRepository(request, input, assert.fail, valid);
    assert.equal(result.info, info);
    assert.equal(checks, 1);
    request.info = async () => ({ full_name: "other/app" });
    request.pulls = assert.fail;
    await assert.rejects(syncRepository(request, input, assert.fail, valid), /different repository/);
  }
  let current = true;
  const request = { async pulls() { current = false; return page([1], true); } };
  await assert.rejects(syncRepository(request, state, assert.fail, () => current), /accounts changed/);
  request.pulls = async () => page([1, 2, 3]);
  current = true;
  const reads = [];
  await assert.rejects(syncRepository(request, state, pr => {
    reads.push(pr.number);
    current = false;
    return details(pr);
  }, () => current), /accounts changed/);
  assert.deepEqual(reads, [1]);
});

test("A warning or a secondary failure keeps successful cards and explains which PR failed", async () => {
  const request = { async pulls() { return page([1, 2, 3, 4]); } };
  const result = await syncRepository(request, { ...state, pr: summary(1) }, pr => {
    if (pr.number === 1) return { ...details(pr), warning: "Code comments unavailable" };
    if (pr.number === 2) throw new Error("No access");
    return details(pr.number === 3 ? summary(42) : pr);
  }, valid);
  assert.deepEqual([...result.cards.keys()].sort(), [1, 4]);
  assert.equal(result.issues.length, 3);
  for (const pattern of [/#1.*Code comments/, /#2.*No access/, /#3.*different request/])
    assert.ok(result.issues.some(issue => pattern.test(issue)));
});

test("A selected PR failure is reported after all other requests finish", async () => {
  const request = { async pulls() { return page([1, 2, 3]); } };
  const done = [], partial = [];
  await assert.rejects(syncRepository(request, { ...state, pr: summary(2) }, async pr => {
    if (pr.number === 2) throw new Error("Selected PR is inaccessible");
    await new Promise(resolve => setImmediate(resolve));
    done.push(pr.number);
    return details(pr);
  }, valid, data => partial.push(...data.cards.keys())), /Selected PR/);
  assert.deepEqual(done.sort(), [1, 3]);
  assert.deepEqual(partial.sort(), [1, 3]);
});

test("Pagination cycles and a later failed page terminate without losing earlier results", async () => {
  for (const repeat of [true, false]) {
    const calls = [];
    const request = { async pulls(filter, index) {
      calls.push(index);
      if (index === 3 && !repeat) throw new Error("Offline");
      return page([index === 2 ? 2 : 1], true);
    } };
    const result = await syncRepository(request, state, details, valid);
    assert.deepEqual(calls, [1, 2, 3]);
    assert.deepEqual([...result.cards.keys()].sort(), [1, 2]);
    assert.equal(result.open, null);
    assert.match(result.issues[0], repeat ? /repeated/ : /Offline/);
  }
});

test("A server that never ends pagination cannot keep refresh running indefinitely", async () => {
  const request = { async pulls(filter, index) {
    assert.ok(index <= 150);
    return page([index], true);
  } };
  const result = await syncRepository(request, state, details, valid);
  assert.equal(result.open, null);
  assert.equal(result.cards.size, 150);
  assert.deepEqual([...result.openPages.keys()], [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.match(result.issues[0], /150-page limit/);
});

test("A missing selected open page is requested exactly once even after the list shrinks", async () => {
  const calls = [], reads = [];
  const request = { async pulls(filter, index) {
    calls.push(index);
    if (index === 3) throw new Error("No such page");
    return page([1]);
  } };
  await assert.rejects(syncRepository(request, { ...state, page: 3 }, pr => {
    reads.push(pr.number);
    return details(pr);
  }, valid), /No such page/);
  assert.deepEqual(calls, [1, 3]);
  assert.deepEqual(reads, [1]);
});

test("Confirmed public GitVerse discussions can overlap discovery without publishing before it finishes", async () => {
  for (const gitverse of [true, false]) {
    let finish, published = false;
    const discovery = new Promise(resolve => { finish = resolve; });
    const request = { pulls: async () => page([1]), refreshPull: gitverse && (() => {}) };
    const reads = [];
    const result = syncRepository(request, state, row => {
      reads.push(row.number);
      return details(row);
    }, valid, assert.fail, undefined, { discovery }).then(data => { published = true; return data; });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(reads, gitverse ? [1] : []);
    assert.equal(published, false);
    finish();
    assert.equal((await result).cards.size, 1);
    assert.deepEqual(reads, [1]);
  }
});

test("Failed discovery drains in-flight GitVerse reads and blocks even partial updates", async () => {
  let fail, finish;
  const discovery = new Promise((_, reject) => { fail = reject; });
  const pending = new Promise(resolve => { finish = resolve; });
  const request = { pulls: async () => page([1, 2, 3]), refreshPull: async () => {} };
  const reads = [];
  const result = syncRepository(request, { ...state, pr: summary(1) }, async row => {
    reads.push(row.number);
    await pending;
    if (row.number === 1) throw new Error("Selected PR is inaccessible");
    return details(row);
  }, valid, assert.fail, undefined, { discovery });
  await new Promise(resolve => setImmediate(resolve));
  fail(new Error("Origin unavailable"));
  await new Promise(resolve => setImmediate(resolve));
  finish();
  await assert.rejects(result, /Origin unavailable/);
  assert.deepEqual(reads, [1, 2]);
});
