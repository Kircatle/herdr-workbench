// New space on this computer: the home folder (Enter, as before), a folder
// picked or made here, or a machine's stand-in folder (the remote mod).
// Opened as a dialog by the sidebar's +, the + menu's New space and cmd-n.

import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex, InputState, Input } from "gpui-base";
import { exec, home, pickFolder, run, closeOverlay, props, theme, checking } from "herdr";

const I = name => `mods/workspace-chrome/${name}.svg`;
const tilde = path => path === home() ? "~" : path.startsWith(home() + "/") ? "~" + path.slice(home().length) : path;

export default class SpaceNew extends View {
  init(_props, cx) {
    this.at = 0;
    this.making = false;
    this.error = null;
    this.parent = (!checking() && localStorage.getItem("parent")) || home();
    this.handle = cx.focus_handle();
    this.handle.focus();
    this.input = InputState.new({ placeholder: "folder name" });
    this.input.on("submit", (_e, cx) => this.make(cx));
    this.input.on("change", (_e, cx) => { if (this.error) { this.error = null; cx.notify(); } });
    this.input.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => { this.typing = false; cx.notify(); });
  }

  choices() {
    return [
      { id: "home", icon: "mods/space-new/home.svg", name: "Home folder", sub: "~", act: () => this.open(home()) },
      { id: "open", icon: I("folder"), name: "Open folder…", act: cx => this.pick(cx) },
      { id: "make", icon: I("folder-plus"), name: "New folder…", act: cx => this.startMaking(cx) },
      { id: "remote", icon: I("server"), name: "Folder for a remote machine…", sub: "agents here work there",
        act: () => { closeOverlay(props().overlay); run("mod.open", { name: "remote" }); } },
    ];
  }

  open(folder) {
    closeOverlay(props().overlay);
    run("space.new", { folder, machine: "" });
  }

  pick(cx) {
    cx.spawn(async cx => {
      const folder = await pickFolder({ prompt: "Open" }).catch(e => { this.error = String(e); return null; });
      if (folder) this.open(folder);
      else cx.notify();
    });
  }

  startMaking(cx) {
    this.making = true;
    this.at = 2;
    this.input.focus();
    cx.notify();
  }

  changeParent(cx) {
    cx.spawn(async cx => {
      const folder = await pickFolder({ prompt: "Choose" }).catch(() => null);
      if (folder) { this.parent = folder; localStorage.setItem("parent", folder); }
      this.input.focus();
      cx.notify();
    });
  }

  make(cx) {
    const name = this.input.value().trim();
    if (!name) { this.error = "Type a folder name"; cx.notify(); return; }
    const folder = name.startsWith("/") ? name : name === "~" || name.startsWith("~/") ? home() + name.slice(1) : `${this.parent}/${name}`;
    cx.spawn(async cx => {
      const r = await exec("mkdir", ["-p", folder]).catch(e => ({ code: 1, stderr: String(e) }));
      if (r.code === 0) this.open(folder);
      else { this.error = r.stderr.trim() || "Couldn't make the folder"; cx.notify(); }
    });
  }

  key(e, cx) {
    if (e.key === "escape") {
      if (this.making) { this.making = false; this.error = null; this.input.blur(); this.handle.focus(); }
      else closeOverlay(props().overlay);
      cx.stop_propagation();
      cx.notify();
      return;
    }
    if (this.typing || e.modifiers.control || e.modifiers.platform || e.modifiers.alt) return;
    const choices = this.choices();
    if (e.key === "down" || e.key === "up") { this.at = (this.at + (e.key === "down" ? 1 : choices.length - 1)) % choices.length; cx.notify(); }
    else if (e.key === "enter") choices[this.at].act(cx);
    else if (/^[1-4]$/.test(e.key)) choices[Number(e.key) - 1].act(cx);
  }

  row(t, c, i) {
    const on = i === this.at;
    return h_flex().id(`sn-${c.id}`).h(36).px(10).gap(10).flex_none().items_center().rounded(8).cursor_pointer()
      .bg(on ? t.selected : t.popover).hover(s => s.bg(on ? t.selected : t.hover))
      .on_click((_e, cx) => { this.at = i; c.act(cx); })
      .child(svg(c.icon).size(15).text_color(on ? t.foreground : t.muted))
      .child(div().flex_none().text_size(13).text_color(t.foreground).child(c.name))
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(c.sub ?? ""))
      .child(div().text_size(11).text_color(t.dim).child(i === 0 ? "↵" : String(i + 1)));
  }

  maker(t) {
    return v_flex().gap(6).pt(4).pb(2).px(10)
      .child(h_flex().gap(8)
        .child(Input.new(this.input).flex_1().h(32).px(10).items_center().rounded(8).border_1()
          .border_color(this.typing ? t.accent : t.input).bg(t.background).text_size(13).text_color(t.foreground))
        .child(div().id("sn-create").h(32).px(14).flex().items_center().rounded(8).bg(t.solid).text_color(t.solid_foreground)
          .text_size(12.5).font_medium().cursor_pointer().on_click((_e, cx) => this.make(cx)).child("Create")))
      .child(h_flex().gap(6).text_size(12).text_color(t.dim)
        .child(div().child(`in ${tilde(this.parent)}`))
        .child(div().id("sn-parent").text_color(t.muted).cursor_pointer().hover(s => s.text_color(t.foreground))
          .on_click((_e, cx) => this.changeParent(cx)).child("Change…")));
  }

  render() {
    const t = theme();
    return v_flex().id("space-new").track_focus(this.handle).on_key_down((e, cx) => this.key(e, cx))
      .w_full().min_h(0).p(14).gap(2).bg(t.popover).text_color(t.foreground)
      .child(h_flex().items_center().px(4).pb(8)
        .child(div().flex_1().text_size(15).font_semibold().child("New space"))
        .child(div().id("sn-esc").px(6).py(2).rounded(5).text_size(11).text_color(t.dim).cursor_pointer()
          .hover(s => s.bg(t.hover).text_color(t.foreground)).on_click(() => closeOverlay(props().overlay)).child("Esc")))
      .children(this.choices().flatMap((c, i) => c.id === "make" && this.making ? [this.row(t, c, i), this.maker(t)] : [this.row(t, c, i)]))
      .when(Boolean(this.error), el => el.child(div().px(10).pt(6).text_size(12).text_color(t.blocked).child(this.error)));
  }
}
