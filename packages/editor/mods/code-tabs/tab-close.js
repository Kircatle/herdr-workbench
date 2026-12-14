import { openOverlay, panes, run, spaces } from "herdr";

// Bulk closes, as the palette and keys.json name them: "code-tabs.close_right".
export const ACTIONS = {
  others: "Close Others",
  right: "Close to the Right",
  left: "Close to the Left",
  files: "Close All Files",
  all: "Close All",
};

// A file tab holds only editor panes: a shell split beside a file keeps its tab.
export const isFileTab = (tab, all) => {
  const own = all.filter(p => p.tab === tab.id);
  return own.length > 0 && own.every(p => p.mod === "files-code");
};

const tabLabel = tab => tab.named ? tab.name.split(/[\\/]/).pop() || tab.name : `tab ${tab.name}`;

// What an action closes around the target tab, which tab shows instead of a
// closed active one, and which programs end with them. A shell at its prompt
// doesn't count; file tabs keep unsaved edits as drafts.
export function plan(space, targetId, action, all = panes()) {
  const tabs = space?.tabs ?? [];
  const at = tabs.findIndex(t => t.id === targetId);
  const pick = {
    others: (_t, i) => i !== at,
    right: (_t, i) => i > at,
    left: (_t, i) => i < at,
    files: t => isFileTab(t, all),
    all: () => true,
  }[action];
  if (at < 0 || !pick) return null;
  const closing = tabs.filter(pick), ids = new Set(closing.map(t => t.id));
  const keep = tabs.filter(t => !ids.has(t.id));
  const active = tabs.findIndex(t => t.active);
  let select = null;
  if (keep.length && active >= 0 && ids.has(tabs[active].id)) {
    select = (keep.find(t => t.id === targetId) ?? keep.find(t => tabs.indexOf(t) > active) ?? keep[keep.length - 1]).id;
  }
  const running = all.filter(p => ids.has(p.tab) && p.terminal && !p.program?.shell)
    .map(p => `${p.program?.name || "a program"} in ${tabLabel(tabs.find(t => t.id === p.tab))}`);
  return { space: space.id, name: space.name, ids: [...ids], select, closesSpace: closing.length > 0 && !keep.length, running };
}

export function apply(p) {
  if (!p?.ids.length) return;
  // Herdr closes a space with its last tab; the confirmation already said so.
  if (p.closesSpace) { run("space.close", { id: p.space, confirmed: true }); return; }
  if (p.select) run("tab.select", { id: p.select });
  for (const id of p.ids) run("tab.close", { id });
}

export function closeTabs(spaceId, targetId, action) {
  const p = plan(spaces().find(s => s.id === spaceId), targetId, action);
  if (!p?.ids.length) return;
  if (p.running.length || p.closesSpace)
    openOverlay({ mod: "code-tabs", kind: "dialog", width: 420, height: 200, props: { menu: "confirm", space: spaceId, target: targetId, action } });
  else apply(p);
}
