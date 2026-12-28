import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { functionsFrom } from "./mod-view.mjs";

const layout = JSON.parse(readFileSync(new URL("../layouts/code-files.json", import.meta.url)));
const edit = new URL("../packages/editor/mods/files-code/edit.js", import.meta.url);

function editor({ mode, raw = "base", path = "note.md", on = null, draft, paused = false } = {}) {
  const events = {}, timers = new Set(), jobs = [], pending = [], writes = [], drafts = new Map();
  const prefs = { auto_save: mode }, app = { active: true, pane: "editor" };
  let now = 0, value, disk = raw;
  const timer = (ms, fn, repeat = false) => {
    const task = { due: now + ms, cancel: () => timers.delete(task), run() {
      if (repeat) this.due += ms;
      else this.cancel();
      fn(cx);
    }};
    timers.add(task);
    return task;
  };
  const cx = { notify() {}, spawn(fn) { jobs.push(fn(cx)); }, timer: { after: timer, every: (ms, fn) => timer(ms, fn, true) } };
  async function writeTextFile(file, next, expected) {
    writes.push({ file, next, expected });
    if (paused) await new Promise(resolve => pending.push(resolve));
    if (disk !== expected) throw Error("Changed on disk");
    disk = next;
  }
  const { FileEdit } = functionsFrom(edit, {
    commentStyle() {}, settings: () => ({}), layoutOptions: () => prefs, window: () => app, focused: () => app,
    EditorState: { new(options) {
      value = options.value;
      return { on(name, fn) { events[name] = fn; }, value: () => value, release() {} };
    } },
    localStorage: { getItem: key => drafts.get(key) ?? null, setItem: (key, data) => drafts.set(key, data), removeItem: key => drafts.delete(key) },
    writeTextFile,
    withInput: (data, send) => send(JSON.parse(data)),
    helperCall: ([action, machine, payload]) => {
      assert.equal(action, "send");
      assert.equal(machine, on);
      return writeTextFile(payload.path, payload.text, payload.expected);
    },
  }, ["FileEdit"]);
  const file = new FileEdit(path, on, raw, "draft", draft, () => {}, () => {});
  file.configureSave(cx);
  return {
    app, file, cx, writes, drafts, disk: () => disk,
    type(next) { value = next; events.change({}, cx); },
    change(next) { prefs.auto_save = next; file.configureSave(cx); },
    external(next) { disk = next; },
    blur() { events.blur({}, cx); },
    tick(ms) {
      const end = now + ms;
      for (;;) {
        const task = [...timers].sort((a, b) => a.due - b.due)[0];
        if (!task || task.due > end) break;
        now = task.due;
        task.run();
      }
      now = end;
    },
    async finish() { pending.shift()?.(); await jobs.shift(); },
  };
}

test("the layout defaults to saving on editor focus loss and exposes all four save choices", () => {
  const pref = layout.options.auto_save;
  assert.equal(pref.default, "on_focus_change");
  assert.deepEqual(pref.choices.map(choice => choice.value), ["after_delay", "on_focus_change", "on_window_change", "off"]);
});

test("Entering review mode shields an existing draft from manual saves, blur and pending timers", async () => {
  for (const mode of ["after_delay", "on_focus_change", "on_window_change", "off"]) {
    const h = editor({ mode });
    h.type("pending local edits");
    let review = true;
    h.file.readOnly = () => review;
    h.app.active = false;
    h.app.pane = "pr";
    h.blur();
    h.tick(1500);
    h.file.save(h.cx);
    assert.deepEqual(h.writes, []);
    assert.equal(h.file.dirty, true);
    review = false;
    h.file.save(h.cx);
    await h.finish();
    assert.equal(h.disk(), "pending local edits");
  }
});

test("Markdown and source edits debounce into a single guarded save with original line endings", async () => {
  for (const [path, on] of [["note.md", null], ["main.py", null], ["app.ts", "remote"]]) {
    const raw = "\uFEFFfirst\r\nsecond\r\n";
    const h = editor({ path, on, raw, mode: "after_delay" });
    h.type("changed");
    h.tick(900);
    h.type("first\nlast\n");
    h.tick(999);
    assert.equal(h.writes.length, 0);
    h.tick(1);
    await h.finish();
    assert.deepEqual(h.writes, [{ file: path, next: "\uFEFFfirst\r\nlast\r\n", expected: raw }]);
    assert.equal(h.file.dirty, false);
    assert.equal(h.file.notice, "");
  }
});

test("Off cancels a pending timer, manual Save still works and the setting applies to open files", async () => {
  const h = editor({ mode: "after_delay" });
  h.type("first");
  h.change("off");
  h.tick(2000);
  h.blur();
  assert.equal(h.disk(), "base");
  h.file.save(h.cx);
  await h.finish();
  assert.equal(h.disk(), "first");
  h.type("second");
  h.change("after_delay");
  h.tick(1000);
  await h.finish();
  assert.equal(h.disk(), "second");
  h.type("third");
  h.file.save(h.cx);
  await h.finish();
  h.tick(2000);
  assert.equal(h.writes.length, 3);
});

test("focus and window modes only write on their respective events", async () => {
  const h = editor();
  assert.equal(h.file.autoSave, layout.options.auto_save.default);
  h.type("a");
  h.tick(3000);
  assert.equal(h.writes.length, 0);
  h.blur();
  await h.finish();
  h.change("on_window_change");
  h.type("b");
  h.blur();
  h.app.pane = "terminal";
  h.tick(3000);
  assert.equal(h.disk(), "a");
  h.app.active = false;
  h.tick(300);
  await h.finish();
  assert.equal(h.disk(), "b");
  assert.equal(h.writes.length, 2);
});

test("switching panes without an input blur saves once by default, even in a background window", async () => {
  for (const active of [true, false]) {
    const h = editor();
    h.app.active = active;
    h.type("edited");
    h.tick(2000);
    assert.equal(h.writes.length, 0);
    h.app.pane = "other";
    h.tick(300);
    await h.finish();
    h.blur();
    h.tick(2000);
    assert.equal(h.disk(), "edited");
    assert.equal(h.writes.length, 1);
  }
});

test("an overlapping edit or undo during a slow save is serialized against the newly saved base", async () => {
  for (const next of ["second", "base"]) {
    const h = editor({ mode: "after_delay", paused: true });
    h.type("first");
    h.tick(1000);
    h.type(next);
    h.tick(1100);
    assert.equal(h.writes.length, 1);
    await h.finish();
    assert.equal(h.writes.length, 2);
    assert.equal(h.writes[1].expected, "first");
    await h.finish();
    assert.equal(h.disk(), next);
    assert.equal(h.file.dirty, false);
  }
});

test("disk conflicts stop autosave and leave the latest draft recoverable", async () => {
  const h = editor();
  h.type("local");
  h.external("external");
  h.blur();
  await h.finish();
  assert.ok(h.file.dirty && h.file.error);
  assert.match(h.file.notice, /Changed on disk/);
  h.type("updated");
  h.blur();
  h.tick(3000);
  assert.equal(h.writes.length, 1);
  h.file.release(true);
  assert.equal(JSON.parse(h.drafts.get("draft")).value, "updated");
  assert.equal(h.disk(), "external");
});

test("a restored draft, undo before the deadline, discard and closing never start a delayed write", () => {
  const h = editor({ mode: "after_delay", draft: { value: "unsaved", raw: "base" } });
  h.tick(5000);
  h.type("edit");
  h.type("base");
  h.tick(1100);
  h.type("last edit");
  h.file.confirmDiscard = true;
  h.tick(1100);
  h.file.confirmDiscard = false;
  h.type("close");
  h.file.release(true);
  h.tick(5000);
  assert.equal(h.writes.length, 0);
  assert.equal(JSON.parse(h.drafts.get("draft")).value, "close");
});
