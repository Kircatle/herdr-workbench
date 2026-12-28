import { div, image, svg } from "gpui-kit";
import { h_flex, v_flex, TextareaState, Textarea } from "gpui-base";
import { agents, exec, knownAgents, notify, panes, run, shared, spaces } from "herdr";
import { MODES, defaultMode, initialTask, launchTarget, launchedPane, linkableAgents, linkKey } from "./launch.js";
import { agentName } from "./ask.js";

const STATUS = { working: "Working", blocked: "Needs input", done: "Done", idle: "Idle" };
const active = () => spaces().find(s => s.active);
const message = e => String(e?.message ?? e).slice(0, 180);
const storageKey = key => "agent:" + key;

// A preview is bound to one change and one space. Starting a new tab is the
// only action here that submits text. Linking an existing agent is navigation.
export class AgentLauncher {
  constructor(reader) {
    this.reader = reader;
    this.prompt = TextareaState.new({ rows: 4, placeholder: "First message to the agent…" });
    this.prompt.set_auto_grow(4, 8);
    this.prompt.on("change", (_event, cx) => cx.notify());
    this.form = null;
    this.pending = null;
  }

  target() {
    const r = this.reader;
    return launchTarget(active(), r.machine, r.data?.root, shared("remote.folders"));
  }

  current(f) {
    if (!f || f !== this.form || !this.reader.inProject()) return false;
    const item = this.reader.selected(), target = this.target();
    return target && target.folder === f.target.folder && item?.kind === "active"
      && linkKey(target, item.name) === f.key;
  }

  cancel() {
    if (!this.form) return;
    this.form = null;
    this.prompt.blur();
    this.prompt.set_value("");
  }

  prepare(cx, mode) {
    const item = this.reader.selected(), target = this.target();
    if (!defaultMode(item) || !this.reader.inProject() || this.pending || this.form) return;
    if (!target) {
      notify({ title: "Open the project in a matching space", body: "The editor and the agent would run on different machines.", level: "warning" });
      return;
    }
    const name = item.name;
    const linked = this.linked(target, name);
    if (linked) return this.open(linked);
    const doc = this.reader.currentDoc();
    const f = this.form = { key: linkKey(target, name), target, name, mode: mode ?? defaultMode(item),
      spec: doc?.delta ? doc.id : null, drafts: {}, programs: [], loading: true, menu: false, choice: null };
    this.prompt.set_value(initialTask(target, name, f.mode, f.spec));
    cx.spawn(async cx => {
      try {
        const found = await knownAgents({ on: target.on });
        if (!this.current(f)) return;
        f.programs = found.filter(a => a.installed && a.run?.length);
        f.choice ??= f.programs[0] ?? null;
      } catch (e) {
        f.error = "Could not check agents. " + message(e);
      }
      f.loading = false;
      cx.notify();
    });
  }

  setMode(f, mode) {
    if (f !== this.form || f.busy) return;
    f.drafts[f.mode] = this.prompt.value();
    f.mode = mode;
    this.prompt.set_value(f.drafts[mode] ?? initialTask(f.target, f.name, mode, f.spec));
  }

  // Called on Herdr's model updates. After tab.new, remember the exact new
  // pane even if the user later renames the tab. Store no messages or argv.
  observe() {
    const p = this.pending;
    if (!p) return;
    const pane = launchedPane(p, spaces(), panes());
    if (pane) {
      localStorage.setItem(storageKey(p.key), pane.pane);
      this.pending = null;
    }
  }

  linked(target, name) {
    if (!target) return null;
    const pane = localStorage.getItem(storageKey(linkKey(target, name)));
    if (!pane) return null;
    const match = panes().find(p => p.pane === pane && p.terminal);
    return match && active()?.tabs.some(t => t.id === match.tab) ? match : null;
  }

  // One pane snapshot per list, even in projects with many active changes.
  statuses(items) {
    const target = this.target(), result = new Map();
    if (!target) return result;
    const tabs = new Set(active().tabs.map(t => t.id));
    const live = new Map(panes().filter(p => tabs.has(p.tab) && p.terminal).map(p => [p.pane, p.status]));
    for (const item of items) {
      const id = localStorage.getItem(storageKey(linkKey(target, item.name)));
      const status = live.get(id);
      if (STATUS[status]) result.set(item.name, { color: status, label: STATUS[status] });
    }
    return result;
  }

  open(pane) {
    this.reader.dismiss();
    run("tab.select", { id: pane.tab });
    run("pane.focus", { pane: pane.pane });
  }

  existing(f) {
    return linkableAgents(f.target, agents(), panes());
  }

  start(cx) {
    const f = this.form;
    if (!this.current(f) || !f.choice || f.busy || this.pending) return;
    if (f.choice.pane) {
      const agent = this.existing(f).find(a => a.pane === f.choice.pane && a.address === f.choice.address);
      if (!agent) {
        f.error = "That agent is no longer in this project. Choose another.";
        return;
      }
      localStorage.setItem(storageKey(f.key), agent.pane);
      this.cancel();
      return;
    }
    const task = this.prompt.value().trim();
    if (!task || !f.programs.includes(f.choice)) return;
    f.busy = true;
    f.error = null;
    const { target, name, choice } = f;
    cx.spawn(async cx => {
      try {
        // A remote scan may be seconds old. Never launch a stale selection
        // after an archive, a workspace switch or a cancelled preview.
        const r = await exec("sh", ["-c", 'test -d "openspec/changes/$1"', "sh", name],
          { on: target.machine, cwd: target.root, timeout: 10000 });
        if (!this.current(f)) return;
        if (r.code !== 0) {
          this.reader.stale = true;
          throw new Error("Change no longer available. Refresh OpenSpec.");
        }
        const title = name + " · OpenSpec";
        const before = new Set(active().tabs.map(t => t.id));
        const pending = this.pending = { target, title, before, key: f.key };
        run("tab.new", { space: target.space, folder: target.folder, name: title, argv: choice.run, task, focus: true });
        this.cancel();
        this.reader.dismiss();
        this.observe();
        cx.notify();
        // A failed launch must not leave the reader waiting forever.
        await cx.sleep(15000);
        if (this.pending === pending) {
          this.observe();
          if (this.pending === pending) this.pending = null;
          cx.notify();
        }
      } catch (e) {
        this.pending = null;
        f.error = message(e);
        f.busy = false;
        cx.notify();
      }
    });
  }

  controls(t, item) {
    const target = this.target(), r = this.reader, linked = this.linked(target, item.name);
    const mode = defaultMode(item);
    const held = this.pending && target && this.pending.key === linkKey(target, item.name);
    if (held) return div().text_color(t.dim).child("Starting…");
    if (linked) {
      const status = STATUS[linked.status] ?? "Open tab";
      const label = linked.program?.agent ? linked.program.name : "Agent";
      return h_flex().gap(3).items_center().flex_none()
        .child(h_flex().id("os-agent-open").h(26).px(8).gap(6).items_center().rounded(6).cursor_pointer()
          .bg(t.selected).hover(s => s.bg(t.hover)).tooltip("Go to the linked tab")
          .on_click(() => this.open(linked))
          .child(div().size(7).rounded(4).bg(t[linked.status] ?? t.dim))
          .child(div().text_color(t.foreground).text_size(12).child(r.compact ? status : label + " · " + status + " ↗")))
        .child(div().id("os-unlink").px(6).py(3).rounded(5).text_color(t.dim).cursor_pointer()
          .hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip("Unlink without closing the tab")
          .on_click((_e, cx) => {
            localStorage.removeItem(storageKey(linkKey(target, item.name)));
            cx.notify();
          }).child("×"));
    }
    return r.button(t, "os-prepare", MODES[mode] + "…", true, cx => this.prepare(cx), Boolean(this.pending))
      .tooltip("Choose an agent to explore, implement or verify this change");
  }

  panel(t) {
    const r = this.reader, f = this.form, picked = f.choice;
    const linking = Boolean(picked?.pane);
    const entries = [...f.programs, ...this.existing(f)];
    const label = a => a.pane ? "Link · " + agentName(a) : "New · " + a.name;
    const icon = picked?.pane ? picked.program : picked;
    const where = (f.target.machine ? f.target.machine + " · " : "") + f.target.root;
    const picker = entries.length ? r.dropdown(t, {
      id: "os-launch-agent", open: f.menu, onOpen: v => { f.menu = v; },
      trigger: h_flex().id("os-launch-agent-trigger").h(28).px(9).gap(6).items_center().rounded(6)
        .border_1().border_color(t.input).cursor_pointer().hover(s => s.bg(t.hover))
        .when(Boolean(icon?.icon), el => el.child(icon.tint ? svg(icon.icon).size(14).text_color(t.foreground) : image(icon.icon).size(14)))
        .child(div().max_w(170).truncate().text_size(12).text_color(t.foreground).child(picked ? label(picked) : "Choose agent"))
        .child(svg("mods/workspace-chrome/chevron-down.svg").size(11).text_color(t.dim)),
      options: entries.map(a => ({
        key: a.pane ?? a.key, label: label(a), date: a.pane ? STATUS[a.status] : null,
        chosen: a.pane ? a.pane === picked?.pane : a === picked,
        pick: () => { if (!f.busy) { f.choice = a; f.error = null; } },
      })),
    }) : div().text_color(t.muted).text_size(12).child(f.loading ? "Finding agents…" : "No agents found in this space");
    return v_flex().id("os-launch").flex_none().p(10).gap(8).bg(t.raised).rounded(9).border_1().border_color(t.border)
      .child(h_flex().flex_wrap().items_center().gap(6)
        .child(picker)
        .when(!linking, el => el.child(div().flex_1()).children(Object.entries(MODES).map(([key, text]) =>
          r.docButton(t, { id: "mode-" + key, label: text }, key === f.mode, () => this.setMode(f, key))))))
      .child(div().id("os-launch-path").truncate().tooltip(where).text_size(12).text_color(t.muted)
        .child(linking ? "Link this session without sending a message." : where))
      .when(!linking, el => el.child(Textarea.new(this.prompt).w_full().px(10).py(8).rounded(7).border_1()
        .border_color(t.input).bg(t.background).text_size(13).text_color(t.foreground)))
      .when(Boolean(f.error), el => el.child(div().text_size(12).text_color(t.ansi1).child(f.error)))
      .child(h_flex().flex_wrap().gap(7).items_center()
        .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.muted)
          .child(linking ? "" : f.mode === "implement" ? "Agent can edit project files" : "Requests a read-only review"))
        .child(r.button(t, "os-cancel", "Cancel", false, () => this.cancel()))
        .child(r.button(t, "os-start", linking ? "Link agent" : f.busy ? "Starting…" : "Start agent", true,
          cx => this.start(cx), Boolean(f.busy || !picked || (!linking && !this.prompt.value().trim())))));
  }
}
