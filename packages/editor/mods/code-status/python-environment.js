import { div } from "gpui-kit";
import { h_flex, v_flex, Input, InputState } from "gpui-base";
import { appHome, closeOverlay, exec, pickFolder, props, readTextFile, setShared, shared } from "herdr";

const STORE = "files-code.pythonEnvironments";
const key = (root, on) => JSON.stringify([on ?? null, root]);
export const selectedEnvironment = (root, on) => shared(STORE)?.[key(root, on)];
export const environmentLabel = env => env ? ["Python", env.version, "(" + env.name + ")"].filter(Boolean).join(" ") : "Select Python environment";

export async function environmentRequest(op, root, on, ...args) {
  const helper = appHome() + "/mods/files-code/assets/python_env.py";
  const script = on ? ["-c", await readTextFile(helper)] : [helper];
  const result = await exec("python3", ["-IB", ...script, op, root, ...args], { cwd: root, on, timeout: 8000 });
  if (result.code !== 0) throw new Error(result.stderr.trim() || "Could not read Python environments.");
  return JSON.parse(result.stdout);
}

export class EnvironmentMenu {
  constructor(project, cx) {
    this.project = project;
    this.active = selectedEnvironment(project.root, project.on);
    this.envs = [];
    this.index = 0;
    this.handle = cx.focus_handle();
    this.input = InputState.new({ placeholder: "Environment folder or interpreter path" });
    this.input.on("submit", (_e, cx) => this.submit(cx));
    this.input.on("change", (_e, cx) => { this.error = ""; cx.notify(); });
    cx.timer.after(0, () => { if (!this.closed) this.input.focus(); });
    this.loading = true;
    cx.spawn(async cx => {
      try {
        this.envs = await environmentRequest("list", project.root, project.on);
      } catch (e) { this.error = String(e).replace(/^Error: /, ""); }
      if (this.active && !this.envs.some(env => env.folder === this.active.folder)) this.envs.push(this.active);
      this.index = this.active ? this.envs.findIndex(env => env.folder === this.active.folder) + 1 : 0;
      this.loading = false;
      cx.notify();
    });
  }

  save(env) {
    if (this.closed) return;
    const { root, on } = this.project;
    const next = { ...shared(STORE) };
    if (env) next[key(root, on)] = env;
    else delete next[key(root, on)];
    setShared(STORE, next);
    closeOverlay(props().overlay);
  }

  submit(cx) {
    if (this.busy) return;
    const path = this.input.value().trim();
    if (path) this.select(path, cx);
    else if (!this.loading) this.rows()[this.index]?.action(cx);
  }

  select(path, cx) {
    if (this.busy || !path) return;
    const { root, on } = this.project;
    this.busy = true;
    cx.spawn(async cx => {
      try { this.save(await environmentRequest("select", root, on, path)); }
      catch (e) { this.error = String(e).replace(/^Error: /, ""); }
      this.busy = false;
      cx.notify();
    });
  }

  browse(cx) {
    cx.spawn(async cx => {
      try {
        const folder = await pickFolder({ prompt: "Select Python environment" });
        if (folder) this.select(folder, cx);
      } catch (e) { this.error = String(e).replace(/^Error: /, ""); cx.notify(); }
    });
  }

  rows() {
    const auto = this.project.automatic;
    return [
      { title: "Automatic", detail: auto?.interpreter ?? "Language server default", active: !this.active, action: () => this.save(null) },
      ...this.envs.map(env => ({ title: environmentLabel(env), detail: env.interpreter,
        active: env.folder === this.active?.folder, action: cx => this.select(env.folder, cx) })),
      ...(!this.project.on ? [{ title: "Browse folders…", action: cx => this.browse(cx) }] : []),
    ];
  }

  render(t) {
    const rows = this.rows();
    return v_flex().id("python-environment-picker").track_focus(this.handle).w_full().max_h(420).min_h(0).p(12).gap(5)
      .bg(t.popover).text_color(t.foreground).on_key_down((e, cx) => {
        if (e.key === "escape") closeOverlay(props().overlay);
        else if (this.busy || this.loading) return;
        else if (e.key === "down" || e.key === "up")
          this.index = (this.index + (e.key === "down" ? 1 : -1) + rows.length) % rows.length;
        else return;
        cx.stop_propagation(); cx.notify();
      })
      .child(div().px(6).text_size(15).font_semibold().child("Select Python environment"))
      .child(div().px(6).pb(4).truncate().tooltip(this.project.root).text_size(12).text_color(t.muted).child(this.project.root))
      .child(h_flex().px(4).pb(5).items_center().gap(6)
        .child(Input.new(this.input).flex_1().min_w(0).h(32).px(8).items_center().rounded(4).border_1().border_color(t.input).bg(t.background).text_size(13))
        .child(div().id("python-environment-use").px(9).py(5).rounded(4).bg(t.solid).text_color(t.solid_foreground)
          .cursor_pointer().on_click((_e, cx) => this.submit(cx)).child("Select")))
      .child(v_flex().id("python-environment-options").max_h(254).min_h(0).overflow_y_scroll()
        .children(rows.map((row, i) => h_flex().id("python-environment-" + i).h(30).flex_none().px(7).gap(6).items_center().rounded(4)
          .bg(i === this.index ? t.selected : t.popover).hover(s => s.bg(t.hover)).cursor_pointer()
          .on_click((_e, cx) => { if (!this.busy) { this.index = i; row.action(cx); } })
          .child(div().w(14).text_color(t.accent).child(row.active ? "✓" : ""))
          .child(div().flex_none().text_size(13).child(row.title))
          .child(div().min_w(0).flex_1().truncate().tooltip(row.detail ?? row.title).text_size(11.5).text_color(t.muted).child(row.detail ?? "")))))
      .when(Boolean(this.error || this.loading), el => el.child(div().px(6).text_size(12).text_color(this.error ? t.blocked : t.muted)
        .child(this.error || "Finding environments…")));
  }
}
