import test from "node:test";
import assert from "node:assert/strict";
import { events, functionsFrom } from "./mod-view.mjs";

const dir = new URL("../packages/editor/mods/files-code/", import.meta.url);
const mod = file => new URL(file + ".js", dir);

function fixture() {
  const { cx, settle } = events(), buttons = new Map(), calls = [], labels = [];
  const session = {
    worktree: "/pr", id: "rev", prefix: "PR", number: 7, repo: "team/project",
    env: "available", openEnv() {}, configureEnv(action) { calls.push(action); },
  };
  const app = { session, source: "\uFEFFEXAMPLE=test\r\n" };
  const current = () => app.session;
  function element() {
    let id;
    const obj = new Proxy({
      id(value) { id = value; return obj; },
      when(on, body) { return on ? body(obj) : obj; },
      child(label) { if (typeof label === "string") labels.push(label); return obj; },
      on_click(fn) { buttons.set(id, () => fn({}, cx)); return obj; },
    }, { get: (target, prop) => target[prop] ?? (() => obj) });
    return obj;
  }
  const { ReviewEnv } = functionsFrom(mod("review-env"), {
    ...functionsFrom(mod("edit"), {}, ["diskText", "editorText"]),
    [Symbol.for("herdr.git-reviews")]: { mode: current }, focused: () => ({ space: "s" }),
    theme: () => ({}), settings: () => ({}), div: element, h_flex: element, v_flex: element,
    Editor: { new: element }, EditorState: { new({ value }) { return {
      value: () => value, focus() {}, release() { app.released = true; },
      on(name, fn) { this[name] = fn; },
      type(text) { value = text; this.change({}, cx); },
    }; } },
    readReviewEnv: async target => { assert.equal(target, session); calls.push("read"); return app.source; },
    writeReviewEnv: async (target, text, expected) => {
      assert.equal(target, session);
      if (app.conflict) throw Object.assign(new Error("unsafe " + text), { code: "changed" });
      calls.push(["save", text, expected]);
    },
    setShared: assert.fail, localStorage: { setItem: assert.fail },
  }, ["ReviewEnv"]);
  const editor = new ReviewEnv({ overlay: 123, reviewEnv: "rev" }, cx);
  function draw() {
    buttons.clear();
    labels.length = 0;
    editor.render(cx);
  }
  return { editor, cx, settle, draw, session, app, buttons, calls, labels };
}

test("Worktree .env opens only after copying and saves only on request with original separators", async () => {
  const { editor, cx, settle, draw, session, app, buttons, calls } = fixture();
  draw();
  assert.deepEqual(calls, []);
  buttons.get("env-once")();
  assert.deepEqual(calls, ["once"]);
  session.env = "ready";
  draw(); draw();
  await settle();
  assert.deepEqual(calls, ["once", "read"]);
  assert.equal(editor.state.value(), "EXAMPLE=test\n");
  editor.state.type("EXAMPLE=changed\n");
  draw();
  assert.equal(calls.length, 2);
  buttons.get("env-save")();
  editor.save(cx);
  await settle();
  assert.deepEqual(calls.at(-1), ["save", "\uFEFFEXAMPLE=changed\r\n", app.source]);
  assert.equal(calls.length, 3);
  assert.equal(editor.dirty, false);
  editor.close();
  assert.equal(app.released, true);
  assert.equal(editor.raw, null);
});

test("A fast-forward defers .env reads and saves without discarding the active buffer", async () => {
  const { editor, cx, settle, draw, session, buttons, calls } = fixture();
  session.env = "ready";
  session.advancing = true;
  draw();
  await settle();
  assert.deepEqual(calls, []);
  session.advancing = false;
  draw();
  await settle();
  assert.deepEqual(calls, ["read"]);
  session.advancing = true;
  editor.state.type("LOCAL_OVERRIDE=test");
  draw();
  assert.equal(buttons.has("env-save"), false);
  editor.save(cx);
  await settle();
  assert.deepEqual(calls, ["read"]);
  session.version = 1;
  session.advancing = false;
  draw();
  assert.equal(editor.state.value(), "LOCAL_OVERRIDE=test");
  assert.equal(editor.dirty, true);
  buttons.get("env-save")();
  await settle();
  assert.equal(calls.at(-1)[0], "save");
});

test("Global settings are available in every .env state without copying or saving a draft", async () => {
  for (const env of ["available", "missing", "blocked", "failed", "ready"]) {
    const { session, editor, draw, settle, buttons, calls, labels, app } = fixture();
    session.env = env;
    draw();
    await settle();
    if (env === "ready") editor.state.type("UNSAVED=private");
    draw();
    assert.ok(labels.includes("Worktree settings…"));
    assert.equal(buttons.has("env-once"), env === "available");
    assert.equal(buttons.has("env-retry"), env !== "ready" && env !== "available");
    const settings = buttons.get("env-settings");
    settings();
    assert.deepEqual(calls, env === "ready" ? ["read", "settings"] : ["settings"]);
    if (env === "ready") assert.equal(editor.dirty, true);
    session.preparing = true;
    draw();
    assert.equal(buttons.has("env-settings"), false);
    app.session = null;
    settings();
    assert.equal(calls.filter(action => action === "settings").length, 1);
    editor.close();
  }
});

test("Review changes, replacement worktrees and stale commands cannot redirect the .env editor", async () => {
  for (const change of [
    ({ app }) => { app.session = null; },
    ({ app, session }) => { app.session = { ...session, id: "another" }; },
    ({ session }) => { session.worktree = "/other"; },
    ({ session }) => { session.openEnv = () => {}; },
    ({ session }) => { session.env = "blocked"; },
  ]) {
    const h = fixture();
    h.session.env = "ready";
    h.draw();
    await h.settle();
    h.editor.state.type("PR_ONLY=draft");
    h.draw();
    const save = h.buttons.get("env-save");
    change(h);
    save();
    await h.settle();
    assert.deepEqual(h.calls, ["read"]);
    h.editor.close();
  }
});

test("Conflicts leave changes in memory and keep file contents out of status labels", async () => {
  const { editor, cx, draw, app, session, labels, settle } = fixture();
  session.env = "ready";
  draw();
  await settle();
  editor.state.type("LOCAL_OVERRIDE=private");
  app.conflict = true;
  editor.save(cx);
  await settle();
  draw();
  assert.equal(editor.dirty, true);
  assert.match(labels.join(" "), /changed on disk/);
  assert.doesNotMatch(labels.join(" "), /LOCAL_OVERRIDE|private|EXAMPLE/);
});

test("A blocked .env has no copy or save action and cannot enter the editor", async () => {
  const { session, buttons, draw, calls, settle } = fixture();
  session.env = "blocked";
  draw();
  await settle();
  assert.deepEqual(calls, []);
  assert.equal(buttons.has("env-once"), false);
  assert.equal(buttons.has("env-save"), false);
  buttons.get("env-retry")();
  assert.deepEqual(calls, ["retry"]);
});
