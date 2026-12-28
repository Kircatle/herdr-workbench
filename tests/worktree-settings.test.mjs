import test from "node:test";
import assert from "node:assert/strict";
import { events, functionsFrom } from "./mod-view.mjs";

const dir = new URL("../packages/spaces/mods/worktree-code/", import.meta.url);
const key = "worktree-code.rules";
const defaults = { copy: [".env"], link: [".venv", "venv"] };
const empty = { copy: [], link: [] };

function config(value) {
  const state = { value, writes: [] };
  const shared = name => { assert.equal(name, key); return state.value; };
  const setShared = (name, next) => {
    assert.equal(name, key);
    if (state.fail) throw new Error("internal error");
    state.value = structuredClone(next);
    state.writes.push(state.value);
  };
  const rules = functionsFrom(new URL("rules.js", dir), { shared },
    ["checkedRules", "defaultRules", "rulesKey", "rules"]);
  return { state, shared, setShared, ...rules, read: () => structuredClone(rules.rules()) };
}

test("Only missing settings enable the default copy and links, explicit empty lists stay off", () => {
  const { state, read, rules } = config();
  assert.deepEqual(read(), defaults);
  rules().link.push("extra");
  state.value = null;
  assert.deepEqual(read(), defaults);
  for (const value of [empty, { copy: ["config/dev env"], link: [] }, { copy: [], link: ["my tools/venv"] }]) {
    state.value = value;
    assert.deepEqual(read(), value);
    rules().copy.push("ignored");
    assert.ok(!state.value.copy.includes("ignored"));
  }
  assert.deepEqual(state.writes, []);
});

test("Malformed, unsafe or overlapping saved paths disable both lists", () => {
  const { state, read } = config();
  const invalid = [false, [], "invalid", {}, { link: [] }, { copy: [".env"] }, { ...defaults, other: true },
    { copy: ".env", link: [] }, { copy: [], link: [{}] }, { copy: ["a", "a"], link: [] },
    { copy: ["venv"], link: ["VENV"] }, { copy: ["one/file"], link: ["one"] },
    { copy: ["a"], link: ["A/link"] }, { copy: [], link: ["pkg/tree", "pkg"] },
    { copy: ["café/notes"], link: ["cafe\u0301"] }, { copy: ["Straße"], link: ["STRASSE"] }];
  for (const path of ["", " ", "/var/tmp", "C:/project", "C:relative", "~/project", "..", ".", "docs/../key", "./file",
    "../out", "a\\b", "\\\\server\\path", ".git", "dir/.GIT/config", "a//b", "dir/", "dir/ filename", " leading",
    "trailing ", "null\0byte", "new\nline", "carriage\rreturn", "tab\there", "delete\x7f"]) {
    invalid.push({ copy: [path], link: ["safe"] }, { copy: [".env"], link: [path] });
  }
  for (const path of [".env", ".ENV", "sub/.env", ".env/config"]) invalid.push({ copy: ["safe"], link: [path] });
  for (state.value of invalid) assert.deepEqual(read(), empty, JSON.stringify(state.value));
  state.value = { copy: [".env", "sub/.env", "app config/app.yml"], link: [".env.sample", "app config/tools"] };
  assert.deepEqual(read(), state.value);
});

test("The path count and serialized size limits apply to both lists together", () => {
  const { state, read } = config({ copy: Array.from({ length: 63 }, (_, i) => "file " + i), link: ["tools"] });
  assert.deepEqual(read(), state.value);
  state.value.link.push("more");
  assert.deepEqual(read(), empty);
  const overhead = JSON.stringify({ copy: [""], link: ["tools"] }).length;
  state.value = { copy: ["x".repeat(8192 - overhead)], link: ["tools"] };
  assert.deepEqual(read(), state.value);
  state.value.copy[0] += "a";
  assert.deepEqual(read(), empty);
});

function mount(host, options = { sidebar: true }) {
  const { cx } = events();
  const buttons = new Map(), text = [], closed = [], inputs = [];
  let keydown;
  cx.stop_propagation = () => {};
  function element() {
    let id;
    const el = new Proxy({
      id(value) { id = value; return el; },
      child(item) { if (typeof item === "string") text.push(item); return el; },
      when(condition, fn) { return condition ? fn(el) : el; },
      on_click(fn) { buttons.set(id, () => fn({}, cx)); return el; },
      on_key_down(fn) { keydown = event => fn(event, cx); return el; },
    }, { get: (obj, name) => obj[name] ?? (() => el) });
    return el;
  }
  const { WorktreeSettings } = functionsFrom(new URL("settings.js", dir), {
    ...host, div: element, h_flex: element, v_flex: element, theme: () => ({}),
    closeOverlay: id => closed.push(id), run: assert.fail, Textarea: { new: element },
    TextareaState: { new: () => {
      const input = {
        value() { assert.ok(!this.released); return this.text; },
        set_value(value) { assert.ok(!this.released); this.text = value; this.change?.({}, cx); },
        on(event, handler) { this[event] = handler; },
        release() { assert.ok(!this.released); this.released = true; },
      };
      inputs.push(input);
      return input;
    } },
  }, ["WorktreeSettings"]);
  const view = new WorktreeSettings(options, cx);
  function render() {
    buttons.clear();
    text.length = 0;
    view.render(cx);
    return text.join("\n");
  }
  render();
  return { view, render, buttons, closed, inputs, key: event => keydown(event),
    click: action => buttons.get("worktree-" + action)() };
}

test("The sidebar saves one relative path per line and reset only previews the defaults", () => {
  const host = config();
  const { render, inputs: [copy, link], click, closed, buttons } = mount(host);
  const panel = render();
  assert.match(panel, /Worktree settings/);
  assert.match(panel, /PR and MR/);
  assert.match(panel, /secrets/);
  assert.match(panel, /originals through links/);
  assert.ok(!buttons.has("worktree-close"));
  assert.equal(copy.value(), ".env");
  assert.equal(link.value(), ".venv\nvenv");
  assert.deepEqual(host.state.writes, []);
  copy.set_value("config/local env\r\n\r\napp settings/theme.yaml\n");
  link.set_value("");
  click("save");
  assert.deepEqual(host.read(), { copy: ["config/local env", "app settings/theme.yaml"], link: [] });
  assert.match(render(), /Saved/);
  copy.set_value("");
  link.set_value("tools/virtual env");
  click("save");
  assert.deepEqual(host.read(), { copy: [], link: ["tools/virtual env"] });
  link.set_value("\n \n");
  click("save");
  assert.deepEqual(host.read(), empty);
  click("defaults");
  assert.deepEqual(host.read(), empty);
  assert.equal(copy.value(), ".env");
  assert.equal(link.value(), ".venv\nvenv");
  click("save");
  assert.deepEqual(host.read(), defaults);
  assert.deepEqual(closed, []);
});

test("An invalid or failed save keeps drafts without changing persisted rules", () => {
  const host = config({ copy: [".git"], link: [] });
  const { render, click, inputs: [copy, link] } = mount(host);
  assert.match(render(), /Invalid saved rules/);
  assert.equal(copy.value(), "");
  assert.equal(link.value(), "");
  for (const [first, second, error] of [["", ".ENV", /independent/], ["../folder", "", /cannot include/],
    ["config", "config/tools", /overlaps/], ["cache", "cache", /repeats/]]) {
    copy.set_value(first);
    link.set_value(second);
    click("save");
    assert.match(render(), error);
    assert.equal(copy.value(), first);
    assert.equal(link.value(), second);
    assert.deepEqual(host.read(), empty);
  }
  host.state.fail = true;
  link.set_value("tools");
  click("save");
  assert.match(render(), /Could not save/);
  assert.deepEqual(host.state.writes, []);
  host.state.fail = false;
  click("save");
  assert.deepEqual(host.read(), { copy: ["cache"], link: ["tools"] });
});

test("A second settings view detects newer rules and releases both native inputs on close", () => {
  const host = config();
  const sidebar = mount(host), dialog = mount(host, { overlay: "settings" });
  const stale = sidebar.buttons.get("worktree-save");
  dialog.inputs[0].set_value("");
  dialog.key({ key: "s", modifiers: { platform: true } });
  assert.deepEqual(dialog.closed, ["settings"]);
  assert.deepEqual(host.read(), { copy: [], link: [".venv", "venv"] });
  stale();
  assert.equal(host.state.writes.length, 1);
  assert.match(sidebar.render(), /changed elsewhere/);
  assert.ok(!sidebar.buttons.has("worktree-save"));
  sidebar.click("reload");
  assert.equal(sidebar.inputs[0].value(), "");
  sidebar.render();
  assert.ok(sidebar.buttons.has("worktree-save"));
  const cancelled = mount(host, { overlay: "cancelled" });
  cancelled.inputs[0].set_value("private");
  cancelled.key({ key: "escape", modifiers: {} });
  assert.deepEqual(cancelled.closed, ["cancelled"]);
  for (const instance of [dialog, sidebar, cancelled]) {
    instance.view.close();
    instance.view.close();
    assert.ok(instance.inputs.every(input => input.released));
    instance.click("save");
  }
  assert.equal(host.state.writes.length, 1);
});
