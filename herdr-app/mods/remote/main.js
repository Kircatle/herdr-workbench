// Work on another machine: pick it, a folder there (its home, one picked or
// made there) and where terminals run. On this computer (the default), agents
// get a local stand-in folder, ~/.herdr/remote/<machine>[@<folder>], whose
// AGENTS.md (CLAUDE.md and GEMINI.md import it) tells them to act on the
// machine through hc; files-code browses the machine's folder for terminals in
// it (shared "remote.folders"). On the machine, it's an ordinary space there.
// Opened as a dialog: `mod.open remote`, or with props { machine, there }.

import { View, div, svg, image } from "gpui-kit";
import { h_flex, v_flex, InputState, Input } from "gpui-base";
import { hc, exec, home, readTextFile, writeTextFile, knownAgents, spaces, run, closeOverlay, props, theme, shared, setShared, checking } from "herdr";

const FOLDERS = "remote.folders";
const KNOWN = "new-menu.agents";
const I = name => `mods/workspace-chrome/${name}.svg`;
const inside = (path, parent) => path === parent || path.startsWith(parent + "/");
const join = (dir, name) => dir === "/" ? "/" + name : `${dir}/${name}`;
const parentOf = path => path.replace(/\/[^/]+$/, "") || "/";
const failed = e => ({ code: 1, stdout: "", stderr: String(e?.message ?? e) });
// A folder's subfolders, one per line: visible ones first, as the shell sorts them.
const LIST = 'cd "$1" || exit 1; for f in * .*; do [ -d "$f" ] && [ "$f" != . ] && [ "$f" != .. ] && printf "%s\\n" "$f"; done';

function standInFolder(machine, root, homeDir) {
  const base = `${home()}/.herdr/remote/${machine}`;
  if (root === homeDir) return base;
  const rel = inside(root, homeDir) ? root.slice(homeDir.length + 1) : root.slice(1) || "root-folder";
  return `${base}@${rel.replace(/\//g, "-").replace(/[^\w.-]/g, "_")}`;
}

function instructions(m, root, homeDir) {
  const on = `--on ${m.name}`;
  const ssh = m.via ? "" : `
- Plain \`ssh ${m.target} '…'\` works too, but prefer hc: no quoting trouble,
  one kept connection.`;
  return `# Working on the machine \`${m.name}\`

<!-- Written by Herdr's remote mod each time this folder is opened. -->

This folder is only a local stand-in on this computer. The task's real files,
programs and services are on the machine **${m.name}**${m.via ? "" : ` (ssh \`${m.target}\`)`},
reached through herdr-core (\`hc\`). Work in \`${root}\` there${root === homeDir ? " (its home)" : `; its home is \`${homeDir}\``}.

- Your own file, search and shell tools act on this computer, not on ${m.name}.
  Don't use them for the machine's files, and don't put project files here.
- Commands on ${m.name}:
  - \`hc exec ${on} --cwd ${root} -- <program> <args…>\`: short commands (60 s,
    \`--timeout\` up to 600), exact output and exit code. No shell: use
    \`sh -c '…'\` for pipes, globs, \`cd\` and \`&&\`.
  - \`hc run ${on} --cwd ${root} "<shell line>"\`: anything long (builds,
    installs, tests). Servers: \`--bg --name <n>\`, then \`hc wait ${m.name}/<t>\`
    and \`hc read ${m.name}/<t>\`.
- Files on ${m.name}:
  - \`hc file read ${on} <path> [--offset N --limit N]\`
  - \`hc file edit ${on} <path> --old '<exact text>' --new '<replacement>'\`
    (repeat pairs; all apply or none)
  - \`hc file write ${on} <path> <<'EOF'\` … \`EOF\` (replaces the whole file, makes folders)
- Remote relative paths start at \`${homeDir}\`; prefer absolute paths.${ssh}
- Ask before anything destructive or disruptive on ${m.name}: deleting data,
  stopping or restarting services, changing ssh, firewall or users. It may be
  a live server.
- More: \`hc --skill\`.
`;
}

async function writeIfChanged(path, text) {
  const current = await readTextFile(path);
  if (current !== text) await writeTextFile(path, text, current);
}

export default class Remote extends View {
  init(p, cx) {
    this.there = Boolean(p?.there);
    this.machines = null;
    this.selected = p?.machine ?? null;
    this.homes = {}; // machine -> its home, null while asking
    this.agents = {}; // "" here, or a machine's name -> the agents installed there
    this.mode = "home"; // "home" | "open" | "new"
    this.browse = null; // { path, dirs, error }: the folder shown when opening or making one
    this.busy = null;
    this.error = null;
    this.handle = cx.focus_handle();
    this.handle.focus();
    this.input = InputState.new({ placeholder: "new folder name" });
    this.input.on("submit", (_e, cx) => this.start(null, cx));
    this.input.on("change", (_e, cx) => { if (this.error) this.error = null; cx.notify(); });
    this.input.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => { this.typing = false; cx.notify(); });
    if (checking()) return;
    if (!this.selected) {
      const shown = spaces().find(s => s.active);
      const standIn = shown && !shown.machine && Object.entries(shared(FOLDERS) ?? {}).find(([f]) => inside(shown.folder, f));
      this.selected = standIn?.[1].machine ?? shown?.machine ?? null;
    }
    cx.spawn(async cx => { await this.refresh(cx); cx.notify(); });
    // Machines added from the Add a machine dialog show up here.
    cx.timer.every(3000, cx => cx.spawn(async cx => { await this.refresh(cx); cx.notify(); }));
  }

  async refresh(cx) {
    const r = await hc(["machine", "ls", "--json"]).catch(() => null);
    try { this.machines = r?.code === 0 ? (JSON.parse(r.stdout).machines ?? []).filter(m => !m.temporary) : []; }
    catch { this.machines = []; }
    if (!this.machines.some(m => m.name === this.selected)) this.selected = this.machines[0]?.name ?? null;
    if (this.selected && !(this.selected in this.homes)) this.load(this.selected, cx);
    this.loadAgents(cx);
  }

  machine() { return this.machines?.find(m => m.name === this.selected) ?? null; }

  load(name, cx) {
    this.homes[name] = null;
    cx.spawn(async cx => {
      const r = await exec("sh", ["-c", 'printf %s "$HOME"'], { on: name, timeout: 20000 }).catch(failed);
      const dir = r.stdout.trim();
      if (r.code === 0 && dir.startsWith("/")) {
        this.homes[name] = dir;
        if (name === this.selected && this.mode !== "home" && !this.browse) this.navigate(dir, cx);
      } else {
        delete this.homes[name];
        if (name === this.selected) this.error = `Couldn't reach ${name}: ${r.stderr.trim() || "no answer"}`;
      }
      cx.notify();
    });
  }

  loadAgents(cx) {
    const key = this.there ? this.selected : "";
    if (key === null || key in this.agents) return;
    this.agents[key] = shared(KNOWN)?.[key] ?? [];
    cx.spawn(async cx => {
      try {
        const found = await knownAgents(key ? { on: key } : undefined);
        this.agents[key] = found;
        setShared(KNOWN, { ...shared(KNOWN), [key]: found });
      } catch { this.agents[key] = "failed"; }
      cx.notify();
    });
  }

  select(name, cx) {
    if (name === this.selected) return;
    this.selected = name;
    this.mode = "home";
    this.browse = null;
    this.error = null;
    if (!(name in this.homes)) this.load(name, cx);
    this.loadAgents(cx);
    cx.notify();
  }

  setThere(there, cx) {
    this.there = there;
    this.loadAgents(cx);
    cx.notify();
  }

  setMode(mode, cx) {
    this.mode = mode;
    this.error = null;
    const homeDir = this.homes[this.selected];
    if (mode !== "home" && !this.browse && homeDir) this.navigate(homeDir, cx);
    if (mode === "new") this.input.focus();
    else { this.input.blur(); this.handle.focus(); }
    cx.notify();
  }

  navigate(path, cx) {
    const name = this.selected, browse = { path, dirs: null, error: null };
    this.browse = browse;
    cx.notify();
    cx.spawn(async cx => {
      const r = await exec("sh", ["-c", LIST, "ls", path], { on: name, timeout: 20000 }).catch(failed);
      if (this.browse !== browse) return;
      if (r.code === 0) browse.dirs = r.stdout.split("\n").filter(Boolean).slice(0, 500);
      else browse.error = r.stderr.trim() || "Couldn't list this folder";
      cx.notify();
    });
  }

  // The folder on the machine the space opens; null until it can be named.
  folder() {
    const homeDir = this.homes[this.selected];
    if (!homeDir) return null;
    if (this.mode === "home" || !this.browse) return this.mode === "new" ? null : homeDir;
    if (this.mode === "open") return this.browse.path;
    const name = this.input.value().trim();
    if (!name) return null;
    return name.startsWith("/") ? name : name === "~" || name.startsWith("~/") ? homeDir + name.slice(1) : join(this.browse.path, name);
  }

  // The stand-in folder with fresh instructions; the files tree maps it to the machine's folder.
  async prepare(m, root, homeDir) {
    const folder = standInFolder(m.name, root, homeDir);
    const made = await exec("mkdir", ["-p", folder]);
    if (made.code !== 0) throw new Error(made.stderr.trim());
    await writeIfChanged(`${folder}/AGENTS.md`, instructions(m, root, homeDir));
    for (const name of ["CLAUDE.md", "GEMINI.md"]) await writeIfChanged(`${folder}/${name}`, "@AGENTS.md\n");
    setShared(FOLDERS, { ...shared(FOLDERS), [folder]: { machine: m.name, root } });
    return folder;
  }

  start(argv, cx) {
    const m = this.machine(), root = this.folder(), homeDir = this.homes[this.selected];
    if (!m || this.busy) return;
    if (!root) {
      this.error = !homeDir ? `Still asking ${m.name} where its home is` : "Type a name for the new folder";
      cx.notify();
      return;
    }
    this.busy = argv ? argv.join(" ") : "terminal";
    this.error = null;
    cx.notify();
    cx.spawn(async cx => {
      try {
        if (this.mode === "new") {
          const r = await exec("mkdir", ["-p", root], { on: m.name }).catch(failed);
          if (r.code !== 0) throw new Error(r.stderr.trim() || "couldn't make the folder");
        }
        const agent = argv ? { argv } : {};
        if (this.there) run("space.new", { machine: m.name, folder: root, ...agent });
        else {
          const folder = await this.prepare(m, root, homeDir);
          const name = root === homeDir ? m.name : `${m.name} · ${root.split("/").pop() || "/"}`;
          run("space.new", { name, folder, machine: "", ...agent });
        }
        closeOverlay(props().overlay);
      } catch (e) {
        this.error = `Couldn't open ${m.name}: ${e?.message ?? e}`;
        this.busy = null;
        cx.notify();
      }
    });
  }

  installed() {
    const list = this.agents[this.there ? this.selected : ""];
    return Array.isArray(list) ? list.filter(a => a.installed) : [];
  }

  key(e, cx) {
    if (e.key === "escape") {
      if (this.typing) { this.input.blur(); this.handle.focus(); }
      else closeOverlay(props().overlay);
      cx.stop_propagation();
      return;
    }
    if (this.typing || e.modifiers.control || e.modifiers.platform || e.modifiers.alt) return;
    if (e.key === "enter") this.start(null, cx);
    else if (/^[1-9]$/.test(e.key)) {
      const agent = this.installed()[Number(e.key) - 1];
      if (agent) this.start(agent.run, cx);
    }
  }

  chip(t, id, label, on, act, { icon, tooltip, trouble } = {}) {
    return h_flex().id(id).h(26).px(10).gap(6).flex_none().items_center().rounded(7).border_1().cursor_pointer()
      .border_color(on ? t.accent : t.border).bg(on ? t.selected : t.popover)
      .text_size(12.5).text_color(trouble ? t.blocked : on ? t.foreground : t.muted)
      .hover(s => s.bg(on ? t.selected : t.hover).text_color(trouble ? t.blocked : t.foreground))
      .on_click((_e, cx) => act(cx))
      .when(Boolean(tooltip), el => el.tooltip(tooltip))
      .when(Boolean(icon), el => el.child(svg(icon).size(13)))
      .child(label);
  }

  line(t, label, content) {
    return h_flex().gap(10).items_start().pt(12)
      .child(div().w(62).flex_none().pt(5).text_size(11.5).font_medium().text_color(t.dim).child(label))
      .child(content.flex_1().min_w(0));
  }

  dirRow(t, id, label, icon, path) {
    return h_flex().id(id).h(24).px(8).gap(7).flex_none().items_center().rounded(6).cursor_pointer()
      .text_size(12.5).hover(s => s.bg(t.hover))
      .on_click((_e, cx) => this.navigate(path, cx))
      .child(svg(I(icon)).size(13).text_color(t.muted))
      .child(div().flex_1().min_w(0).truncate().child(label));
  }

  browser(t) {
    const b = this.browse;
    if (!b) return div().pt(6).text_size(12).text_color(t.dim).child("Asking the machine…");
    const rows = b.path === "/" ? [] : [this.dirRow(t, "rm-up", "Up", "chevron-left", parentOf(b.path))];
    (b.dirs ?? []).forEach((d, i) => rows.push(this.dirRow(t, `rm-dir-${i}`, d, "folder", join(b.path, d))));
    const note = b.error || (b.dirs === null ? "Loading…" : b.dirs.length ? "" : "No folders inside");
    return v_flex().id("rm-browse").mt(6).h(150).overflow_y_scroll().rounded(8).border_1().border_color(t.border).bg(t.background).p(3)
      .children(rows)
      .when(Boolean(note), el => el.child(div().px(8).py(5).text_size(12).text_color(b.error ? t.blocked : t.dim).child(note)));
  }

  startRow(t, id, icon, name, argv, hint) {
    const label = argv ? argv.join(" ") : "terminal", busy = this.busy === label;
    const enabled = Boolean(this.machine()) && !this.busy;
    return h_flex().id(`rm-start-${id}`).h(30).px(9).gap(10).flex_none().items_center().rounded(7)
      .text_color(enabled || busy ? t.foreground : t.dim)
      .when(enabled, el => el.cursor_pointer().hover(s => s.bg(t.selected)).on_click((_e, cx) => this.start(argv, cx)))
      .child(icon).child(div().flex_1().child(name))
      .child(busy ? svg(I("spinner")).size(12).text_color(t.working).spin(900) : div().text_size(11).text_color(t.dim).child(hint));
  }

  render() {
    const t = theme(), m = this.machine(), homeDir = this.homes[this.selected];
    const root = this.folder(), agents = this.installed(), list = this.agents[this.there ? this.selected : ""];
    const machines = h_flex().gap(6).flex_wrap()
      .children((this.machines ?? []).map(x => {
        const trouble = x.state && x.state !== "connected" ? (x.why || x.state.replace(/_/g, " ")) : "";
        return this.chip(t, `rm-machine-${x.name}`, x.name, x.name === this.selected, cx => this.select(x.name, cx),
          { icon: I("server"), tooltip: trouble || (x.target !== x.name ? x.target : ""), trouble: Boolean(trouble) });
      }))
      .child(this.chip(t, "rm-add", "Add…", false, () => run("mod.open", { name: "machine-add" }), { icon: I("plus") }));
    const folder = v_flex()
      .child(h_flex().gap(6).flex_wrap()
        .child(this.chip(t, "rm-home", "Home", this.mode === "home", cx => this.setMode("home", cx), { icon: "mods/space-new/home.svg" }))
        .child(this.chip(t, "rm-open", "Open folder…", this.mode === "open", cx => this.setMode("open", cx), { icon: I("folder") }))
        .child(this.chip(t, "rm-new", "New folder…", this.mode === "new", cx => this.setMode("new", cx), { icon: I("folder-plus") })))
      .when(this.mode === "new", el => el.child(Input.new(this.input).mt(8).h(30).px(10).items_center().rounded(8).border_1()
        .border_color(this.typing ? t.accent : t.input).bg(t.background).text_size(13).text_color(t.foreground)))
      .when(this.mode !== "home", el => el.child(this.browser(t)))
      .child(div().pt(6).text_size(12).text_color(root ? t.muted : t.dim).truncate()
        .child(!m ? "" : !homeDir ? `Asking ${m.name}…` : root ? root : `${this.browse?.path ?? homeDir}/…`));
    const where = v_flex()
      .child(h_flex().gap(6).flex_wrap()
        .child(this.chip(t, "rm-here", "This computer", !this.there, cx => this.setThere(false, cx), { icon: I("monitor") }))
        .child(this.chip(t, "rm-there", m?.name ?? "The machine", this.there, cx => this.setThere(true, cx), { icon: I("server") })))
      .child(div().pt(6).text_size(12).line_height("17px").text_color(t.dim)
        .child(this.there ? `Terminals and agents run on ${m?.name ?? "the machine"} itself.`
          : `Agents run here and work on ${m?.name ?? "the machine"} over ssh through hc; Files shows the folder there.`));
    return v_flex().id("remote").track_focus(this.handle).on_key_down((e, cx) => this.key(e, cx))
      .w_full().min_h(0).p(18).bg(t.popover).text_color(t.foreground)
      .child(h_flex().items_center()
        .child(div().flex_1().text_size(15).font_semibold().child("Work on a machine"))
        .child(div().id("rm-esc").px(6).py(2).rounded(5).text_size(11).text_color(t.dim).cursor_pointer()
          .hover(s => s.bg(t.hover).text_color(t.foreground)).on_click(() => closeOverlay(props().overlay)).child("Esc")))
      .child(this.line(t, "Machine", this.machines?.length === 0
        ? v_flex().gap(6).child(div().pt(5).text_size(12.5).text_color(t.dim).child("No machines yet: Herdr reaches one over ssh and copies herdr-core there.")).child(h_flex().child(machines))
        : machines))
      .when(Boolean(m), el => el.child(this.line(t, "Folder", folder)).child(this.line(t, "Run on", where)))
      .child(div().pt(14).pb(4).text_size(11.5).font_medium().text_color(t.dim).child("Start"))
      .child(v_flex().id("rm-agents").max_h(240).min_h(0).flex_shrink(1).overflow_y_scroll().text_size(12.8)
        .child(this.startRow(t, "terminal", svg("icons/shell.svg").size(14), "Terminal", null, this.typing ? "" : "↵"))
        .children(agents.map((a, i) => this.startRow(t, a.key, a.tint ? svg(a.icon).size(14).text_color(t.foreground) : image(a.icon).size(14),
          a.name, a.run, i < 9 && !this.typing ? String(i + 1) : "")))
        .when(Boolean(m) && !agents.length, el => el.child(div().px(9).py(6).text_size(12).text_color(t.dim)
          .child(list === "failed" ? "Could not check installed agents" : list?.length ? `No agents installed on ${this.there ? m.name : "this computer"}` : "Checking installed agents…"))))
      .when(Boolean(this.error), el => el.child(div().pt(10).text_size(12).text_color(t.blocked).child(this.error)));
  }
}
