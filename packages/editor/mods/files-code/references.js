import { div, svg } from "gpui-kit";
import { h_flex, v_flex, v_virtual_list, Scrollbar, ScrollHandle, VirtualListScrollHandle } from "gpui-base";
import { pathKey } from "./git-tree.js";
import { widthOf } from "./preview.js";
import { initialTokens } from "./syntax.js";

const HEADER = 30;
const label = item => (item.line + 1) + ":" + (item.character + 1);

function groupReferences(items, root) {
  const groups = new Map(), prefix = pathKey(root).replace(/\/$/, "") + "/";
  for (const item of items) {
    const path = pathKey(item.path);
    let group = groups.get(path);
    if (!group) {
      const parts = (path.startsWith(prefix) ? path.slice(prefix.length) : path).split("/");
      group = { name: parts.pop(), folder: parts.join("/"), items: [], ranges: new Map() };
      groups.set(path, group);
    }
    group.items.push(item);
    const hits = group.ranges.get(item.line) ?? [];
    hits.push(item.character, item.character + item.length);
    group.ranges.set(item.line, hits);
  }
  return groups;
}

// Both panes are virtual lists. The editor keeps its original selection until
// a location is opened, even when the preview shows a different file.
export class ReferencePeek {
  constructor(preview, origin, character, token, result, cx) {
    this.kind = "references";
    this.preview = preview;
    this.origin = origin;
    this.first = origin.target.line;
    this.end = this.first + 1;
    this.highlight = [character, character + token.length];
    this.items = result.items;
    this.definitions = result.definitions;
    this.truncated = result.truncated;
    this.groups = groupReferences(this.items, origin.doc.root);
    this.tree = VirtualListScrollHandle.new();
    this.code = VirtualListScrollHandle.new();
    this.horizontal = ScrollHandle.new();
    const current = this.groups.get(pathKey(preview.owner.edit.path));
    const selected = current?.items.find(item => item.line === this.first &&
      item.character <= character && character < item.character + item.length) ?? this.items[0];
    this.rebuild();
    this.select(selected, cx, true);
  }

  layout(rowHeight, viewHeight) {
    const available = viewHeight || 500;
    this.width = this.preview.viewSize?.width || 600;
    this.stacked = this.width < 520;
    this.treeWidth = this.stacked ? this.width : Math.min(480, Math.max(245, this.width * 0.35));
    this.height = Math.min(available - rowHeight * 2, HEADER + rowHeight *
      Math.max(4, Math.min(17, Math.floor(available * (this.stacked ? 0.64 : 0.48) / rowHeight))));
    this.height = Math.max(HEADER + rowHeight, this.height);
  }

  rebuild() {
    this.rows = [];
    for (const group of this.groups.values()) {
      this.rows.push(group);
      if (!group.folded) this.rows.push(...group.items);
    }
  }

  select(item, cx, reveal = false) {
    const group = this.groups.get(pathKey(item.path));
    if (group.folded) { group.folded = false; this.rebuild(); }
    if (reveal) this.tree.scroll_to_item(this.rows.indexOf(item), "center");
    this.selected = item;
    if (this.group === group && !this.error) {
      if (this.lines) this.center();
    } else {
      this.group = group;
      this.lines = this.error = null;
      const request = this.loading = {};
      cx.spawn(async cx => {
        try {
          const lines = await this.preview.owner.referenceLines(item.path);
          if (request !== this.loading) return;
          this.lines = lines;
          this.longest = lines === this.preview.lines ? widthOf(this.preview.widthSample)
            : lines.reduce((n, line) => Math.max(n, widthOf(line)), 0);
          this.center();
        } catch (e) {
          if (request === this.loading) this.error = String(e).replace(/^Error: /, "");
        }
        if (request === this.loading) cx.notify();
      });
    }
    cx.notify();
  }

  center() {
    const { line, character } = this.selected;
    this.column = widthOf((this.lines[line] ?? "").slice(0, character));
    this.code.scroll_to_item(Math.min(line, this.lines.length - 1), "center");
    this.horizontal.scroll_to_item(0);
  }

  release() {
    this.loading = null;
    this.tree.release();
    this.code.release();
    this.horizontal.release();
  }

  open(cx) {
    if (this.preview.peek !== this) return;
    this.preview.closePeek(cx);
    this.preview.owner.openLocation(this.origin, this.selected, cx);
  }

  key(e, cx) {
    if (e.modifiers.alt || e.modifiers.control || e.modifiers.platform || e.modifiers.shift) return false;
    if (e.key === "enter") this.open(cx);
    else if (e.key === "up" || e.key === "down") {
      const n = this.items.length, index = this.items.indexOf(this.selected);
      this.select(this.items[(index + (e.key === "up" ? -1 : 1) + n) % n], cx, true);
    } else if (e.key === "left" || e.key === "right") {
      this.group.folded = e.key === "left";
      this.rebuild();
      this.tree.scroll_to_item(this.rows.indexOf(this.group.folded ? this.group : this.selected), "center");
      cx.notify();
    } else return false;
    return true;
  }

  results(colors, t, font) {
    const rows = this.rows, rh = Math.max(24, this.preview.rowHeight + 2);
    const row = item => {
      const active = item === this.selected || (item === this.group && item.folded);
      const el = h_flex().h(rh).w_full().items_center().gap(5).pl(8).pr(12).cursor_pointer().overflow_hidden()
        .when(Boolean(active), r => r.bg(t.selected).border_l(2).border_color(t.accent))
        .when(!active, r => r.hover(s => s.bg(t.hover)));
      if (item.items) return el
        .child(svg("mods/files-code/chevron-" + (item.folded ? "right" : "down") + ".svg").size(14).flex_none())
        .child(div().min_w(0).max_w(this.width * 0.22).truncate().font_semibold().text_color(t.foreground).child(item.name))
        .child(div().flex_1().min_w(0).truncate().text_size(11.5).child(item.folder))
        .child(div().flex_none().min_w(20).px(5).py(1).rounded(10).bg(t.input).text_color(t.foreground)
          .text_size(11.5).text_center().child(String(item.items.length)));
      const { sourceLine: text, character: start, length } = item, end = start + length;
      // Keep the reference in view even on a long import or expression.
      const before = text.slice(0, start).trimStart();
      const limit = Math.max(6, Math.floor((this.treeWidth - 60) / 7) - length);
      const prefix = before.length <= limit ? before : "…" + before.slice(1 - limit).replace(/^[\w$]+[. ]/, "");
      return el.child(div().w(31).pr(3).flex_none().text_size(11).text_right().text_color(t.dim).child(String(item.line + 1)))
        .child(h_flex().min_w(0).flex_1().overflow_hidden().gap(0)
          .child(div().flex_none().child(prefix))
          .child(div().flex_none().bg(colors.match).text_color(colors.foreground).font_semibold()
            .child(text.slice(start, end) || label(item)))
          .child(div().min_w(0).truncate().child(text.slice(end))));
    };
    return div().relative().h_full().min_h(0).text_size(12.5).text_color(t.muted).bg(t.surface)
      .when(Boolean(font.ui_font_family), el => el.font_family(font.ui_font_family))
      .when(this.stacked, el => el.w_full().flex_1().border_t(1))
      .when(!this.stacked, el => el.w(this.treeWidth).flex_none().border_l(1))
      .border_color(t.border)
      .on_mouse_down("left", e => { this.clicks = e.click_count; })
      .child(v_virtual_list("reference-tree", rows.length, rh, i => String(i),
        range => rows.slice(range.start, range.end).map(row)).size_full().track_scroll(this.tree)
        .on_item_click((key, cx) => {
          if (this.preview.peek !== this || rows !== this.rows) return;
          const item = rows[Number(key)];
          if (item.items) { item.folded = !item.folded; this.rebuild(); cx.notify(); }
          else if (this.clicks >= 2 && this.selected === item) this.open(cx);
          else this.select(item, cx);
        }))
      .child(Scrollbar.vertical("reference-tree").viewport_from_layout().absolute().inset_0());
  }

  context(colors, t) {
    const { preview, selected, group, lines } = this;
    const out = div().relative().flex_1().min_w(0).min_h(0).overflow_hidden();
    if (!lines) return out.child(div().p(12).text_size(12).text_color(t.muted).child(this.error || "Loading preview…"));
    const rh = preview.rowHeight, cell = preview.cell, gutter = (String(lines.length).length + 3) * cell;
    const row = (i, runs) => {
      const hits = group.ranges.get(i) ?? [], active = i === selected.line;
      // Distinguish the chosen occurrence when a line contains several.
      const start = active && hits.length > 2 ? selected.character : 0;
      const end = active && hits.length > 2 ? start + selected.length : 0;
      return h_flex().w_full().h(rh).items_center().overflow_hidden()
        .when(active, el => el.bg(t.hover))
        .child(div().w(gutter).pr(12).flex_none().text_right().text_color(active ? t.foreground : colors.gutter)
          .child(String(i + 1)))
        .children(preview.paintRuns(lines[i], runs, colors, hits, start, end));
    };
    const render = range => {
      const rows = [];
      if (lines === preview.lines) {
        for (let i = range.start; i < range.end; i++) rows.push(row(i, preview.runs(i, colors)));
      } else {
        const from = Math.max(0, range.start - 60), lexer = initialTokens(selected.path, lines, from);
        for (let i = from; i < range.end; i++) {
          const tokens = lexer.next().value;
          if (i >= range.start) rows.push(row(i, preview.lineRuns(lines[i], tokens, colors)));
        }
      }
      return rows;
    };
    return out
      .child(div().id("reference-code-x").size_full().overflow_x_scroll().track_scroll(this.horizontal)
        .child(div().absolute().left(cell * this.column).w(gutter + cell * (selected.length + 3)).h(1))
        .child(div().w_full().min_w(gutter + cell * (this.longest + 4)).h_full()
          .child(v_virtual_list("reference-code", lines.length, rh, i => String(i), render)
            .size_full().track_scroll(this.code))))
      .child(Scrollbar.vertical("reference-code").viewport_from_layout().absolute().inset_0())
      .child(Scrollbar.horizontal("reference-code-x").absolute().inset_0());
  }

  render(colors, t, font) {
    const { preview, group, selected } = this;
    const button = (icon, tip, action) => h_flex().id("references-" + icon).size(22).flex_none()
      .rounded(4).cursor_pointer().items_center().justify_center().text_color(t.muted)
      .hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip(tip).accessibility_label(tip)
      .on_click((_e, cx) => action(cx))
      .child(svg("mods/files-code/assets/codicons/" + icon + ".svg").size(15));
    const header = h_flex().h(HEADER).flex_none().pl(12).pr(12).gap(7).items_center()
      .bg(t.popover).border_b(1).border_color(t.border).text_size(12.5)
      .when(Boolean(font.ui_font_family), el => el.font_family(font.ui_font_family))
      .child(div().max_w(this.width * 0.3).truncate().font_semibold().text_color(t.foreground)
        .tooltip(selected.path).child(group.name))
      .child(div().min_w(0).truncate().text_color(t.muted).child(group.folder))
      .child(div().flex_none().text_color(t.foreground).child((this.definitions ? "– Possible definitions (" : "– References (")
        + this.items.length + (this.truncated ? "+" : "") + ")"))
      .child(div().flex_1())
      .child(button("go-to-file", this.definitions ? "Open definition (Enter)" : "Open reference (Enter)", cx => this.open(cx)))
      .child(button("close", "Close (Esc)", cx => preview.closePeek(cx)));
    return v_flex().id("references-peek").absolute().top(this.end * preview.rowHeight).left(this.left)
      .w(this.width).h(this.height).border_y(1).border_color(t.accent).bg(colors.background).overflow_hidden().cursor_default()
      .on_mouse_down("left", (_e, cx) => { if (preview.owner.selected()) cx.stop_propagation(); })
      .on_scroll_wheel((_e, cx) => cx.stop_propagation())
      .child(header)
      .child((this.stacked ? v_flex() : h_flex()).flex_1().min_h(0).items_stretch()
        .child(this.context(colors, t)).child(this.results(colors, t, font)));
  }
}
