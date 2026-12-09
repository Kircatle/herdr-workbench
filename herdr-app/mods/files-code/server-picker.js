import { div } from "gpui-kit";
import { h_flex, v_flex, Input, InputState } from "gpui-base";
import { appHome, closeOverlay, exec, props, readTextFile, setShared, shared } from "herdr";
import { absolute, canResolve, configuredServers } from "./navigation.js";

const STORE = "files-code.languageServers";
export const pinnedServer = key => shared(STORE)?.[key]?.id ?? null;

export async function languageOptions(target, cache) {
  const { root, on, file, pythonRoot } = target;
  const path = absolute(root, file);
  const profiles = await configuredServers(path);
  if (!profiles.length && !canResolve(path)) return null;
  const commands = [...new Set(profiles.map(p => p.command[0]))];
  const signature = JSON.stringify([path, commands]);
  if (cache.signature !== signature || Date.now() >= cache.expires) {
    const helper = appHome() + "/mods/files-code/definition.py";
    const script = on ? ["-c", await readTextFile(helper)] : [helper];
    const result = await exec("python3", ["-IB", ...script, "--server-options", root, path, JSON.stringify(commands)],
      { cwd: root, on, timeout: 8000 });
    if (result.code !== 0) throw new Error(result.stderr.trim() || "Could not find language servers.");
    cache.discovery = JSON.parse(result.stdout);
    cache.signature = signature;
    cache.expires = Date.now() + 60000;
  }
  const { options, installed, language, automatic } = cache.discovery;
  const project = pythonRoot || cache.discovery.root;
  const key = JSON.stringify([on ?? null, project, canResolve(path) ? language : profiles[0].languageId]);
  const custom = profiles.map(server => {
    const preset = options.find(row => JSON.stringify(row.server.command) === JSON.stringify(server.command));
    const label = server.name || preset?.label || server.command[0].split(/[\\/]/).pop();
    return { id: "profile:" + JSON.stringify([server.languageId, server.name || server.command]), presetId: preset?.id,
      label, detail: server.command.join(" "), available: installed[server.command[0]], server };
  });
  const rows = [...custom, ...options.filter(option => !custom.some(row =>
    JSON.stringify(option.server.command) === JSON.stringify(row.server.command)))];
  const defaultRow = custom[0] ?? options.find(row => row.id === automatic);
  const pinned = pinnedServer(key);
  const selected = pinned && (rows.find(row => row.id === pinned) ?? custom.find(row => row.presetId === pinned));
  return { key, project, pinned, rows, defaultRow, selected, effective: selected ?? defaultRow };
}

export class ServerPicker {
  constructor(target, cx) {
    this.target = target;
    this.handle = cx.focus_handle();
    this.input = InputState.new({ placeholder: "Filter language servers…" });
    this.input.on("change", (_e, cx) => { this.index = this.rows().findIndex(row => row.available); cx.notify(); });
    this.input.on("submit", () => this.choose(this.rows()[this.index]));
    this.index = 0;
    cx.timer.after(0, () => { if (!this.closed) this.input.focus(); });
    cx.spawn(async cx => {
      try {
        this.list = await languageOptions(target, {});
        if (this.closed) return;
        if (!this.list) throw new Error("No language servers configured for this file.");
        const rows = this.rows();
        const active = rows.findIndex(row => row.active && row.available);
        this.index = active >= 0 ? active : rows.findIndex(row => row.available);
      } catch (error) { this.error = String(error).replace(/^Error: /, ""); }
      if (!this.closed) cx.notify();
    });
  }

  rows() {
    if (!this.list) return [];
    const { selected, defaultRow, rows } = this.list;
    const fallback = defaultRow ? defaultRow.label + (defaultRow.available ? "" : " · Not installed") : "No server found";
    const query = this.input.value().trim().toLowerCase();
    return [
      { id: null, label: "Automatic", detail: fallback, available: true, active: !selected },
      ...rows.map(row => ({ ...row, active: row === selected,
        detail: !row.available ? "Not installed" : row.detail ?? row.server.command?.join(" ") ?? "Built-in language service" })),
    ].filter(row => (row.label + " " + row.detail).toLowerCase().includes(query));
  }

  choose(row) {
    if (this.closed || !row?.available) return;
    const next = { ...shared(STORE) };
    if (row.id) next[this.list.key] = { id: row.id, label: row.label };
    else delete next[this.list.key];
    setShared(STORE, next);
    closeOverlay(props().overlay);
  }

  render(t) {
    const rows = this.rows();
    const notice = this.error || (!this.list ? "Finding language servers…" : !rows.length ? "No matching servers" : "");
    return v_flex().id("language-server-picker").track_focus(this.handle).w_full().max_h(440).min_h(0).p(12).gap(6)
      .bg(t.popover).text_color(t.foreground).on_key_down((event, cx) => {
        if (event.key === "escape") closeOverlay(props().overlay);
        else if (event.key === "down" || event.key === "up") {
          const step = event.key === "down" ? 1 : -1;
          for (let n = 0; n < rows.length; n++) {
            this.index = (this.index + step + rows.length) % rows.length;
            if (rows[this.index].available) break;
          }
        } else return;
        cx.stop_propagation(); cx.notify();
      })
      .child(div().px(6).text_size(15).font_semibold().child("Select language server"))
      .child(div().px(6).truncate().text_size(12).text_color(t.muted).child(this.list?.project ?? this.target.pythonRoot ?? this.target.root))
      .child(Input.new(this.input).min_h(31).px(8).items_center().rounded(4).border_1().border_color(t.input).bg(t.background).text_size(13))
      .child(v_flex().id("language-server-options").max_h(290).min_h(0).overflow_y_scroll()
        .children(rows.map((row, i) => h_flex().id("language-server-" + i).h(30).flex_none().gap(8).px(7).items_center().rounded(4)
          .bg(i === this.index && row.available ? t.selected : t.popover)
          .when(row.available, el => el.cursor_pointer().hover(s => s.bg(t.hover)).on_click(() => this.choose(row)))
          .child(div().w(14).text_color(t.accent).child(row.active ? "✓" : ""))
          .child(div().text_size(13).text_color(row.available ? t.foreground : t.muted).child(row.label))
          .child(div().min_w(0).flex_1().truncate().tooltip(row.detail).text_size(11.5).text_color(t.muted).child(row.detail)))))
      .when(Boolean(notice), el => el.child(div().px(6).text_size(12).text_color(this.error ? t.blocked : t.muted).child(notice)));
  }

  close() { this.closed = true; this.input.release(); }
}
