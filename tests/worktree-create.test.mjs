import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { events, functionsFrom } from "./mod-view.mjs";

const mod = new URL("../packages/spaces/mods/worktree-code/create.js", import.meta.url);
const ok = (stdout = "") => ({ stdout, stderr: "", code: 0 });

function dialog(options = {}, overrides = {}) {
  const { cx, settle } = events();
  cx.timer = { after(ms, fn) { fn(cx); } };
  cx.focus_handle = () => ({ focus() {} });
  const buttons = new Map(), calls = [], log = [], labels = [], handlers = {};
  function element() {
    let id;
    const node = new Proxy({
      id(name) { id = name; return node; },
      child(value) { if (typeof value === "string") labels.push(value); return node; },
      when(value, fn) { return value ? fn(node) : node; },
      on_click(fn) { buttons.set(id, () => fn({}, cx)); return node; },
    }, { get: (target, key) => target[key] ?? (() => node) });
    return node;
  }
  const { NewWorktree } = functionsFrom(mod, {
    InputState: { new({ value }) {
      return {
        on(key, fn) { handlers[key] = fn; }, value: () => value,
        set_value(next) { value = next; handlers.change({}, cx); },
        focus() { handlers.focus({}, cx); }, release() { log.push(["release"]); },
      };
    } },
    div: element, v_flex: element, h_flex: element, Input: { new: element }, theme: () => ({}),
    home: () => "/home/local", appHome: () => "/mock",
    spaces: () => [], panes: () => [],
    readTextFile: async file => { assert.equal(file, "/mock/settings.json"); return null; },
    run: (cmd, args) => log.push([cmd, structuredClone(args)]),
    notify: data => log.push(["warning", structuredClone(data)]),
    closeOverlay: id => log.push(["close", id]),
    openOverlay: props => log.push(["open", structuredClone(props)]),
    ...overrides,
    async exec(cmd, args, options) {
      calls.push(structuredClone({ cmd, args, options }));
      if (args[0] === "worktree") log.push(["add"]);
      if (overrides.exec) return overrides.exec(cmd, args, options);
      if (cmd === "sh") return ok("/home/dev");
      if (args[0] === "rev-parse") return ok(args[1] === "--show-toplevel" ? "/code/app\n" : "/code/app/.git\n");
      if (args[0] === "check-ref-format") return ok(args[2] + "\n");
      if (args[0] === "show-ref") return { code: 1 };
      if (args[0] === "worktree") return ok();
      assert.fail("Unexpected command " + cmd);
    },
    async setupWorktree(...args) {
      log.push(["setup", ...args]);
      return overrides.setupWorktree?.(...args) ?? "";
    },
  }, ["NewWorktree"]);
  const view = new NewWorktree({ overlay: 3, ...options }, cx);
  const draw = () => { buttons.clear(); labels.length = 0; view.render(cx); };
  const submit = branch => { if (branch != null) view.input.set_value(branch); handlers.submit({}, cx); };
  return { view, calls, log, settle, draw, submit, buttons, labels };
}

function project(t) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "worktree dialog ")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const folder = join(home, "app repo");
  mkdirSync(folder);
  const env = { PATH: process.env.PATH, HOME: home, TMPDIR: home, GIT_CONFIG_NOSYSTEM: "1", GIT_ALLOW_PROTOCOL: "",
    GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.invalid",
    GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.invalid" };
  const exec = (cmd, args, { cwd }) => {
    const { status, stdout, stderr } = spawnSync(cmd, args, { cwd, env, encoding: "utf8", timeout: 15000 });
    return { code: status, stdout, stderr };
  };
  const git = (...args) => {
    const result = exec("git", args, { cwd: folder });
    assert.equal(result.code, 0, result.stderr);
    return result.stdout.trim();
  };
  git("init", "-q", "-b", "main");
  git("commit", "--allow-empty", "-qm", "initial");
  git("switch", "-qc", "feature/a");
  git("commit", "--allow-empty", "-qm", "feature");
  git("switch", "-q", "main");
  return { folder, git, host: { exec, home: () => home }, root: join(home, ".herdr/worktrees/app repo") };
}

test("An existing branch is attached, and a new branch starts at the linked checkout's HEAD", async t => {
  const { folder, git, host, root } = project(t);
  const existing = dialog({ folder, branch: "feature/a" }, host);
  await existing.settle();
  assert.equal(existing.view.error, "");
  const linked = join(root, "feature-a");
  assert.equal(git("-C", linked, "branch", "--show-current"), "feature/a");
  const next = dialog({ folder: linked }, host);
  await next.settle();
  next.submit("  новый/проект  ");
  await next.settle();
  assert.equal(next.view.error, "");
  const path = join(root, "новый-проект");
  assert.equal(git("-C", path, "branch", "--show-current"), "новый/проект");
  assert.equal(git("-C", path, "rev-parse", "HEAD"), git("rev-parse", "feature/a"));
  assert.equal(git("branch", "--show-current"), "main");
  assert.deepEqual(next.log, [["add"], ["setup", linked, path, undefined],
    ["space.new", { folder: path, machine: "", tab: undefined, argv: undefined }], ["close", 3]]);
});

test("Invalid refs, previous checkout expansion and a refused add never run setup or launch a space", async t => {
  const { folder, host } = project(t);
  const app = dialog({ folder }, host);
  await app.settle();
  for (const branch of [" ", "-f", "--detach", "@{-1}", "two words", "feature/../other", "HEAD"]) {
    app.submit(branch);
    await app.settle();
    assert.match(app.view.error, /branch name/);
  }
  assert.deepEqual(app.log, []);
  app.submit("main");
  await app.settle();
  assert.match(app.view.error, /already/);
  assert.deepEqual(app.log, [["add"]]);
  app.submit("🌱");
  await app.settle();
  assert.equal(app.view.error, "");
  assert.match(app.log[2][2], /\/branch-[a-f0-9]{8}$/);
});

test("SSH uses the space's terminal and remote home, waits for setup and ignores repeated submissions", async () => {
  let finish, started;
  const gate = new Promise(resolve => { finish = resolve; });
  const pending = new Promise(resolve => { started = resolve; });
  const app = dialog({ space: 5, branch: "topic/a", tab: "shell", argv: ["dev", "arg"] }, {
    spaces: () => [{ id: 5, machine: "build", folder: "/old", tabs: [{ id: 7 }] }],
    panes: () => [{ tab: 1, cwd: "/elsewhere" }, { tab: 7, cwd: "/code/app/src" }],
    readTextFile: async () => JSON.stringify({ worktrees: { directory: "~/My trees/" } }),
    setupWorktree() { started(); return gate; },
  });
  app.submit();
  await pending;
  app.submit();
  app.draw();
  assert.equal(app.buttons.size, 0);
  const path = "/home/dev/My trees/app/topic-a";
  assert.deepEqual(app.log, [["add"], ["setup", "/code/app", path, "build"]]);
  assert.ok(app.calls.every(call => call.options.on === "build"));
  assert.equal(app.calls[1].options.cwd, "/code/app/src");
  assert.equal(app.calls.at(-1).options.cwd, "/code/app");
  assert.equal(app.calls.at(-1).options.timeout, 600_000);
  finish("Some files were skipped.");
  await app.settle();
  assert.deepEqual(app.log.slice(2), [["warning", { title: "Worktree setup", body: "Some files were skipped.", level: "warning" }],
    ["space.new", { folder: path, machine: "build", tab: "shell", argv: ["dev", "arg"] }], ["close", 3]]);
});

test("An explicit folder wins, settings open separately, and a setup exception still opens the space", async () => {
  const app = dialog({ folder: "/selected", machine: "build" }, {
    readTextFile: async () => JSON.stringify({ worktrees: { directory: "/worktrees" } }),
    setupWorktree() { throw new Error("private error"); },
  });
  await app.settle();
  app.draw();
  assert.ok(app.labels.includes("Worktree settings…"));
  app.buttons.get("worktree-settings")();
  assert.deepEqual(app.log.shift(), ["open", { mod: "worktree-code", kind: "dialog",
    width: 520, height: 560, props: { settings: true } }]);
  assert.equal(app.calls[1].options.cwd, "/selected");
  app.submit("topic");
  await app.settle();
  assert.deepEqual(app.log.map(row => row[0]), ["add", "setup", "warning", "space.new", "close"]);
  assert.equal(app.log[2][1].level, "warning");
  assert.doesNotMatch(app.log[2][1].body, /private error/);
  assert.equal(app.log[3][1].folder, "/worktrees/app/topic");
  assert.equal(app.log[3][1].machine, "build");
  app.view.dispose();
  app.view.dispose();
  assert.equal(app.log.filter(row => row[0] === "release").length, 1);
});

test("Invalid settings or a closed dialog prevent automatic creation", async () => {
  const app = dialog({ branch: "topic" }, { readTextFile: async () => '{"worktrees":{"directory":"relative"}}' });
  await app.settle();
  app.draw();
  assert.match(app.view.error, /absolute path/);
  assert.equal(app.calls.length, 0);
  const closed = dialog({ folder: "/project", branch: "topic" });
  closed.view.close();
  await closed.settle();
  assert.deepEqual(closed.log, [["close", 3]]);
});
