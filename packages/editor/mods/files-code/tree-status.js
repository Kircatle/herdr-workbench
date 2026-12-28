import { div } from "gpui-kit";
import { h_flex } from "gpui-base";

function treeColor(mark, t, dark) {
  if (mark === "D" || mark === "!") return t.ansi1;
  if (mark === "A") return t.ansi2;
  // VS Code distinguishes untracked files from staged additions with a brighter green.
  if (mark === "U") return dark ? "#73c991" : "#007100";
  return t.ansi3;
}

// Both trees use the same name and indicator. A red folder can still exist.
export function treeStatus(row, { name, dir, ghost }, mark, t, dark, { dirty, ignored, review } = {}) {
  const color = mark ? treeColor(mark, t, dark) : review ? t.accent : ignored ? t.muted : null;
  return row.child(div().flex_1().min_w(0).truncate().when(Boolean(color), el => el.text_color(color))
    .when(ghost, el => el.line_through()).child(name))
    .when(!!review && !mark && !dir, el => el.child(div().text_color(t.accent).text_size(10)
      .tooltip("Changed in the reviewed revision").child(review)))
    .when(Boolean(mark), el => el.child(h_flex().w(14).flex_none().items_center().justify_center()
      .when(Boolean(dirty), badge => badge.tooltip("Unsaved changes"))
      .child(dir ? div().size(6).rounded(3).bg(color).opacity(0.4)
        : div().text_size(11).font_semibold().text_color(color).opacity(0.8).child(mark))));
}
