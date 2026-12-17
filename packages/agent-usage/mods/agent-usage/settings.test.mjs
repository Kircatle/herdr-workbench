// Modified for Herdr Workbench. See NOTICE.txt.
import * as mode from "./usage-mode.js";
import test from "node:test";
import assert from "node:assert/strict";
import { events, view, functionsFrom } from "../../../../tests/mod-view.mjs";
import * as rules from "./model-rules.js";
import * as registry from "./usage-agents.js";
import * as giga from "./gigacode-prices.js";
import { RANGES } from "./reduce.js";
import { quotaPrefs, collectionKey } from "./subscriptions.js";

const moduleOf = name => new URL(name + ".js", import.meta.url);
const plain = x => JSON.parse(JSON.stringify(x));

function host(state) {
  const clicks = new Map(), rows = new Map();
  function element() {
    let id;
    const node = new Proxy({}, { get: (_, method) => (a, b) => {
      if (method === "id") id = a;
      if (method === "on_click") clicks.set(id, a);
      if (method === "when" && a) b(node);
      return node;
    } });
    return node;
  }
  const InputState = {
    new({ value }) {
      return { value: () => value, set_value: v => { value = v; }, focus() {},
        on(event, handler) { this[event] = handler; } };
    },
  };
  return {
    ...mode, ...rules, ...registry, HOUR_MS: 3600000, AGENT_LIST: registry.AGENTS, seenList: rules.seen, InputState, rows, clicks,
    shared: key => state[key], setShared: (key, value) => { state[key] = value; },
    v_flex: element, h_flex: element, div: element, svg: element, input: element, section: element,
    segmented: element, caption: element, agentIcon: element,
    button: (_t, id, label, action) => { clicks.set(id, action); return element(); },
    toggle: (_t, id, label, on, click) => ({ id, label, on, click }),
    row: (_t, name, detail, control) => { rows.set(name, { detail, control }); return element(); },
  };
}

test("Collection toggles local and remote scans with the existing keys, independently of online permissions", () => {
  const state = { [registry.COPILOT_QUOTA_NETWORK]: true, [registry.COLLECT_DEVCONTAINERS]: false };
  const h = host(state);
  const { collectionSettings } = functionsFrom(moduleOf("settings-collection"), h, ["collectionSettings"]);
  collectionSettings({});
  const { detail, control } = h.rows.get("OpenCode");
  assert.equal(detail, "~/.local/share/opencode. Usage only, no limit.");
  assert.equal(control.on, true);
  assert.equal(h.rows.get("Collect devcontainer usage").control.on, false);
  h.rows.get("Collect devcontainer usage").control.click();
  control.click();
  collectionSettings({});
  assert.equal(h.rows.get("OpenCode").control.label, "Read OpenCode");
  assert.equal(h.rows.get("Codex").control.on, true);
  assert.deepEqual(state, { "agent-usage.opencode": false, "agent-usage.collectDevcontainers": true,
    "agent-usage.copilotQuotaNetwork": true });
});

test("model choices, pattern prices, validation and removal use the original keys", () => {
  const state = { [rules.RULES]: { "Qwen*": "other" }, [rules.PRICES]: { "qwen*": { in: 1, out: 2 } } };
  const h = host(state), { cx } = events();
  const models = view(moduleOf("settings-models"), h);
  models.init();
  models.setRule("qwen*", "agent");
  assert.deepEqual(plain(state[rules.RULES]), { "qwen*": "agent" });
  models.pattern.set_value("***");
  models.pattern.submit({}, cx);
  assert.match(models.usageError, /pattern/);
  models.pattern.set_value("Local-*");
  models.pattern.submit({}, cx);
  assert.equal(state[rules.RULES]["Local-*"], "other");
  models.render({});
  h.clicks.get("pattern-local-*-price")(cx);
  models.price.in.set_value("$1,5");
  models.price.out.set_value("-1");
  models.price.out.submit({}, cx);
  assert.match(models.usageError, /output/);
  assert.equal(state[rules.PRICES]["Local-*"], undefined);
  models.price.out.set_value("0");
  models.price.cached.set_value("0.5");
  models.price.out.submit({}, cx);
  assert.deepEqual(plain(state[rules.PRICES]["Local-*"]), { in: 1.5, cached: 0.5, out: 0 });
  models.render({});
  h.clicks.get("pattern-local-*-remove")(cx);
  assert.deepEqual(plain(state[rules.PRICES]), { "qwen*": { in: 1, out: 2 } });
  assert.deepEqual(plain(state[rules.RULES]), { "qwen*": "agent" });
});

test("GigaCode setup edits and resets prices, suggests unpriced models and saves the independent sidebar period", () => {
  const state = { "agent-usage.limits": { gigaModels: ["CodeChat", "qwen3.8-flash-next-fp8"] } };
  const h = host(state), { cx } = events();
  const setup = view(moduleOf("settings-gigacode"), { ...h, ...giga, RANGES,
    segmented: (_t, id, items, selected, choose) => {
      for (const [key] of items) h.clicks.set(id + "-" + key, cx => choose(key, cx));
      return h.div();
    },
  });
  const prefs = () => quotaPrefs(h.shared);
  const signature = () => collectionKey(["gigacode"], prefs());
  const original = signature();
  const draw = () => { h.clicks.clear(); h.rows.clear(); setup.render({}, {}); };
  const click = id => { draw(); h.clicks.get(id)(cx); };
  draw();
  assert.deepEqual([...h.rows.keys()], [...giga.GIGA_DEFAULTS.map(([name]) => name), "CodeChat"]);
  assert.equal(prefs().gigaPeriod, "week");
  click("giga-period-calendar-quarter");
  assert.equal(prefs().gigaPeriod, "calendar-quarter");
  assert.equal(signature(), original);
  click("giga-price-3");
  assert.equal(setup.editor.price.value(), "50.80");
  setup.editor.price.set_value("-1");
  click("giga-price-3-save");
  assert.match(setup.editor.error, /price/);
  setup.editor.price.set_value("55,65");
  setup.editor.price.submit({}, cx);
  assert.equal(prefs().gigaRates["GigaChat-4"], 55.65);
  assert.notEqual(signature(), original);
  click("giga-price-3-remove");
  assert.equal(signature(), original);
  click("giga-price-5");
  setup.editor.price.set_value("12");
  click("giga-price-5-save");
  assert.equal(prefs().gigaRates.CodeChat, 12);
  click("giga-add");
  setup.editor.model.set_value("qwen3.8-FLASH-next-fp8");
  setup.editor.price.set_value("0");
  click("giga-add-save");
  assert.match(setup.editor.error, /already/);
  setup.editor.model.set_value(" Other-Model ");
  click("giga-add-save");
  assert.equal(prefs().gigaRates["Other-Model"], 0);
  click("giga-price-6-remove");
  assert.equal(prefs().gigaRates["Other-Model"], undefined);
  assert.equal(prefs().gigaRates.CodeChat, 12);
  assert.equal(prefs().gigaPeriod, "calendar-quarter");
  assert.equal(state[rules.PRICES], undefined);
});

test("dashboard links open the requested settings without starting another collector or losing a filter", () => {
  const state = { [rules.SEEN]: [{ agent: "claude", model: "same", auto: true }, { agent: "codex", model: "same", auto: true }] };
  const h = host(state), { cx } = events(), opened = [];
  const dashboard = view(moduleOf("main"), { ...h, openOverlay: spec => opened.push(plain(spec)) });
  dashboard.filter = "selected";
  dashboard.openSettings("collection");
  dashboard.modelOrigin({}, { id: "same", from: "codex", priced: false });
  h.clicks.get("usage-price-codex-same")({}, { stop_propagation() {} });
  dashboard.modelOrigin({}, { id: "byok", from: "copilot", priced: false });
  assert.equal(h.clicks.has("usage-price-copilot-byok"), false);
  assert.equal(opened[0].props.tab, "collection");
  assert.deepEqual(opened[1], { mod: "agent-usage", kind: "dialog", width: 880,
    props: { role: "settings", tab: "models", agent: "codex", model: "same" } });
  const { ModelSettings } = functionsFrom(moduleOf("settings-models"), { ...h }, ["ModelSettings"]);
  const { UsageSettings } = functionsFrom(moduleOf("settings"), { ...h, ModelSettings }, ["UsageSettings"]);
  const child = view(moduleOf("main"), { ...h, props: () => opened[1].props, UsageSettings });
  child.init({}, { ...cx, focus_handle: () => ({ focus() {} }), spawn() { assert.fail("unexpected dashboard task"); } });
  const prefs = child.preferences;
  assert.equal(prefs.tab, "models");
  assert.equal(prefs.models.pricing.row, "model-codex-same");
  prefs.models.price.in.set_value("0.75");
  prefs.select("subscriptions", cx);
  prefs.select("models", cx);
  assert.equal(prefs.models.price.in.value(), "0.75");
  prefs.models.price.out.set_value("2");
  prefs.models.savePrice(cx);
  assert.deepEqual(plain(state[rules.PRICES].same), { in: 0.75, out: 2 });
  assert.equal(dashboard.filter, "selected");
});

test("the header and Docker warning target settings in standalone Agent Usage", () => {
  const h = host({}), opened = [];
  const dashboard = view(moduleOf("main"), { ...h, agents: () => [], quotaPrefs: () => ({ hidden: {} }),
    openOverlay: spec => opened.push(plain(spec.props)) });
  dashboard.snap = { weeks: {}, at: Date.now(), claudeInstalled: true, blocked: true };
  dashboard.header({});
  h.clicks.get("usage-settings-button")();
  h.clicks.get("usage-setup-claude")();
  dashboard.title = h.div;
  dashboard.machines({}, {}, false);
  h.clicks.get("usage-open-settings")();
  assert.deepEqual(opened, [
    { role: "settings", tab: "subscriptions" },
    { role: "settings", tab: "subscriptions", setup: "claude" },
    { role: "settings", tab: "collection", setup: "devcontainers" },
  ]);
  h.clicks.clear();
  dashboard.snap.weeks.claude = { at: Date.now() };
  dashboard.header({});
  assert.equal(h.clicks.has("usage-setup-claude"), false);
});

test("an installed settings panel receives every dashboard destination, older or missing versions keep standalone access", async () => {
  const h = host({}), opened = [];
  let installed = new Set();
  const dashboard = view(moduleOf("main"), { ...h, appHome: () => "/demo",
    readTextFile: async path => installed.has(path) ? "{}" : null, openOverlay: spec => opened.push(plain(spec)) });
  assert.equal(await dashboard.settingsInstalled(), false);
  installed.add("/demo/mods/powertools-settings/mod.json");
  assert.equal(await dashboard.settingsInstalled(), false);
  installed.add("/demo/mods/powertools-settings/settings.js");
  assert.equal(await dashboard.settingsInstalled(), false);
  installed.add("/demo/mods/powertools-settings/usage-mode.js");
  dashboard.hasSettings = await dashboard.settingsInstalled();
  assert.equal(dashboard.hasSettings, true);
  dashboard.openSettings();
  dashboard.openSettings("subscriptions", { setup: "claude" });
  dashboard.openSettings("collection", { setup: "devcontainers" });
  dashboard.openSettings("models", { agent: "claude", model: "local" });
  assert.ok(opened.every(spec => spec.mod === "powertools-settings" && spec.width === 880 && spec.kind === "dialog"));
  assert.deepEqual(opened.map(spec => spec.props), [
    { section: "usage", tab: "subscriptions" },
    { section: "usage", tab: "subscriptions", setup: "claude" },
    { section: "usage", tab: "collection", setup: "devcontainers" },
    { section: "usage", tab: "models", agent: "claude", model: "local" },
  ]);
});

test("switching price editors keeps unsaved model and pattern text until save or cancel", () => {
  const state = { [rules.SEEN]: [{ agent: "claude", model: "same", auto: true }, { agent: "codex", model: "same", auto: true }] };
  const h = host(state), { cx } = events();
  const models = view(moduleOf("settings-models"), h);
  models.init();
  const click = key => { h.clicks.clear(); models.render({}); assert.ok(h.clicks.has(key), key); h.clicks.get(key)(cx); };
  click("model-claude-same-price");
  models.price.in.set_value("$1,5");
  models.price.cached.set_value("0.");
  models.pattern.set_value("test-*");
  click("pattern-price");
  models.price.out.set_value("3");
  click("model-codex-same-price");
  assert.equal(models.price.in.value(), "$1,5");
  assert.equal(models.price.cached.value(), "0.");
  assert.equal(state[rules.PRICES], undefined);
  click("model-codex-same-price-cancel");
  click("pattern-test-*-price");
  assert.equal(models.price.out.value(), "3");
  models.price.in.set_value("0");
  click("pattern-test-*-price-save");
  assert.deepEqual(plain(state[rules.PRICES]), { "test-*": { in: 0, out: 3 } });
  click("model-claude-same-price");
  assert.equal(models.price.in.value(), "");
  assert.equal(models.drafts.size, 0);
});

test("actions and unselected tabs expose native keyboard activation and visible focus", () => {
  const elements = new Map(), clicks = [];
  const node = () => {
    const props = {};
    const el = new Proxy({}, { get: (_, method) => (a, b) => {
      if (method === "id") elements.set(a, props);
      if (method === "when" && a) b(el);
      props[method] = a;
      return el;
    } });
    return el;
  };
  const ui = functionsFrom(moduleOf("settings-ui"), { h_flex: node, div: node }, ["button", "toggle", "segmented"]);
  ui.button({}, "copy", "Copy path", () => clicks.push("copy"));
  ui.toggle({}, "opt", "Check online", false, () => clicks.push("opt"));
  ui.segmented({}, "tab", [["a", "One"], ["b", "Two"]], "a", id => clicks.push(id));
  assert.equal(elements.get("tab-a").tab_index, undefined);
  for (const id of ["copy", "opt", "tab-b"]) {
    const props = elements.get(id);
    assert.equal(props.tab_index, 0);
    assert.ok(props.accessibility_label);
    assert.equal(typeof props.focus, "function");
    props.on_click({}, events().cx);
  }
  assert.deepEqual(clicks, ["copy", "opt", "b"]);
});

test("resuming an unseen model from a saved range keeps its price editor attached", () => {
  const state = {}, h = host(state), { cx } = events();
  const models = view(moduleOf("settings-models"), h);
  models.init();
  models.openModel("codex", "unseen", cx);
  models.price.in.set_value("1.5");
  models.startPrice("pattern-test-*", "test-*", {}, cx);
  models.render({});
  h.clicks.get("model-codex-unseen-price")(cx);
  h.clicks.clear();
  models.render({});
  assert.equal(models.price.in.value(), "1.5");
  models.price.out.set_value("5");
  h.clicks.get("model-codex-unseen-price-save")(cx);
  assert.deepEqual(plain(state[rules.PRICES]), { unseen: { in: 1.5, out: 5 } });
});

test("Simple mode is opt-in and keeps the existing collection preferences", () => {
  const state = { "agent-usage.codex": false, "agent-usage.simpleMode": "true" };
  const h = host(state);
  const { collectionSettings } = functionsFrom(moduleOf("settings-collection"), h, ["collectionSettings"]);
  collectionSettings({}, null, false);
  assert.equal(h.rows.has("Simple mode"), false);
  collectionSettings({});
  const toggle = h.rows.get("Simple mode").control;
  assert.equal(toggle.on, false);
  toggle.click();
  collectionSettings({});
  assert.equal(h.rows.get("Simple mode").control.on, true);
  toggle.click();
  assert.equal(state["agent-usage.simpleMode"], false);
  assert.equal(state["agent-usage.codex"], false);
  assert.equal(state["agent-usage.modeRevision"], 2);
});
