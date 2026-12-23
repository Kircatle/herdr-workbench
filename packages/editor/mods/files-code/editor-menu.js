import { div } from "gpui-kit";
import { h_flex, v_flex, Popup } from "gpui-base";
import { run, settings, window } from "herdr";

// The popup stays in the editor copy that owns the selection and undo stack.
export class EditorMenu {
  constructor(owner, x, y) {
    this.owner = owner;
    this.edit = owner.edit;
    this.index = -1;
    this.x = x;
    this.y = y;
  }

  static open(owner, e, semantic, cx) {
    const { edit, rich } = owner;
    if (!edit || edit.closed) return;
    const zoom = settings().zoom || 1;
    const menu = new EditorMenu(owner, e.local_position.x / zoom, e.local_position.y / zoom);
    // Text view owns its hit testing (including folds). In Symbol view the
    // event is relative to the viewport, while pointAt uses content offsets.
    if (semantic) {
      const scroll = rich.scroll.offset();
      const x = menu.x + scroll.x, y = menu.y + scroll.y;
      if (rich.inPeek(y)) return;
      const { row, offset } = rich.pointAt(x, y, true);
      const pos = menu.position = rich.lineStart(row) + offset;
      const { start, end } = edit.state.selected_range();
      if (pos < start || pos > end) {
        rich.anchor = rich.end = pos;
        edit.state.set_selected_range({ start: pos, end: pos });
      }
    }
    cx.stop_propagation();
    if (owner.paneId && !owner.selected()) run("pane.focus", { pane: owner.paneId });
    owner.completion?.dismiss(cx);
    rich.dismiss(cx);
    owner.cancelReferences();
    owner.editorMenu = menu;
    owner.handle.focus();
    cx.notify();
  }

  rows() {
    const { start, end } = this.edit.state.selected_range();
    const mac = window()?.platform === "macos", mod = mac ? "⌘" : "Ctrl+";
    return [
      { id: "cut", label: "Cut", hint: mod + "X", disabled: start === end },
      { id: "copy", label: "Copy", hint: mod + "C", disabled: start === end },
      { id: "paste", label: "Paste", hint: mod + "V" },
      { id: "all", label: "Select All", hint: mod + "A" },
      ...(this.edit.comment ? [{ id: "comment", label: "Toggle Comment", hint: mod + "/" }] : []),
      { id: "find", label: "Find in File…", hint: mod + "F", rule: true },
      { id: "replace", label: "Replace in File…", hint: mac ? "⌘⌥F" : "Ctrl+H" },
      ...(this.owner.rich.canNavigate ? [
        { id: "definition", label: "Go to Definition", hint: "F12" },
        { id: "references", label: "Find All References", hint: mac ? "⇧F12" : "Shift+F12" },
      ] : []),
      { id: "path", label: "Copy Path", rule: true },
      { id: "save", label: "Save", hint: mod + "S", disabled: !this.edit.dirty || this.edit.saving },
    ];
  }

  close(cx) {
    if (this.owner.editorMenu !== this) return;
    this.owner.editorMenu = null;
    cx.notify();
  }

  choose(row, cx) {
    const { owner, edit } = this;
    if (row?.disabled || owner.editorMenu !== this || owner.edit !== edit || edit.closed) return;
    this.close(cx);
    if (owner.paneId && !owner.selected()) return;
    const { state } = edit;
    state.focus();
    const { start, end } = state.selected_range();
    switch (row?.id) {
      case "cut":
      case "copy":
        if (start === end) return;
        cx.write_to_clipboard(state.value().slice(start, end));
        if (row.id === "cut") state.replace("");
        break;
      case "paste": {
        const text = cx.read_from_clipboard();
        if (text) state.replace(text.replace(/\r\n?/g, "\n"));
        break;
      }
      case "all": owner.rich.selectAll(cx); break;
      case "comment": edit.toggleComment(); break;
      case "find": owner.openFind(cx); break;
      case "replace": owner.openFind(cx, true); break;
      case "definition":
      case "references":
        // Navigate from the clicked symbol even inside a larger selection.
        if (this.position != null) state.set_selected_range({ start: this.position, end: this.position });
        owner.jump(cx, row.id);
        break;
      case "path": cx.write_to_clipboard(edit.path); break;
      case "save": edit.save(cx); break;
    }
  }

  key(e, cx) {
    const rows = this.rows();
    if (e.key === "escape") this.choose(null, cx);
    else if (e.key === "enter") this.choose(rows[this.index], cx);
    else if (e.key === "up" || e.key === "down") {
      const step = e.key === "up" ? -1 : 1;
      if (this.index < 0 && step < 0) this.index = 0;
      do {
        this.index = (this.index + step + rows.length) % rows.length;
      } while (rows[this.index].disabled);
      cx.notify();
    } else return;
    cx.stop_propagation();
  }

  render(t) {
    const menu = v_flex().id("editor-actions").w(238).p(5).rounded(8).border_1().border_color(t.border)
      .bg(t.popover).text_size(13).shadow_lg()
      .on_mouse_down_out((_e, cx) => this.close(cx))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_mouse_down("right", (_e, cx) => cx.stop_propagation())
      .children(this.rows().map((row, i) => v_flex().flex_none()
        .when(Boolean(row.rule), el => el.child(div().mx(7).my(4).h(1).bg(t.border)))
        .child(h_flex().id("editor-action-" + row.id).h(28).px(9).gap(8).items_center().rounded(5)
          .accessibility_label(row.label).text_color(row.disabled ? t.dim : t.foreground)
          .when(!row.disabled, el => el.cursor_pointer().hover(s => s.bg(t.hover))
            .when(i === this.index, item => item.bg(t.selected))
            .on_click((_e, cx) => { cx.stop_propagation(); this.choose(row, cx); }))
          .child(div().flex_1().child(row.label))
          .child(div().text_size(11).text_color(t.dim).child(row.hint ?? "")))));
    return Popup.new("editor-menu-anchor", div().size(1)).absolute().left(this.x).top(this.y)
      .anchor("top_left").content(menu);
  }
}
