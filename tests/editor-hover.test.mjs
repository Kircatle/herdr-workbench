import { test } from "node:test";
import assert from "node:assert/strict";
import { functionsFrom } from "./mod-view.mjs";

const url = new URL("../packages/editor/mods/files-code/preview.js", import.meta.url);

function editor(above = false) {
  const timers = new Set(), zoom = 0.8;
  const cx = {
    notify() {}, spawn(fn) { this.job = fn(cx); },
    timer: { after(ms, fn) {
      const task = { ms, cancel: () => timers.delete(task), run() { task.cancel(); fn(cx); } };
      timers.add(task);
      return task;
    } },
  };
  const scroll = { x: 10, y: 20 };
  const { SourcePreview } = functionsFrom(url, {
    canResolve: () => true, settings: () => ({ zoom }),
    definition: service => service.query(), hoverBlocks: info => [info],
    ScrollHandle: { new: () => ({ offset: () => scroll }) },
  }, ["SourcePreview"]);
  const preview = new SourcePreview({ file: "example.py", languageReady: true, edit: {} }, "\n\n\nfirst(second, third)");
  Object.assign(preview, { zoom, cell: 10, rowHeight: 20, gutter: 30, viewSize: { width: 400, height: 200 } });
  preview.tokens[3] = [[0, 5, "function", true], [6, 12, "name", true], [14, 19, "name", true]];
  for (const [start] of preview.tokens[3]) preview.cache.set("3/" + start, [{}]);
  preview.pointerMove({ local_position: { x: 40 * zoom, y: 70 * zoom } }, cx);
  const [open] = timers;
  assert.equal(open.ms, 280);
  open.run();
  const card = preview.card;
  card.box = { x: 20, width: 240, height: 100, edge: above ? 40 : 60, above };
  card.measuredHeight = 30;
  const move = (x, y) => preview.trackCard({ local_position: { x: x * zoom, y: y * zoom } }, cx);
  return { preview, card, timers, move, cx };
}

test("leaving the symbol and documentation dismisses immediately, including outside the pane", () => {
  for (const [x, y] of [[320, 50], [40, 100], [-5, 50], [40, 20]]) {
    const { preview, move, timers } = editor();
    move(x, y);
    assert.equal(preview.card, null);
    assert.equal(preview.hot, null);
    assert.equal(timers.size, 0);
  }
});

test("crossing a neighbour into documentation above or below the line cancels dismissal", () => {
  for (const above of [false, true]) {
    const { preview, card, timers, move } = editor(above);
    move(90, 50);
    assert.equal(timers.size, 1);
    move(110, above ? 25 : 75);
    assert.equal(timers.size, 0);
    move(90, 50);
    move(40, 50);
    assert.equal(timers.size, 0);
    assert.equal(preview.card, card);
  }
});

test("motion along the line cannot extend the grace period or open a stale symbol", () => {
  const { preview, timers, move } = editor();
  move(90, 50);
  const [exit] = timers;
  assert.ok(exit.ms > 0 && exit.ms <= 100);
  move(155, 50);
  move(175, 50);
  assert.deepEqual([...timers], [exit]);
  exit.run();
  assert.equal(preview.card, null);
  assert.equal(preview.hot.key, "3/14");
  const [open] = timers;
  assert.equal(open.ms, 280);
  open.run();
  assert.equal(preview.card.key, "3/14");
});

test("dismissal cancels a pending crossing and late documentation cannot reopen it", async () => {
  const { preview, move, timers, cx } = editor();
  move(90, 50);
  preview.dismiss(cx);
  assert.equal(timers.size, 0);
  let reply;
  preview.cache.clear();
  preview.service = { query: () => new Promise(resolve => { reply = resolve; }) };
  preview.hover({ row: 3, offset: 7 }, cx);
  const [open] = timers;
  open.run();
  preview.hover(null, cx);
  reply({ signature: "second" });
  await cx.job;
  assert.equal(preview.cache.get("3/6")[0].signature, "second");
  assert.equal(preview.card, null);
});

test("moving below the final line cancels a pending hover instead of hitting the last symbol", () => {
  const { preview, move, timers, cx } = editor();
  move(320, 50);
  const point = y => preview.pointerMove({ local_position: { x: 40 * preview.zoom, y: y * preview.zoom } }, cx);
  point(70);
  assert.equal(timers.size, 1);
  point(82);
  assert.equal(preview.hot, null);
  assert.equal(timers.size, 0);
});
