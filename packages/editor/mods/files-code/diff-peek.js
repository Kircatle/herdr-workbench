import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { initialTokens } from "./syntax.js";

const CONTEXT = 3, HEADER = 28;
const opaque = color => /^#[0-9a-f]{3}$/i.test(color) ? "#" + [...color.slice(1)].map(c => c + c).join("") : color.slice(0, 7);
const changes = n => n + (n === 1 ? " change" : " changes");

// VS Code's dirty diff peek: one Git change opened below its last line, with
// its HEAD lines, its buffer lines and a few unchanged lines around them.
// The rows below the change move down by `height` while it is open.
export class ChangePeek {
  constructor(preview, index) {
    this.preview = preview;
    this.marks = preview.marks;
    this.show(index);
  }

  show(index) {
    const hunk = this.marks.hunks[index];
    this.index = index;
    this.first = hunk.first;
    this.end = hunk.first + hunk.count;
    this.oldTokens = null;
  }

  // Follow the change while an edit above or inside it inserts or removes lines.
  shift(same, changedEnd, delta) {
    if (this.first >= changedEnd) { this.first += delta; this.end += delta; }
    else if (this.end > same) {
      this.first = Math.min(this.first, same);
      this.end = Math.max(this.first, this.end + delta);
    }
  }

  // A new comparison keeps the change this peek follows. False once it is gone.
  sync() {
    const marks = this.preview.marks;
    if (marks === this.marks) return true;
    const hunks = marks?.hunks ?? [], { first, end } = this;
    let index = hunks.findIndex(h => h.first === first && h.first + h.count === end);
    if (index < 0) index = hunks.findIndex(h => h.first <= end && h.first + h.count >= first);
    if (index < 0) return false;
    this.marks = marks;
    this.show(index);
    return true;
  }

  layout(rowHeight, viewHeight) {
    const { lines } = this.preview, hunks = this.marks.hunks, hunk = hunks[this.index];
    const end = this.end = Math.min(this.end, lines.length), first = this.first = Math.min(this.first, end);
    // Context stops at the neighboring changes, so its HEAD line numbers stay right.
    const previous = hunks[this.index - 1], next = hunks[this.index + 1];
    const from = Math.max(first - CONTEXT, Math.min(first, previous ? previous.first + previous.count : 0));
    const to = Math.min(end + CONTEXT, Math.max(end, next ? next.first : lines.length), lines.length);
    const items = [];
    for (let row = from; row < first; row++) items.push({ row, old: row + hunk.oldFirst - first });
    for (let i = 0; i < hunk.old; i++) items.push({ removed: hunk.oldFirst + i });
    for (let row = first; row < end; row++) items.push({ row, added: true });
    for (let row = end; row < to; row++) items.push({ row, old: row + hunk.oldFirst + hunk.old - end });
    this.items = items;
    this.shown = Math.min(items.length, Math.max(4, Math.floor((viewHeight || 500) * 0.45 / rowHeight)));
    this.height = HEADER + this.shown * rowHeight + 6;
  }

  removedRuns(index, colors) {
    const preview = this.preview, lines = this.marks.baseLines();
    if (!this.oldTokens) {
      const hunk = this.marks.hunks[this.index], start = Math.max(0, hunk.oldFirst - 40);
      this.oldTokens = [];
      if (preview.canNavigate) {
        const lexer = initialTokens(preview.owner.file, lines, start);
        for (let row = start; row < hunk.oldFirst + hunk.old; row++) this.oldTokens[row] = lexer.next().value;
      }
    }
    return preview.lineRuns(lines[index] ?? "", this.oldTokens[index] ?? [], colors);
  }

  // Put the HEAD lines back in the buffer as one undoable edit.
  revert(cx) {
    const preview = this.preview, marks = this.marks, hunk = marks.hunks[this.index];
    if (marks.source !== preview.source) return;
    // Whole lines with their breaks, so a final line break comes back too.
    const { lines, source } = preview, base = marks.base?.text ?? "", old = marks.baseLines();
    const at = row => row < lines.length ? preview.lineStart(row) : source.length;
    let from = 0;
    for (let row = 0; row < hunk.oldFirst; row++) from += old[row].length + 1;
    let to = from;
    for (let row = hunk.oldFirst; row < hunk.oldFirst + hunk.old; row++) to += old[row].length + 1;
    const start = at(hunk.first), end = at(hunk.first + hunk.count);
    const text = base.slice(Math.min(from, base.length), Math.min(to, base.length));
    const { completion, edit } = preview.owner;
    if (completion) completion.applied = source.slice(0, start) + text + source.slice(end);
    preview.closePeek(cx);
    edit.state.set_selected_range({ start, end });
    edit.state.replace(text);
    edit.state.focus();
  }

  render(colors, theme, font) {
    const preview = this.preview, rh = preview.rowHeight, cell = preview.cell, marks = this.marks;
    const ready = marks.source === preview.source;
    const digits = String(Math.max(preview.lines.length, marks.baseLines().length)).length;
    const number = n => div().w(digits * cell + 14).flex_none().pr(8).text_right().text_color(colors.gutter)
      .child(n == null ? "\u00a0" : String(n + 1));
    const text = runs => runs.map(run => run.color === colors.foreground ? run.text : div().text_color(run.color).child(run.text));
    const line = item => {
      const removed = item.removed != null;
      return h_flex().h(rh).flex_none()
        .when(removed, el => el.bg(opaque(theme.ansi1) + "33"))
        .when(Boolean(item.added), el => el.bg(opaque(theme.ansi2) + "2b"))
        .child(number(removed ? item.removed : item.old))
        .child(number(removed ? null : item.row))
        .child(div().w(cell * 2).flex_none().text_color(removed ? theme.ansi1 : theme.ansi2)
          .child(removed ? "-" : item.added ? "+" : "\u00a0"))
        .child(h_flex().flex_1().min_w(0).overflow_hidden()
          .children(text(removed ? this.removedRuns(item.removed, colors) : preview.runs(item.row, colors))));
    };
    const button = (id, icon, label, action, enabled = true) => h_flex().id("change-peek-" + id).size(22).flex_none()
      .rounded(4).items_center().justify_center().text_color(theme.muted).accessibility_label(label).tooltip(label)
      .when(enabled, el => el.cursor_pointer().hover(s => s.bg(theme.hover).text_color(theme.foreground))
        .on_click((_e, cx) => action(cx)))
      .when(!enabled, el => el.opacity(0.4))
      .child(svg("mods/files-code/assets/codicons/" + icon + ".svg").size(14));
    const title = (marks.base?.id === "new" ? "New file" : "Changes since HEAD") + " · " +
      (this.index + 1) + " of " + changes(marks.hunks.length);
    const header = h_flex().h(HEADER).flex_none().pl(10).pr(16).gap(8).items_center().bg(theme.popover)
      .border_b(1).border_color(theme.border).text_size(12)
      .when(Boolean(font.ui_font_family), el => el.font_family(font.ui_font_family))
      .child(div().flex_none().font_semibold().text_color(theme.foreground).child(preview.owner.file.split(/[\\/]/).pop()))
      .child(div().flex_1().min_w(0).truncate().text_color(theme.muted).child(title))
      .child(button("revert", "discard", ready ? "Revert Change" : "Revert Change (comparing…)", cx => this.revert(cx), ready))
      .child(button("next", "arrow-down", "Next Change", cx => preview.stepPeek(1, cx)))
      .child(button("previous", "arrow-up", "Previous Change", cx => preview.stepPeek(-1, cx)))
      .child(button("close", "close", "Close (Esc)", cx => preview.closePeek(cx)));
    return v_flex().id("change-peek").absolute().left(0).top(this.end * rh).w(preview.viewSize?.width || 600).h(this.height)
      .border_y(1).border_color(theme.accent).bg(colors.background).overflow_hidden().cursor_default()
      // As in the rows: keep the host from taking focus from the editor.
      .on_mouse_down("left", (_e, cx) => { if (preview.owner.selected()) cx.stop_propagation(); })
      .child(header)
      .child(v_flex().id("change-peek-lines").flex_1().min_h(0).overflow_y_scroll().py(2).children(this.items.map(line)));
  }
}
