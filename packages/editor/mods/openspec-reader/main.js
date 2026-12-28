// Workbench switches the center between this reader and the current tab.
// The floating window and previously pinned tabs also work outside Workbench.

import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Popover, ScrollHandle, TextView, TextareaState, Textarea } from "gpui-base";
import { checking, closeOverlay, exec, focused, layout, nextCommand, notify, panes, props, readTextFile, run, settings, setShared, shared, spaces, theme, watchFolder, window } from "herdr";
import { agentName, batch, candidates, locate, message, reference, send } from "./ask.js";
import { AgentLauncher } from "./launcher.js";
import { DiffView } from "./diff-view.js";
import { MISSING, diagramPaths, isDark, renderDiagram, splitMermaid } from "./mermaid.js";
import { NO_OPENSPEC, SCAN, docsOf, markdownBlocks, matches, markdownSections, parseScan, parseSpecDoc, parseTasks, specOutline, titleOf } from "./data.js";

const REFRESH_MS = 10000;
const WATCHED_MS = 60000; // a watched repo rescans on its own: this is only a safety net
// A hidden stack child stays alive. Scan only while it is showing.
const TICK_MS = 500;
// What a place's view is: kept when leaving it, so coming back shows it at once.
const PLACE = ["data", "state", "error", "tab", "at", "doc", "texts", "section", "sectionOf", "filter", "diffBase"];
const place = (machine, folder) => JSON.stringify([machine, folder]);
const BAR_W = 96;
// A scroll area stretches to any height it's allowed, so the Active list is only
// one when its rows wouldn't fit; shorter, it's as tall as they are.
const LIST_ROWS = 4;
const LIST_H = 260;
const READ_W = 640; // a comfortable line length; wider panels centre the document
const READ_W_FULL = 900; // in a tab of its own, there's room for longer lines
const TABS = [
  { id: "active", label: "Active" },
  { id: "specs", label: "Specs" },
  { id: "archived", label: "Archived" },
];

// Comments not sent yet, per repo: kept across restarts so a review isn't lost.
const STORE = "comments";
function loadComments() {
  try {
    return new Map(Object.entries(JSON.parse(localStorage.getItem(STORE) ?? "{}")));
  } catch {
    return new Map();
  }
}

// The tab above already names the document: its opening title only repeats that.
const withoutTitle = (text) => text.replace(/^\s*#[ \t][^\n]*\n+/, "");

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

function visible(pinned, overlay) {
  if (overlay) return true;
  if (pinned) {
    const tab = spaces().find((s) => s.active)?.tabs.find((t) => t.active);
    return Boolean(tab && panes().some((p) => p.mod === "openspec-reader" && p.tab === tab.id));
  }
  const center = find(layout(), "work-center");
  return center?.active === "openspec-reader" && !center.hidden;
}

// The focused terminal's folder and machine, as the Files panel reads them.
function location() {
  const space = spaces().find((s) => s.active), f = focused();
  const pane = f?.pane ? panes().find((p) => p.pane === f.pane) : null;
  // An editor tab can belong to a different machine from the space's shell.
  const doc = pane?.mod === "files-code" && shared("files-code.documents")?.[pane.pane];
  if (doc?.root) return { folder: doc.diff?.cwd ?? doc.root, machine: doc.on ?? null };
  const machine = f?.pane === null && f.terminal
    ? (f.terminal.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  const folder = pane?.cwd || f?.cwd || space?.folder || "";
  if (!machine && folder) {
    const folders = shared("remote.folders") ?? {};
    const base = Object.keys(folders).find((path) => folder === path || folder.startsWith(path + "/"));
    if (base) return { folder: folders[base].root, machine: folders[base].machine };
  }
  return { folder, machine };
}

export default class OpenSpec extends View {
  init(_props, cx) {
    this.data = null;
    this.state = "loading"; // loading | ready | none | error
    this.error = "";
    this.filter = "";
    this.tab = "active";
    this.at = 0;
    this.doc = "proposal"; // kept across entries: reading tasks stays on tasks
    this.texts = new Map();
    this.places = new Map(); // JSON [machine, repo root] -> its PLACE fields
    this.roots = new Map(); // folders visited in a shell can be below the project root
    this.scanned = 0;
    this.picking = false; // the dropdown is open
    this.sectioning = false; // the section dropdown is open
    this.speccing = false; // the change's specs dropdown is open
    this.section = null; // the section shown alone, of the document this.sectionOf
    this.sectionOf = null;
    this.folds = new Map(); // task group -> folded by hand
    this.pages = new Map(); // one Markdown reader per side of a comparison
    this.fontStep = 0;
    this.diagrams = new Map(); // png path -> { state: pending | ok | missing | error, ... }
    this.queue = []; // diagrams to render, one at a time: each starts a browser
    this.width = 0;
    this.watching = null;
    this.stale = false; // the watch saw a change: rescan when next shown
    // Asking the agent: the composer is open for `asking` ({ ref, quote }); Add puts the
    // question in the repo's review, Send all sends the review as one message.
    this.asking = null;
    this.hovered = null; // the block showing its ask icon
    this.comments = loadComments(); // "machine:root" -> [{ ref, quote, question }]
    this.reviewing = false; // the review's list is open
    this.clearing = false; // Clear was clicked once
    this.sending = false;
    this.lastAgent = null; // address of the agent sent to last
    this.picked = 0; // which candidate, cycled by clicking the agent
    this.question = TextareaState.new({ placeholder: "Ask a question, or request a change…", rows: 2 });
    this.question.set_auto_grow(2, 6);
    // Enter adds; shift-enter is the textarea's own newline.
    this.question.on("submit", (e, cx) => {
      if (e?.shift) return;
      this.addComment();
      cx.notify();
    });

    const p = props() ?? {};
    this.center = p.center === true;
    if (this.center) {
      this.handle = cx.focus_handle();
      this.entries = ScrollHandle.new();
      this.launcher = new AgentLauncher(this);
    }
    this.pinned = p.pinned ?? null; // { folder, machine }
    // Start in the pinned location so the first tick keeps the requested tab and document.
    this.folder = this.pinned?.folder ?? "";
    this.machine = this.pinned?.machine ?? null;
    this.overlay = p.overlay ?? null; // a floating window's id, from mod.open
    this.entry = p.entry ?? null; // the entry to select once the scan lands
    if (p.tab) this.tab = p.tab;
    if (p.doc) this.doc = p.doc;
    if (p.filter) this.filter = p.filter;

    this.input = InputState.new({ placeholder: "Type to filter…", value: this.filter });
    this.input.on("change", (_e, cx) => {
      if (this.filter === this.input.value()) return;
      this.filter = this.input.value();
      this.at = 0;
      this.loadDoc(cx);
      cx.notify();
    });

    if (checking()) return;
    this.tick(cx);
    cx.timer.every(TICK_MS, (cx) => this.tick(cx));
    cx.spawn(async (cx) => {
      for (;;) {
        this.act(await nextCommand(), cx);
        cx.notify();
      }
    });
  }

  // While shown: rescan on arriving at another folder, on a watched change, else every so often.
  tick(cx) {
    if (!visible(this.pinned, this.overlay)) {
      this.launcher?.cancel();
      this.stopWatch();
      this.releasePages();
      this.scanned = 0;
      this.showing = false;
      return;
    }
    if (!this.showing) {
      this.handle?.focus();
      cx.notify();
    }
    this.showing = true;
    this.renderNext(cx);
    const { folder, machine } = this.pinned ?? location();
    if (folder !== this.folder || machine !== this.machine) {
      this.diff?.close();
      this.diff = null;
      this.launcher?.cancel();
      this.stopWatch();
      // Opening a file in the editor switches from the shell's subfolder to its repo root.
      if (this.data?.root) {
        const key = place(this.machine, this.data.root);
        this.places.set(key, Object.fromEntries(PLACE.map((k) => [k, this[k]])));
      }
      this.folder = folder;
      this.machine = machine;
      const root = this.roots.get(place(machine, folder)) ?? folder;
      Object.assign(this, this.places.get(place(machine, root)) ?? {
        data: null, state: "loading", error: "", tab: "active", at: 0, doc: "proposal",
        texts: new Map(), section: null, sectionOf: null, filter: "", diffBase: null,
      });
      if (this.input.value() !== this.filter) this.input.set_value(this.filter);
      this.picking = this.sectioning = this.speccing = false;
      this.asking = null;
      this.lastAgent = null;
      this.picked = 0;
      this.scanned = 0; // what it remembers shows now; this checks it's still right
      cx.notify();
    }
    if (!folder) return;
    // The diff uses two fixed Git revisions. Re-resolve on returning to
    // the reader or on Compare, never on working-tree edits.
    if (this.diff && !this.scanned) this.diff.refresh(cx, this.diffBase);
    const every = this.watching ? WATCHED_MS : REFRESH_MS;
    if (!this.scanned || this.stale || (window()?.visible && Date.now() - this.scanned >= every)) this.refresh(cx);
  }

  stopWatch() {
    this.watching?.pending.cancel();
    this.watching = null;
  }

  close() {
    this.stopWatch();
    this.releasePages();
    this.diff?.close();
  }

  // Herdr limits pending folder watches across all mods. Keep only the visible local root.
  watch(root, cx) {
    if (this.machine !== null || !root || this.watching?.root === root) return;
    this.stopWatch();
    cx.spawn(async () => {
      try {
        for (;;) {
          const pending = watchFolder(`${root}/openspec`);
          this.watching = { root, pending };
          await pending;
          if (this.watching?.pending !== pending) return;
          this.stale = true;
        }
      } catch {
        this.watching = null; // can't arm: the poll covers it
      }
    });
  }

  refresh(cx) {
    if (this.busy || !this.folder) return;
    this.busy = true;
    this.stale = false;
    this.scanned = Date.now();
    const { folder, machine } = this;
    cx.spawn(async (cx) => {
      const moved = () => folder !== this.folder || machine !== this.machine;
      try {
        // The archive is read only while its tab shows: it's most of the scan.
        const r = await exec("sh", ["-c", SCAN, "sh", folder, this.tab === "archived" ? "1" : "0"], { on: machine });
        if (moved()) return void (this.busy = false);
        if (r.code === NO_OPENSPEC) this.state = "none";
        else if (r.code !== 0) {
          this.state = "error";
          this.error = r.stderr.trim().split("\n").pop() || `exit ${r.code}`;
        } else {
          const data = parseScan(r.stdout);
          this.roots.set(place(machine, folder), data.root);
          if (!this.data && !this.pinned) {
            const saved = this.places.get(place(machine, data.root));
            if (saved) {
              Object.assign(this, saved);
              if (this.input.value() !== this.filter) this.input.set_value(this.filter);
            }
          }
          const first = !this.data;
          const entry = this.entry ?? this.selected()?.name;
          this.data = data;
          this.state = "ready";
          this.watch(this.data.root, cx);
          if (first && !this.entry && !this.data.active.length) {
            if (this.data.archivedCount) this.tab = "archived";
            else if (this.data.specs.length) this.tab = "specs";
          }
          this.needArchive();
          if (entry && !(this.tab === "archived" && !data.archiveRead)) {
            const at = this.shown().findIndex((item) => item.name === entry);
            if (at >= 0) this.at = at;
            this.entry = null;
          }
        }
      } catch (e) {
        if (moved()) return void (this.busy = false);
        this.state = "error";
        this.error = String(e.message ?? e);
      }
      this.busy = false;
      if (this.state === "ready") this.loadDoc(cx, true);
      else {
        this.stopWatch();
        this.diff?.close();
        this.diff = null;
        this.data = null;
        this.asking = null;
      }
      cx.notify();
    });
  }

  // On Archived with the archive not read yet: rescan, with it, on the next tick.
  needArchive() {
    if (this.tab === "archived" && this.data && !this.data.archiveRead) this.stale = true;
  }

  shown() {
    return (this.data?.[this.tab] ?? []).filter((item) => matches(item, this.filter));
  }

  selected() {
    const list = this.shown();
    return list[Math.min(this.at, list.length - 1)] ?? null;
  }

  docs() {
    const item = this.selected();
    return item ? docsOf(item, this.data.root) : [];
  }

  // The document to show: the one last read, else the entry's first.
  currentDoc() {
    const docs = this.docs();
    return docs.find((d) => d.id === this.doc) ?? docs[0] ?? null;
  }

  loadDoc(cx, again = false) {
    if (this.diff) return this.diff.select(cx);
    const doc = this.currentDoc();
    if (!doc || (!again && this.texts.has(doc.path))) return;
    const { texts, machine } = this;
    cx.spawn(async (cx) => {
      const raw = await readTextFile(doc.path, { on: machine }).catch(() => null);
      const text = raw?.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n") ?? null;
      if (again && texts === this.texts && this.readingPath === doc.path && this.machine === machine)
        this.pages?.get(null)?.refreshImages(cx);
      if (texts !== this.texts || text === texts.get(doc.path)) return;
      texts.set(doc.path, text);
      cx.notify();
    });
  }

  step(n) {
    const count = this.shown().length;
    if (count) this.at = Math.max(0, Math.min(count - 1, Math.min(this.at, count - 1) + n));
  }

  stepDoc(n) {
    const docs = this.docs();
    if (!docs.length) return;
    const at = Math.max(0, docs.findIndex((d) => d.id === this.currentDoc()?.id));
    this.doc = docs[(at + n + docs.length) % docs.length].id;
  }

  stepTab(n) {
    const at = TABS.findIndex((t) => t.id === this.tab);
    this.tab = TABS[(at + n + TABS.length) % TABS.length].id;
    this.at = 0;
    this.picking = false;
    this.needArchive();
  }

  inProject() {
    if (!this.center || this.state !== "ready" || !visible(this.pinned, this.overlay)) return false;
    const here = location();
    return here.machine === this.machine && here.folder === this.folder;
  }

  dismiss() {
    this.launcher?.cancel();
    if (this.center) run("layout.select", { stack: "work-center", child: "main" });
    else if (this.overlay) closeOverlay(this.overlay);
    else if (this.pinned) run("tab.close");
  }

  // Use the same editor navigation as Search so an existing draft wins on either host.
  openFile(destination) {
    const doc = this.currentDoc(), space = spaces().find((s) => s.active);
    if (!this.center || !doc || !space || !find(layout(), "search-editor")) return;
    const root = this.data.root;
    const { path, ...target } = destination ?? doc;
    const file = path.startsWith(root + "/") ? path.slice(root.length + 1) : path;
    const heading = this.sectionOf === doc.path && this.parsed?.path === doc.path
      ? this.parsed.outline[this.section]?.title : null;
    const line = heading ? (locate(this.parsed.text, heading)?.from ?? 1) - 1 : 0;
    this.dismiss();
    setShared("project-search.result", {
      space: space.id, at: Date.now(), doc: { root, file, on: this.machine },
      target: destination ? target : { line, character: 0 },
    });
    run("files-code.search-result");
  }

  // Standalone floating readers can still expand into a pinned tab.
  toggleExpanded() {
    if (this.pinned) return this.dismiss();
    if (!this.overlay || !this.folder) return;
    const entry = this.selected()?.name;
    closeOverlay(this.overlay);
    run("tab.new", {
      name: entry ? titleOf(this.selected()).title : "OpenSpec",
      mod: "openspec-reader",
      props: {
        pinned: { folder: this.folder, machine: this.machine },
        tab: this.tab, entry, doc: this.doc, filter: this.filter || undefined,
      },
    });
  }

  expandButton(t) {
    return div().id("os-expand").flex_none().p(4).rounded(5).cursor_pointer().hover((s) => s.bg(t.hover))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => {
        this.toggleExpanded();
        cx.notify();
      })
      .child(svg(`mods/openspec-reader/${this.pinned ? "minimize" : "maximize"}.svg`).size(14).text_color(t.muted));
  }

  // Only in a window: closes it (as Esc and mod.open again do).
  closeButton(t) {
    return div().id("os-close").flex_none().w(22).h(22).flex().items_center().justify_center().rounded(5)
      .cursor_pointer().text_size(16).text_color(t.muted).hover((s) => s.bg(t.hover))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click(() => closeOverlay(this.overlay))
      .child("×");
  }

  // A block that shows its ask icon while hovered.
  hoverable(el, key) {
    return el.on_hover((hovered, cx) => {
      if (hovered) this.hovered = key;
      else if (this.hovered === key) this.hovered = null;
      cx.notify();
    });
  }

  // Room for the icon is kept, so rows don't move when it shows.
  askIcon(t, key, open) {
    return div().w(20).h(20).flex_none().when(this.hovered === key, (el) => el.child(
      div().id(`${key}-ask`).p(3).rounded(5).cursor_pointer().hover((s) => s.bg(t.hover))
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => {
          cx.stop_propagation();
          open();
          cx.notify();
        })
        .child(svg("mods/openspec-reader/ask.svg").size(14).text_color(t.muted))));
  }

  button(t, id, label, primary, action, disabled = false) {
    return h_flex().id(id).flex_none().h(26).px(10).items_center().rounded(6).border_1().text_size(12).font_medium()
      .border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.background)
      .text_color(primary ? t.solid_foreground : t.foreground)
      .when(disabled, (el) => el.opacity(0.5))
      .when(!disabled, (el) => el.cursor_pointer().hover((s) => s.opacity(0.88)).on_click((_e, cx) => {
        action(cx);
        cx.notify();
      }))
      .child(label);
  }

  // Who gets it; a click picks the next agent when there are several.
  agentPill(t) {
    const list = this.agentsHere(), agent = list.length ? list[this.picked % list.length] : null;
    return h_flex().id("os-agent").flex_none().max_w(200).gap(4).items_center().text_size(11.5).text_color(agent ? t.muted : t.dim)
      .when(list.length > 1, (el) => el.cursor_pointer().hover((s) => s.text_color(t.foreground)).on_click((_e, cx) => {
        this.picked = (this.picked + 1) % list.length;
        cx.notify();
      }))
      .child(div().min_w(0).truncate().child(agent ? `to ${agentName(agent)}` : "no agent in this space"))
      .when(list.length > 1, (el) => el.child(svg("mods/workspace-chrome/chevron-down.svg").size(10).flex_none().text_color(t.dim)));
  }

  composer(t) {
    const a = this.asking;
    const chip = (id, label, value) => div().id(id).flex_none().px(8).py(3).rounded(6).border_1().border_color(t.border)
      .text_size(12).text_color(t.muted).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => {
        this.question.set_value(value);
        this.question.focus();
        cx.notify();
      })
      .child(label);
    const lines = a.quote ? a.quote.split("\n").filter((l) => l.trim()) : [];
    return v_flex().id("os-composer").flex_none().gap(8).p(10).rounded(9).bg(t.raised).border_1().border_color(t.accent)
      .child(h_flex().gap(8).items_center()
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).child(`About ${a.ref}`))
        .child(div().id("os-composer-close").flex_none().px(5).rounded(5).cursor_pointer().text_size(13).text_color(t.dim)
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => {
            this.asking = null;
            cx.notify();
          })
          .child("×")))
      .when(lines.length > 0, (el) => el.child(v_flex().pl(8).border_l_2().border_color(t.border)
        .children(lines.slice(0, 3).map((l) => div().truncate().text_size(12).text_color(t.dim).child(l)))
        .when(lines.length > 3, (q) => q.child(div().text_size(11).text_color(t.dim).child(`+${lines.length - 3} more lines`)))))
      .child(h_flex().flex_wrap().gap(6)
        .child(chip("os-chip-explain", "Explain", "What does this mean? "))
        .child(chip("os-chip-change", "Change this…", "Change this: ")))
      .child(Textarea.new(this.question).w_full().px(10).py(8).rounded(8).border_1().border_color(t.input).bg(t.background)
        .text_size(13).text_color(t.foreground))
      .child(h_flex().flex_wrap().gap(8).items_center()
        .when(!this.compact, (row) => row.child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child("Enter adds to the review · shift-Enter new line")))
        .child(this.button(t, "os-send-now", "Send now", false, (cx) => this.sendNow(cx), this.sending))
        .child(this.button(t, "os-add", "Add", true, () => this.addComment())));
  }

  // The comments waiting to go, and Send all.
  review(t) {
    const list = this.pending();
    return v_flex().id("os-review").flex_none().gap(6).p(8).rounded(9).bg(t.raised).border_1().border_color(t.border)
      .when(this.reviewing, (el) => el.child(v_flex().id("os-review-list").max_h(200).overflow_y_scrollbar().gap(2)
        .children(list.map((c, i) => h_flex().gap(8).items_start().px(6).py(4).rounded(6)
          .child(v_flex().flex_1().min_w(0).gap(2)
            .child(div().truncate().text_size(11.5).text_color(t.dim).child(c.ref))
            .child(div().truncate().text_size(12.5).text_color(t.foreground).child(c.question)))
          .child(div().id(`os-review-rm-${i}`).flex_none().px(5).rounded(5).cursor_pointer().text_size(13).text_color(t.dim)
            .hover((s) => s.bg(t.hover).text_color(t.foreground))
            .on_click((_e, cx) => {
              this.setPending(list.filter((_c, n) => n !== i));
              cx.notify();
            })
            .child("×"))))))
      .child(h_flex().flex_wrap().gap(8).items_center()
        .child(h_flex().id("os-review-toggle").flex_none().gap(6).items_center().cursor_pointer().text_size(12.5).text_color(t.foreground)
          .on_click((_e, cx) => {
            this.reviewing = !this.reviewing;
            this.clearing = false;
            cx.notify();
          })
          .child(svg(`mods/workspace-chrome/chevron-${this.reviewing ? "down" : "right"}.svg`).size(12).text_color(t.dim))
          .child(`${list.length} comment${list.length === 1 ? "" : "s"}`))
        .child(div().flex_1().min_w(80).child(this.agentPill(t)))
        .child(this.button(t, "os-clear", this.clearing ? "Clear all?" : "Clear", false, () => {
          if (this.clearing) this.setPending([]);
          else this.clearing = true;
        }))
        .child(this.button(t, "os-send-all", "Send all", true, (cx) => this.sendAll(cx), this.sending)));
  }

  renderNext(cx) {
    if (this.rendering || !this.queue.length) return;
    const { rel, source, dark } = this.queue.shift();
    this.rendering = true;
    cx.spawn(async (cx) => {
      try {
        this.diagrams.set(rel, { state: "ok", ...(await renderDiagram(source, dark)) });
      } catch (e) {
        this.diagrams.set(rel, { state: e?.code === MISSING ? "missing" : "error", error: e?.message ?? String(e) });
      }
      this.rendering = false;
      this.renderNext(cx);
      cx.notify();
    });
  }

  releasePages() {
    if (!this.pages) return;
    for (const page of this.pages.values()) page.close();
    this.pages.clear();
  }

  // The command row mounts the same Markdown and syntax providers as Files.
  // A different layout may only have the standalone OpenSpec mod.
  pageFor(revision) {
    if (!this.markdown) return null;
    let page = this.pages.get(revision);
    if (!page) {
      const path = this.readingPath, on = this.machine;
      const git = revision ? { root: this.data.root, revision } : null;
      page = this.markdown.reader({ path, on, git }, this.markdownTools(), target => {
        if (!target) return notify({ title: "Unsupported link", level: "warning" });
        if (this.center && find(layout(), "search-editor")) this.openFile(target);
        else notify({ title: "Open this link in Workbench", body: target.path });
      });
      this.pages.set(revision, page);
    }
    this.drawn.add(revision);
    return page;
  }

  // Each comment still quotes its original Markdown, including fences, even
  // when the visible row contains just a preview.
  rich(t, id, text, { size = 15, color = t.foreground, inset = 0, ask = null,
    revision = null, highlight, marker } = {}) {
    const page = this.pageFor(revision);
    size += this.fontStep;
    const range = highlight && { start: highlight[0], end: highlight[1] };
    const md = (key, s) => {
      if (page) return page.render(key, s, { t, size, color, range, marker });
      const view = TextView.markdown(key, s).raw_html(false).scrollable(false).selectable(true)
        .w_full().text_size(size).text_color(color);
      if (range) view.highlight_range(range.start, range.end, marker);
      return view;
    };
    const prose = (key, s) => !ask ? md(key, s) : v_flex().w_full().gap(8).children(markdownBlocks(s).map((b, j) => {
      const k = `${key}-b${j}`;
      return this.hoverable(h_flex().id(k).w_full().gap(6).items_start(), k)
        .child(div().flex_1().min_w(0).child(md(`${k}-md`, b)))
        .child(this.askIcon(t, k, () => this.openAsk(ask, { quote: b })));
    }));
    if (page || this.center || revision) return prose(id, text);
    const parts = splitMermaid(text);
    if (!parts.some((p) => p.mermaid !== undefined)) return prose(id, text);
    return v_flex().w_full().gap(10).children(parts.map((p, i) => p.mermaid !== undefined
      ? this.diagram(t, `${id}-d${i}`, p.mermaid, inset)
      : prose(`${id}-${i}`, p.md)));
  }

  diagram(t, id, source, inset) {
    const dark = isDark(t.background);
    const { rel } = diagramPaths(source, dark);
    let d = this.diagrams.get(rel);
    if (!d) {
      this.diagrams.set(rel, (d = { state: "pending" }));
      this.queue.push({ rel, source, dark });
    }
    const box = () => v_flex().w_full().gap(6).p(10).rounded(7).bg(t.raised).border_1().border_color(t.border);
    if (d.state === "pending") return box().child(div().text_size(12.5).text_color(t.dim).child("Rendering diagram…"));
    if (d.state !== "ok") {
      return box()
        .child(div().text_size(12).text_color(t.muted).child(d.state === "missing"
          ? "Install mermaid-cli to see this diagram: PUPPETEER_SKIP_DOWNLOAD=1 npm i -g @mermaid-js/mermaid-cli"
          : `Couldn't draw this diagram: ${d.error}`))
        .child(TextView.markdown(`${id}-src`, "```mermaid\n" + source + "\n```").selectable(true).w_full().text_size(13).text_color(t.foreground));
    }
    // Shrunk to the column, never grown; a click opens it full size.
    const column = Math.min(this.readWidth, (this.width || READ_W) - this.navWidth - 56) - inset;
    const w = Math.max(80, Math.min(d.width, column));
    return div().id(id).flex_none().cursor_pointer()
      .on_click(() => void exec("open", [d.abs]).catch(() => {}))
      .child(image(d.rel).w(w).h((d.height * w) / d.width));
  }

  repoKey() {
    return this.data ? `${this.machine ?? ""}:${this.data.root}` : null;
  }

  pending() {
    return this.comments.get(this.repoKey()) ?? [];
  }

  setPending(list) {
    const key = this.repoKey();
    if (!key) return;
    if (list.length) this.comments.set(key, list);
    else this.comments.delete(key);
    this.clearing = false;
    try {
      localStorage.setItem(STORE, JSON.stringify(Object.fromEntries(this.comments)));
    } catch {}
  }

  // Opens the composer on a piece of the file at `path`. `quote` is shown to the agent;
  // `find` (default: the quote) places it in the file, else its first line does.
  openAsk(path, { quote = "", find = quote } = {}) {
    if (!this.data) return;
    const text = this.texts.get(path);
    const lines = locate(text, find) ?? locate(text, find.split("\n")[0]);
    this.compose({ ref: reference(path, this.data.root, lines), quote: quote.trim() });
  }

  compose(comment) {
    this.launcher?.cancel();
    this.asking = comment;
    this.question.set_value("");
    this.question.focus();
  }

  // The Ask button: what was copied from this document, else the section shown, else
  // the whole document. The reader can't report a selection, so copying is how text
  // is picked; a clipboard that isn't from this document is ignored.
  askHere(cx) {
    const doc = this.currentDoc();
    if (!doc || !this.data) return;
    let copied = "";
    try {
      copied = cx.read_from_clipboard() ?? "";
    } catch {}
    if (copied.trim() && locate(this.texts.get(doc.path), copied)) return this.openAsk(doc.path, { quote: copied });
    const outline = this.parsed?.path === doc.path ? this.parsed.outline : [];
    const only = this.sectionOf === doc.path && this.section < outline.length ? outline[this.section] : null;
    this.openAsk(doc.path, { find: only?.title ?? "" });
  }

  addComment() {
    const question = this.question.value().trim();
    if (!question || !this.asking) return;
    this.setPending([...this.pending(), { ...this.asking, question }]);
    this.asking = null;
    this.question.set_value("");
  }

  agentsHere() {
    const space = spaces().find((s) => s.active);
    return candidates({
      root: this.data?.root, machine: this.machine, space: space?.id,
      tab: space?.tabs.find((t) => t.active)?.id, last: this.lastAgent,
    });
  }

  agent() {
    const list = this.agentsHere();
    return list.length ? list[this.picked % list.length] : null;
  }

  // Types `text` into the chosen agent and submits it; `done` runs once it went.
  deliver(text, done, cx) {
    const agent = this.agent();
    if (!agent) {
      notify({ title: "No agent to ask", body: "Start an agent (Claude Code, Codex…) in this space first.", level: "warning" });
      return;
    }
    if (this.sending) return;
    this.sending = true;
    cx.spawn(async (cx) => {
      try {
        await send(agent, text);
        this.lastAgent = agent.address;
        this.picked = 0;
        done();
        notify({ title: `Sent to ${agentName(agent)}`, level: "success" });
      } catch (e) {
        notify({ title: "Couldn't send", body: String(e?.message ?? e).slice(0, 200), level: "error" });
      }
      this.sending = false;
      cx.notify();
    });
  }

  sendNow(cx) {
    const question = this.question.value().trim();
    if (!question || !this.asking) return;
    const asking = this.asking;
    this.deliver(message({ ...asking, question }), () => {
      if (this.asking === asking) {
        this.asking = null;
        this.question.set_value("");
      }
    }, cx);
  }

  sendAll(cx) {
    const list = this.pending(), key = this.repoKey();
    if (!list.length) return;
    this.deliver(batch(list), () => {
      // Only what was sent: comments added meanwhile stay.
      const now = this.comments.get(key) ?? [];
      if (key === this.repoKey()) this.setPending(now.slice(list.length));
    }, cx);
  }

  act(name, cx) {
    if (name === "diff") return this.toggleDiff(cx);
    if (this.diff && name === "refresh") return this.diff.refresh(cx);
    if (this.diff && name === "ask") return;
    if (name === "implement" || name === "explore" || name === "verify") return this.launcher?.prepare(cx, name);
    if (name === "start") return this.launcher?.start(cx);
    if (name === "cancel") return this.launcher?.cancel();
    if (name === "dismiss" && this.launcher?.form) return this.launcher.cancel();
    if (name === "dismiss") return this.dismiss();
    if (name === "open-file") return this.openFile();
    if (name === "expand") this.toggleExpanded();
    else if (name === "next") this.step(1);
    else if (name === "prev") this.step(-1);
    else if (name === "doc-next") this.stepDoc(1);
    else if (name === "doc-prev") this.stepDoc(-1);
    else if (name === "tab-next") this.stepTab(1);
    else if (name === "tab-prev") this.stepTab(-1);
    else if (name === "refresh") this.refresh(cx);
    else if (name === "ask") this.askHere(cx);
    else if (name === "send-all") return this.sendAll(cx);
    else return false;
    this.loadDoc(cx);
    return true;
  }

  tabButton(t, tab) {
    const on = this.tab === tab.id;
    const count = tab.id === "archived" && this.data && !this.data.archiveRead ? this.data.archivedCount
      : this.data?.[tab.id]?.filter((item) => matches(item, this.filter)).length;
    return h_flex().id(`tab-${tab.id}`).h(26).px(this.compact || this.split ? 6 : 10).gap(6).items_center().rounded(6).cursor_pointer()
      .text_size(12.5)
      .text_color(on ? t.foreground : t.muted)
      .when(on, (el) => el.bg(t.selected).font_medium())
      .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
      .on_click((_e, cx) => {
        this.tab = tab.id;
        this.at = 0;
        this.picking = false;
        this.needArchive();
        this.loadDoc(cx);
        cx.notify();
      })
      .child(div().child(tab.label))
      .when(count !== undefined, (el) => el.child(div().text_color(t.dim).child(String(count))));
  }

  bar(t, item, height) {
    const whole = item.done === item.total;
    return div().h(height).rounded(height / 2).bg(this.center ? t.input : t.background).overflow_hidden()
      .child(div().h_full().rounded(height / 2).bg(whole ? t.ansi2 : t.working).w(`${(100 * item.done) / item.total}%`));
  }

  // A task group's progress.
  progress(t, item) {
    return h_flex().flex_none().gap(8).items_center()
      .when(!this.compact, (row) => row.child(this.bar(t, item, 6).w(BAR_W)))
      .child(div().text_size(12.5).text_color(t.muted).child(`${item.done}/${item.total}`));
  }

  // A whole change's progress: shown once, as wide as its row.
  overall(t, item) {
    return h_flex().w_full().gap(10).items_center()
      .child(this.bar(t, item, 10).flex_1().min_w(0))
      .child(div().flex_none().text_size(14).font_medium().text_color(t.foreground).child(`${item.done}/${item.total}`));
  }

  row(t, item, index, chosen, status) {
    const { date, title } = titleOf(item);
    return v_flex().id(`row-${item.kind}-${item.name}`).flex_none().px(10).py(7).gap(3).rounded(7).cursor_pointer().tooltip(item.name)
      .when(chosen, (el) => el.bg(t.selected))
      .when(!chosen, (el) => el.hover((s) => s.bg(t.hover)))
      .on_click((_e, cx) => {
        this.at = index;
        this.loadDoc(cx);
        cx.notify();
      })
      .child(h_flex().gap(8).items_center().justify_between()
        .child(div().flex_1().min_w(0).truncate().text_size(13).text_color(t.foreground).child(title))
        .when(Boolean(status), el => el.child(div().text_size(11).text_color(t[status.color]).child(status.label)))
        .when(Boolean(date), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(date))))
      .when(item.total > 0 && item.kind === "active", (el) => el.child(div().pt(4).child(this.overall(t, item))));
  }

  docButton(t, doc, on, action) {
    return div().id(`doc-${doc.id}`).flex_none().px(9).py(4).rounded(6).cursor_pointer().text_size(12)
      .text_color(on ? t.foreground : t.muted)
      .when(on, (el) => el.bg(t.selected).font_medium())
      .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
      .on_click((_e, cx) => {
        if (action) action();
        else {
          this.doc = doc.id;
          this.loadDoc(cx);
        }
        cx.notify();
      })
      .child(doc.label);
  }

  // A button showing the choice, and a menu of `options`: { key, label, date?, chosen, pick }.
  // `trigger` replaces the full-width button, `anchor` the corner pinned to it.
  dropdown(t, { id, open, onOpen, label, hint, options, trigger, anchor }) {
    const menu = v_flex().id(`${id}-options`).w(340).max_h(420).p(4).gap(1).rounded(8).overflow_y_scrollbar()
      .bg(t.popover).border_1().border_color(t.border).text_size(13)
      .children(options.map((o) => h_flex().id(`${id}-${o.key}`).flex_none().px(8).py(5).gap(8).items_center().rounded(6).cursor_pointer()
        .text_color(t.foreground)
        .when(o.chosen, (el) => el.bg(t.selected))
        .when(!o.chosen, (el) => el.hover((s) => s.bg(t.hover)))
        .on_click((_e, cx) => {
          o.pick(cx);
          onOpen(false);
          cx.notify();
        })
        .child(div().flex_1().min_w(0).truncate().child(o.label))
        .when(Boolean(o.date), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(o.date)))));
    const button = trigger ?? h_flex().id(`${id}-trigger`).h(32).w_full().px(10).gap(8).items_center().justify_between().rounded(7).cursor_pointer()
      .border_1().border_color(t.border).hover((s) => s.bg(t.hover)).text_size(13).text_color(t.foreground)
      .child(div().flex_1().min_w(0).truncate().child(label))
      .when(Boolean(hint), (el) => el.child(div().flex_none().text_size(12).text_color(t.dim).child(hint)))
      .child(svg("mods/workspace-chrome/chevron-down.svg").size(12).flex_none().text_color(t.dim));
    return Popover.new(id)
      .anchor(anchor ?? "top_left")
      .open(open)
      .on_open_change((value, cx) => {
        onOpen(value);
        cx.notify();
      })
      .trigger(button)
      .content(menu);
  }

  // A change's spec deltas: one tab among its documents, however many there are.
  specsTab(t, deltas, doc) {
    const on = doc.delta === true;
    return this.dropdown(t, {
      id: "os-specs",
      anchor: "top_right",
      open: this.speccing,
      onOpen: (value) => { this.speccing = value; },
      options: deltas.map((d) => ({
        key: d.id,
        label: d.label,
        chosen: d.id === doc.id,
        pick: (cx) => {
          this.doc = d.id;
          this.loadDoc(cx);
        },
      })),
      trigger: h_flex().id("os-specs-trigger").flex_none().px(9).py(4).gap(5).items_center().rounded(6).cursor_pointer().text_size(12)
        .text_color(on ? t.foreground : t.muted)
        .when(on, (el) => el.bg(t.selected).font_medium())
        .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
        .child(div().max_w(200).truncate().child(on ? doc.label : "Specs"))
        .when(!on, (el) => el.child(div().text_color(t.dim).child(String(deltas.length))))
        .child(svg("mods/workspace-chrome/chevron-down.svg").size(10).flex_none().text_color(t.dim)),
    });
  }

  // Long lists (Archived, Specs) go in a dropdown, so the document gets the room.
  picker(t, list, at) {
    return this.dropdown(t, {
      id: "os-entry",
      open: this.picking,
      onOpen: (value) => { this.picking = value; },
      label: titleOf(list[at]).title,
      hint: `${at + 1}/${list.length}`,
      options: list.map((item, i) => ({
        key: `${item.kind}-${item.name}`,
        label: titleOf(item).title,
        date: titleOf(item).date,
        chosen: i === at,
        pick: (cx) => {
          this.at = i;
          this.loadDoc(cx);
        },
      })),
    });
  }

  // Herdr can't scroll to a heading in this content, so a section is shown alone.
  sectionPicker(t, titles, only) {
    const choose = (value) => (_cx) => {
      this.section = value;
      this.sectionOf = this.currentDoc()?.path;
    };
    return this.dropdown(t, {
      id: "os-section",
      open: this.sectioning,
      onOpen: (value) => { this.sectioning = value; },
      label: only === null ? "All sections" : titles[only],
      hint: only === null ? String(titles.length) : `${only + 1}/${titles.length}`,
      options: [
        { key: "all", label: "All sections", chosen: only === null, pick: choose(null) },
        ...titles.map((title, i) => ({ key: `s${i}`, label: title, chosen: i === only, pick: choose(i) })),
      ],
    });
  }

  // Parsed once per file version: the panel redraws far more often than files change.
  structured(doc, text) {
    if (this.parsed?.path !== doc.path || this.parsed.text !== text) {
      const value = doc.id === "tasks" ? parseTasks(text) : parseSpecDoc(text);
      const outline = doc.id === "tasks" && value ? value.groups.map((g) => ({ title: [g.number, g.title].filter(Boolean).join(". ") }))
        : value ? specOutline(value)
        : markdownSections(text);
      this.parsed = { path: doc.path, text, value, outline };
    }
    return this.parsed;
  }

  tasksView(t, tasks, path, only) {
    const finished = tasks.done === tasks.total;
    const md = (id, text, color = t.foreground, size = 14, ask = null) => this.rich(t, `${path}-${id}`, text, { size, color, inset: 60, ask });
    const task = (x, id) => this.hoverable(h_flex().id(`${path}-${id}`).gap(8).items_start(), `${path}-${id}`)
      .child(div().w(16).flex_none().pt(1).text_size(13).text_color(x.done ? t.ansi2 : t.muted).child(x.done ? "✓" : "○"))
      .when(Boolean(x.id), (el) => el.child(div().w(34).flex_none().pt(2).text_size(11.5).text_color(t.dim).child(x.id)))
      .child(v_flex().flex_1().min_w(0).gap(4)
        .child(md(`${id}-text`, x.text, x.done && !finished ? t.muted : t.foreground))
        .when(Boolean(x.verify), (el) => el.child(h_flex().gap(8).items_start()
          .child(div().flex_none().pt(2).text_size(10.5).font_medium().text_color(t.dim).child("VERIFY"))
          .child(div().flex_1().min_w(0).child(md(`${id}-verify`, x.verify, t.muted, 13))))))
      .child(this.askIcon(t, `${path}-${id}`, () => this.openAsk(path, { quote: [x.id, x.text].filter(Boolean).join(" ") })));
    const group = (g, i) => {
      const key = `${path}#${i}`;
      // Finished groups start folded while there's work left, to leave what's left in view.
      const folded = only === null && (this.folds.get(key) ?? (!finished && g.total > 0 && g.done === g.total));
      return v_flex().gap(10).p(12).rounded(9).bg(t.raised).border_1().border_color(t.border)
        .child(h_flex().id(`group-${i}`).gap(8).items_center().cursor_pointer()
          .on_click((_e, cx) => {
            this.folds.set(key, !folded);
            cx.notify();
          })
          .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(12).flex_none().text_color(t.dim))
          .when(Boolean(g.number), (el) => el.child(div().flex_none().text_size(13).text_color(t.dim).child(g.number)))
          .child(div().flex_1().min_w(0).font_medium().child(md(`g${i}-title`, g.title, t.foreground, 16)))
          .when(g.total > 0, (el) => el.child(this.progress(t, g))))
        .when(!folded, (el) => el.children(g.items.map((item, n) => item.note !== undefined
          ? md(`g${i}-note-${n}`, item.note, t.muted, 14, path)
          : task(item, `g${i}-t${n}`))));
    };
    return v_flex().w_full().gap(10)
      // On Active, the change's row above already shows this.
      .when(this.tab !== "active", (el) => el.child(this.overall(t, tasks)))
      .when(Boolean(tasks.intro), (el) => el.child(md("intro", tasks.intro, t.muted, 14, path)))
      .children(only === null ? tasks.groups.map(group) : [group(tasks.groups[only], only)]);
  }

  specView(t, spec, path, pick) {
    const OP = { ADDED: t.ansi2, MODIFIED: t.accent, REMOVED: t.ansi1, RENAMED: t.muted };
    const WORD = { WHEN: t.accent, THEN: t.ansi2 };
    const md = (id, text, size = 15) => this.rich(t, `${path}-${id}`, text, { size, inset: 76, ask: path });
    const title = (id, text, size, color) => div().flex_1().min_w(0).font_medium()
      .child(this.rich(t, `${path}-${id}-title`, text, { size, color }));
    const pill = (op) => div().flex_none().px(6).py(1).rounded(4).border_1().border_color(OP[op]).text_size(11).font_medium().text_color(OP[op]).child(op);
    const ask = (key, quote) => this.askIcon(t, key, () => this.openAsk(path, { quote }));
    // The title row asks about the whole scenario, each step's row about that step.
    const scenario = (c, id) => v_flex().gap(6).p(10).rounded(7).bg(t.background).border_1().border_color(t.border)
      .child(this.hoverable(h_flex().id(`${path}-${id}-c`).gap(8).items_start(), `${path}-${id}-c`)
        .child(title(id, c.title, 14))
        .child(ask(`${path}-${id}-c`, [`Scenario: ${c.title}`, ...c.steps.map((p) => `${p.word} ${p.text}`)].join("\n"))))
      .when(Boolean(c.notes), (el) => el.child(md(`${id}-notes`, c.notes, 14)))
      .children(c.steps.map((p, i) => this.hoverable(h_flex().id(`${path}-${id}-step-${i}`).gap(8).items_start(), `${path}-${id}-step-${i}`)
        .child(div().w(50).flex_none().pt(2).text_size(11.5).font_medium().text_color(WORD[p.word] ?? t.muted).child(p.word))
        .child(div().flex_1().min_w(0).child(this.rich(t, `${path}-${id}-step-${i}-text`, p.text, { size: 14, inset: 102 })))
        .child(ask(`${path}-${id}-step-${i}`, `${p.word} ${p.text}`))));
    const requirement = (r, op, id) => v_flex().gap(10).p(12).rounded(9).bg(t.raised).border_1().border_color(t.border)
      .child(this.hoverable(h_flex().id(`${path}-${id}-r`).gap(8).items_start().justify_between(), `${path}-${id}-r`)
        .child(title(id, r.title, 16))
        .when(Boolean(op), (el) => el.child(pill(op)))
        .child(ask(`${path}-${id}-r`, [`Requirement: ${r.title}`, r.body].filter(Boolean).join("\n"))))
      .when(Boolean(r.body), (el) => el.child(md(`${id}-body`, r.body)))
      .children(r.scenarios.map((c, i) => scenario(c, `${id}-${i}`)));
    if (pick) {
      const s = spec.sections[pick.section], at = pick.requirement;
      if (at !== null) return v_flex().w_full().child(requirement(s.requirements[at], s.op, `s${pick.section}-r${at}`));
      return v_flex().w_full().gap(10)
        .when(Boolean(s.title), (el) => el.child(title(`s${pick.section}`, s.title, 13.5, t.muted).flex_none()))
        .when(Boolean(s.op), (el) => el.child(h_flex().child(pill(s.op))))
        .when(Boolean(s.intro), (el) => el.child(md(`s${pick.section}-intro`, s.intro)));
    }
    return v_flex().w_full().gap(14)
      .when(Boolean(spec.intro), (el) => el.child(md("intro", spec.intro)))
      .children(spec.sections.map((s, i) => v_flex().gap(10)
        .when(Boolean(s.title), (el) => el.child(title(`s${i}`, s.title, 13.5, t.muted).flex_none()))
        .when(Boolean(s.op) && !s.requirements.length, (el) => el.child(h_flex().child(pill(s.op))))
        .when(Boolean(s.intro), (el) => el.child(md(`s${i}-intro`, s.intro)))
        .children(s.requirements.map((r, n) => requirement(r, s.op, `s${i}-r${n}`)))));
  }

  // Main specs describe current behavior. Jump to the proposal that changes
  // it before starting work. Multiple changes can touch the same capability.
  relatedChanges(t, item) {
    const delta = "specs/" + item.name + "/spec.md";
    const items = this.data.active.filter(change => change.deltas.includes(delta));
    const pick = (change, cx) => {
      this.tab = "active";
      this.filter = "";
      this.input.set_value("");
      this.at = this.data.active.indexOf(change);
      this.doc = delta;
      this.loadDoc(cx);
    };
    if (!items.length) return div().text_size(12).text_color(t.dim).child("No active changes");
    if (items.length === 1) return this.button(t, "os-related", "View change →", false, cx => pick(items[0], cx))
      .tooltip(items[0].name);
    return this.dropdown(t, {
      id: "os-related", open: Boolean(this.related), onOpen: open => { this.related = open; },
      anchor: "top_right",
      trigger: div().id("os-related-trigger").rounded(6).px(10).py(5).bg(t.selected).text_size(12)
        .text_color(t.foreground).cursor_pointer().child(items.length + " changes ▾"),
      options: items.map(change => ({ key: change.name, label: change.name, pick: cx => pick(change, cx) })),
    });
  }

  reader(t) {
    const item = this.selected();
    if (!item) return this.note(t, this.filter ? "Nothing matches the filter." : "Nothing here.");
    const doc = this.currentDoc();
    const active = this.center && item.kind === "active";
    const spec = this.center && item.kind === "spec";
    const heading = h_flex().flex_none().items_center().gap(8)
      .when(this.split, row => row.child(div().flex_1().min_w(0).truncate().text_size(18).font_semibold().text_color(t.foreground)
        .child(titleOf(item).title)))
      .when(!this.split, row => row.child(div().flex_1().min_w(0)
        .when(active && item.total > 0, el => el.child(this.overall(t, item)))))
      .when(spec && !this.diff, row => row.child(this.relatedChanges(t, item)))
      .when(active && !this.launcher?.form, row => row.child(this.launcher.controls(t, item)));
    const top = v_flex().flex_none().gap(8)
      .when(this.split || spec || (active && !this.launcher.form), el => el.child(heading))
      .when(active && Boolean(this.launcher?.form), el => el.child(this.launcher.panel(t)));
    if (!doc) return v_flex().flex_1().min_w(0).min_h(0)
      .child(top).child(this.note(t, "This change has no documents yet."));
    const text = this.texts.get(doc.path);
    const parsed = text && !this.diff ? this.structured(doc, text) : null;
    const value = parsed?.value;
    const outline = parsed?.outline ?? [];
    const only = this.sectionOf === doc.path && this.section < outline.length ? this.section : null;
    const deltas = this.docs().filter((d) => d.delta), files = this.docs().filter((d) => !d.delta);
    const several = this.docs().length > 1 || deltas.length > 0;
    return v_flex().flex_1().min_w(0).min_h(0).gap(8)
      .when((this.split || active || spec) && !(spec && this.diff), el => el.child(top))
      .child(h_flex().flex_none().gap(3).flex_wrap().items_center()
        .when(spec && this.diff && this.split, row => row.child(div().min_w(0).truncate()
          .text_size(18).font_semibold().text_color(t.foreground).child(titleOf(item).title)))
        .when(several, (row) => row.children(files.map((d) => this.docButton(t, d, d.id === doc.id))))
        .when(several && deltas.length > 0, (row) => row.child(this.specsTab(t, deltas, doc)))
        .child(div().flex_1())
        .when(!!this.markdown, row => row.children([-1, 1].map(d =>
          this.button(t, "os-font-" + d, d < 0 ? "A−" : "A+", false, () => { this.fontStep += d; },
            this.fontStep === (d < 0 ? -2 : 8)).tooltip(d < 0 ? "Smaller text" : "Larger text"))))
        .child(this.diffButton(t))
        .when(this.center && Boolean(find(layout(), "search-editor")), (row) => row.child(
          h_flex().id("os-open-file").flex_none().px(9).py(4).gap(5).items_center().rounded(6).cursor_pointer()
            .text_size(12).text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
            .tooltip(doc.path).on_click(() => this.openFile())
            .child(svg("mods/workspace-chrome/square-pen.svg").size(13)).child("Open file")))
        .when(!this.diff && Boolean(text), (row) => row.child(this.askButton(t))))
      .when(outline.length > 1, (el) => el.child(this.sectionPicker(t, outline.map((o) => o.title), only)))
      .child(this.diff ? this.diff.render(t) : v_flex().id(`os-doc-${doc.path}-${only ?? "all"}`).flex_1().min_h(0).items_center().overflow_y_scrollbar().px(this.compact ? 2 : 12).py(6)
        .child(v_flex().w_full().max_w(this.readWidth).child(text === undefined
          ? div().text_size(12.5).text_color(t.dim).child("Loading…")
          : text === null
            ? div().text_size(12.5).text_color(t.dim).child(`Couldn't read ${doc.path}`)
            : value ? (doc.id === "tasks" ? this.tasksView(t, value, doc.path, only) : this.specView(t, value, doc.path, only === null ? null : outline[only]))
            : this.rich(t, `md-${doc.path}-${only ?? "all"}`, only === null ? withoutTitle(text) : outline[only].text, { ask: doc.path, inset: 26 }))));
  }

  // Copy text in the document first to ask about just that.
  askButton(t) {
    return h_flex().id("os-ask").flex_none().px(9).py(4).gap(5).items_center().rounded(6).cursor_pointer().text_size(12)
      .text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => {
        this.askHere(cx);
        cx.notify();
      })
      .child(svg("mods/openspec-reader/ask.svg").size(13).flex_none())
      .child("Ask");
  }

  note(t, text) {
    return v_flex().flex_1().min_w(0).px(10).items_center().justify_center().text_size(13).text_color(t.muted).child(text);
  }

  categories(t) {
    return h_flex().flex_none().flex_wrap().gap(4).children(TABS.map((tab) => this.tabButton(t, tab)));
  }

  centerHeader(t, where) {
    return h_flex().flex_none().min_w(0).items_center().gap(10).pb(10).border_b_1().border_color(t.border)
      .child(h_flex().id("os-back").flex_none().h(30).px(8).gap(4).items_center().rounded(6).cursor_pointer()
        .text_size(12.5).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
        .tooltip("Return to tabs · Esc").on_click(() => this.dismiss())
        .child(svg("mods/workspace-chrome/chevron-left.svg").size(14))
        .child(this.compact ? "Back" : "Back to tabs"))
      .when(!this.compact, row => row.child(div().flex_none().w(1).h(18).bg(t.border))
        .child(svg("mods/openspec-reader/openspec.svg").size(17).flex_none().text_color(t.accent))
        .child(div().flex_none().text_size(14).font_semibold().text_color(t.foreground).child("OpenSpec")))
      .child(div().id("os-repo").flex_1().min_w(0).truncate().tooltip(this.data?.root || this.folder)
        .text_size(12.5).text_color(t.muted).child(where))
      .when(Boolean(this.data), row => row.child(h_flex().w(Math.min(270, this.width * 0.36)).h(32).px(9).gap(7)
        .items_center().rounded(7).border_1().border_color(t.input)
        .child(svg("mods/workspace-chrome/search.svg").size(14).flex_none().text_color(t.dim))
        .child(Input.new(this.input).flex_1().min_w(0).h_full().text_size(13).text_color(t.foreground))));
  }

  centerBody(t, list, at) {
    const waiting = this.tab === "archived" && !this.data.archiveRead;
    const document = waiting ? this.note(t, "Reading the archive…") : this.reader(t);
    if (!this.split) {
      return v_flex().flex_1().min_h(0).gap(10)
        .child(this.categories(t))
        .when(list.length > 0, el => el.child(this.picker(t, list, at)))
        .child(document);
    }
    const selected = list[at];
    const statuses = this.tab === "active" ? this.launcher.statuses(list) : null;
    if (this.revealed !== selected?.name) {
      this.revealed = selected?.name;
      if (selected) this.entries.scroll_to_item(at);
    }
    return h_flex().flex_1().min_h(0).items_stretch().gap(16)
      .child(v_flex().flex_none().w(this.navWidth).gap(10).pr(10).border_r_1().border_color(t.border)
        .child(this.categories(t))
        .child(v_flex().id("os-entries").flex_1().min_h(0).gap(3).pr(4).overflow_y_scrollbar().track_scroll(this.entries)
          .children(list.map((item, i) => this.row(t, item, i, i === at, statuses?.get(item.name))))))
      .child(document);
  }

  body(t) {
    if (!this.folder) return this.note(t, "Open a project to read its OpenSpec documents.");
    if (this.state === "loading") return this.note(t, "Reading openspec/…");
    if (this.state === "none") return v_flex().flex_1().gap(10).items_center().justify_center()
      .child(svg("mods/openspec-reader/openspec.svg").size(32).text_color(t.dim))
      .child(div().text_color(t.foreground).font_medium().text_size(16).child("No openspec/ folder found"))
      .child(div().text_color(t.muted).child(this.folder))
      .child(this.button(t, "os-refresh", this.busy ? "Checking…" : "Check again", false, (cx) => this.refresh(cx), this.busy));
    if (this.state === "error") return this.note(t, `Couldn't read openspec/: ${this.error}`);
    const list = this.shown();
    const at = Math.min(this.at, list.length - 1);
    if (this.center) return this.centerBody(t, list, at);
    if (this.tab === "archived" && !this.data.archiveRead) return this.note(t, "Reading the archive…");
    if (this.tab !== "active") {
      return v_flex().flex_1().min_h(0).gap(10)
        .when(list.length > 0, (el) => el.child(this.picker(t, list, at)))
        .child(this.reader(t));
    }
    return v_flex().flex_1().min_h(0).gap(12)
      .child(v_flex().id("os-list").flex_none().gap(2).pr(4)
        .when(list.length > LIST_ROWS, (el) => el.h(LIST_H).overflow_y_scrollbar())
        .children(list.map((item, i) => this.row(t, item, i, i === at))))
      .child(this.reader(t));
  }

  get compact() { return this.width > 0 && this.width < 400; }
  get split() { return this.center && this.width >= 760; }
  get navWidth() { return this.split ? Math.min(330, Math.max(270, Math.round(this.width * 0.28))) : 0; }
  get readWidth() { return this.pinned || this.center ? READ_W_FULL : READ_W; }

  toggleDiff(cx) {
    if (this.diff) {
      this.diff.close();
      this.diff = null;
      this.loadDoc(cx, true);
      this.handle?.focus();
    } else if (this.currentDoc()) {
      this.launcher?.cancel();
      this.diff = new DiffView(this);
      this.diff.refresh(cx);
    }
    cx.notify();
  }

  diffButton(t) {
    return h_flex().id("os-diff-toggle").flex_none().h(28).px(8).items_center().gap(6).rounded(6)
      .cursor_pointer().text_size(12.5).text_color(this.diff ? t.foreground : t.muted)
      .when(Boolean(this.diff), el => el.bg(t.selected)).hover(s => s.bg(t.hover))
      .tooltip(this.diff ? "Return to this document · Esc" : "Compare this document with a branch or commit")
      .on_click((_event, cx) => this.toggleDiff(cx))
      .child(svg("mods/workspace-chrome/" + (this.diff ? "file-text" : "git-compare") + ".svg").size(14))
      .child(this.diff ? "Read" : "Git diff");
  }

  render(cx) {
    this.launcher?.observe();
    if (this.launcher?.form && !this.launcher.current(this.launcher.form)) this.launcher.cancel();
    const t = theme();
    const repo = (this.data?.root || this.folder).split("/").pop();
    const where = [repo, this.machine].filter(Boolean).join(" · ");
    const tools = globalThis[Symbol.for("herdr.files-code.reviews")]?.markdownTools;
    const provider = globalThis[Symbol.for("herdr.files-code.markdown")];
    const markdown = tools && provider?.reader ? provider : null;
    const path = this.currentDoc()?.path;
    if (path !== this.readingPath || this.machine !== this.readingOn || this.markdownTools !== tools || this.markdown !== markdown)
      this.releasePages();
    this.readingPath = path;
    this.readingOn = this.machine;
    this.markdownTools = tools;
    this.markdown = markdown;
    this.drawn = new Set();
    const root = v_flex().id("os-root").size_full().min_h(0).p(this.compact ? 8 : 12).gap(10).rounded(10).overflow_hidden()
      .bg(t.background).border_1().border_color(t.border).text_size(13)
      .when(this.center, el => el.track_focus(this.handle))
      .on_size_change((size, cx) => {
        const width = Math.round(size.width / settings().zoom);
        if (width !== this.width) {
          this.width = width;
          cx.notify();
        }
      })
      .on_key_down((e, cx) => {
        const k = e.keystroke;
        if (this.launcher?.form) {
          if (k === "escape") {
            this.launcher.cancel();
            cx.stop_propagation();
            cx.notify();
          }
          return;
        }
        if (k === "escape" && this.asking) {
          this.asking = null;
          cx.stop_propagation();
          return void cx.notify();
        }
        if (k === "escape" && this.diff) {
          cx.stop_propagation();
          return this.toggleDiff(cx);
        }
        if (k === "escape" && (this.center || this.overlay)) {
          cx.stop_propagation();
          return this.dismiss();
        }
        if (this.asking) return;
        const name = k === "down" ? "next"
          : k === "up" ? "prev"
          : k === "right" && !this.filter ? "doc-next"
          : k === "left" && !this.filter ? "doc-prev"
          : k === "shift-right" ? "tab-next"
          : k === "shift-left" ? "tab-prev"
          : null;
        if (!name) return;
        this.act(name, cx);
        cx.stop_propagation();
        cx.notify();
      })
      .child(this.center ? this.centerHeader(t, where) : h_flex().h(36).flex_none().px(12).gap(10).items_center().rounded(9).border_1().border_color(t.border).bg(t.background)
        .child(Input.new(this.input).flex_1().min_w(0).h_full().text_size(13).text_color(t.foreground))
        .when(Boolean(where) && this.width >= 240, (row) => row.child(div().id("os-repo").max_w(this.width * 0.35)
          .truncate().tooltip(where).text_size(12).text_color(t.muted).child(where)))
        .when(Boolean(this.folder || this.pinned), (row) => row.child(this.expandButton(t)))
        .when(Boolean(this.overlay), (el) => el.child(this.closeButton(t))))
      .when(!this.center, el => el.child(this.categories(t)))
      .when(this.showing || checking(), el => el.child(this.body(t)))
      .when(Boolean(this.asking && this.data), (el) => el.child(this.composer(t)))
      .when(this.pending().length > 0, (el) => el.child(this.review(t)));
    for (const [key, page] of this.pages) {
      if (this.drawn.has(key)) page.flush(cx);
      else { page.close(); this.pages.delete(key); }
    }
    return root;
  }
}
