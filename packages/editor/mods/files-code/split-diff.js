import { div, image, svg } from "gpui-kit";
import { h_flex, v_flex, v_virtual_list, Scrollbar, VirtualListScrollHandle } from "gpui-base";
import { run, settings, theme } from "herdr";
import { sourceColors, initialTokens } from "./syntax.js";
import { projectIcon } from "./project-icons.js";
import { applyChange, patch } from "./source-git.js";

export const revision = ({ kind, commit }) => kind === "staged" ? "Index" : commit ? commit.slice(0, 8) : "Working Tree";

// Git emits the removed lines of a replacement first, then the additions.
// Give the shorter side blank rows so both line numbers stay aligned.
export function parsePatch(text) {
  const rows = [], changes = [];
  let left, right, removed = [], added = [], last, plus = 0, minus = 0;
  const flush = () => {
    if (!removed.length && !added.length) return;
    changes.push(rows.length);
    for (let i = 0; i < Math.max(removed.length, added.length); i++)
      rows.push({ left: removed[i], right: added[i], changed: true, change: changes.length - 1, start: i === 0 });
    minus += removed.length;
    plus += added.length;
    removed = []; added = [];
  };
  if (text.length > 2_000_000) throw new Error("Comparison exceeds 2 million characters");
  for (const line of text.split("\n")) {
    const start = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
    if (start) {
      flush();
      left = Number(start[1]); right = Number(start[2]);
      continue;
    }
    if (left == null) continue;
    if (line.startsWith("\\") && last) { last.noNewline = true; continue; }
    if (!line) continue;
    if (line.length > 12001 || rows.length + removed.length + added.length >= 50000)
      throw new Error("Comparison exceeds 50,000 lines or 12,000 characters on one line");
    const raw = line.slice(1).replace(/\r$/, "");
    const value = !raw.includes("\t") ? raw : raw.replace(/[^\t]*\t/g, s => s.slice(0, -1) + " ".repeat(4 - (s.length - 1) % 4));
    if (line[0] === "-") removed.push(last = { number: left++, value });
    else if (line[0] === "+") added.push(last = { number: right++, value });
    else if (line[0] === " ") {
      flush();
      rows.push({ left: { number: left++, value }, right: last = { number: right++, value } });
    }
  }
  flush();
  const note = !text ? "No differences" : /Binary files |GIT binary patch/.test(text) ? "Binary file changed"
    : text.split("\n").filter(s => /^(old mode |new mode |new file |deleted file |rename )/.test(s)).join(" · ") || "No text differences";
  return { rows, changes, plus, minus, note };
}

const wide = /[\p{Ideographic}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}\p{Emoji_Presentation}\uFF01-\uFF60]/u;
function wrap(side, columns) {
  if (!side) return [];
  const value = side.value + (side.noNewline ? " ⏎̸" : "");
  if (value.length * 2 <= columns) return [value];
  const lines = [];
  let start = 0, i = 0, width = 0, space = 0;
  while (i < value.length) {
    const char = String.fromCodePoint(value.codePointAt(i));
    width += wide.test(char) ? 2 : 1;
    if (width > columns) {
      const end = space > start + columns * 0.55 ? space : i;
      lines.push(value.slice(start, end));
      start = i = end; width = 0;
    } else {
      i += char.length;
      if (char === " ") space = i;
    }
  }
  lines.push(value.slice(start));
  return lines;
}

export function wrapRows(rows, columns) {
  const items = [], starts = [];
  for (const [index, row] of rows.entries()) {
    const left = wrap(row.left, columns), right = wrap(row.right, columns);
    starts.push(items.length);
    let leftAt = 0, rightAt = 0;
    for (let i = 0; i < Math.max(left.length, right.length); i++) {
      items.push({ row, index, first: !i, left: left[i], right: right[i], leftAt, rightAt });
      leftAt += left[i]?.length ?? 0;
      rightAt += right[i]?.length ?? 0;
    }
  }
  return { items, starts };
}

// Color logical lines before clipping to a wrapped row. A small window on
// each side keeps Markdown fences and block comments across nearby changes.
function coloredLine(item, side, file, colors, rows) {
  const text = item[side];
  if (!text) return [];
  const line = item.row[side], offset = side === "left" ? item.leftAt : item.rightAt;
  if (!line.spans) {
    const batch = rows.slice(Math.max(0, item.index - 48), item.index + 32).map(row => row[side]).filter(Boolean);
    const lexer = initialTokens(file, batch.map(row => row.value));
    for (const row of batch) {
      const spans = lexer.next().value;
      row.spans ??= spans;
    }
  }
  const result = [];
  let from = 0;
  const add = (end, color) => {
    if (end <= from) return;
    const value = text.slice(from, end).replace(/ /g, "\u00a0");
    result.push(color ? div().text_color(color).child(value) : value);
    from = end;
  };
  for (const [a, b, kind] of line.spans) {
    if (b <= offset) continue;
    if (a >= offset + text.length) break;
    add(a - offset);
    add(Math.min(b - offset, text.length), colors[kind]);
  }
  add(text.length);
  return result;
}

export class SplitDiff {
  constructor(doc, openFile, cx) {
    this.doc = doc;
    this.openFile = openFile;
    this.scroll = VirtualListScrollHandle.new();
    this.handle = cx.focus_handle();
    this.selected = 0;
    this.data = parsePatch("");
    this.refresh(cx);
  }

  refresh(cx) {
    if (this.busy) return;
    const { diff } = this.doc, request = this.request = {};
    cx.spawn(async cx => {
      try {
        const text = await patch(this.doc, diff.kind, diff.entry, diff.commit);
        if (this.request !== request) return;
        this.error = null;
        if (text === this.text) return;
        this.confirm = null;
        this.data = parsePatch(text);
        this.text = text;
        this.selected = Math.max(0, Math.min(this.selected, this.data.changes.length - 1));
        this.reflow();
        if (this.width) this.step(0, cx);
        else this.reveal = true;
      } catch (e) {
        if (this.request === request) this.error = String(e).replace(/^Error: /, "");
      } finally {
        if (this.request === request) { this.request = null; cx.notify(); }
      }
    });
  }

  reflow() {
    const { rows } = this.data;
    const size = settings().font_size;
    this.gutter = Math.ceil(Math.max(3, String(rows.length).length) * size * 0.63 + 11);
    const columns = Math.max(4, Math.floor(((this.width ?? 900) / 2 - this.gutter - 39) / (size * 0.63)));
    if (this.columns === columns && this.rows === rows) return;
    this.columns = columns; this.rows = rows;
    Object.assign(this, wrapRows(rows, columns));
  }

  step(delta, cx) {
    const { changes } = this.data;
    if (!changes.length) return;
    if (delta) this.confirm = null;
    this.selected = (this.selected + delta + changes.length) % changes.length;
    this.scroll.scroll_to_item(this.starts[changes[this.selected]], "center");
    cx.notify();
  }

  apply(index, revert, cx) {
    if (this.busy || this.error) return;
    this.selected = index;
    if (revert && this.confirm !== index) { this.confirm = index; cx.notify(); return; }
    this.confirm = this.notice = null;
    this.busy = true;
    this.request = null;
    cx.spawn(async cx => {
      try {
        await applyChange(this.doc, this.text, index, revert);
        run("files-code.refresh_changes");
      } catch (error) { this.notice = String(error).replace(/^Error: /, ""); }
      finally {
        this.busy = false;
        this.refresh(cx);
        cx.notify();
      }
    });
    cx.notify();
  }

  close() { this.request = null; this.scroll.release(); }

  render(cx) {
    const t = theme(), font = settings(), { file, diff } = this.doc, data = this.data;
    this.reflow();
    const height = Math.ceil(font.font_size * 1.62), colors = sourceColors(t.background);
    const count = data.changes.length, path = file.split("/").join("  ›  ");
    const staged = diff.kind === "staged";
    const editable = !this.error && !this.busy && (staged || diff.kind === "working") &&
      diff.entry.status === "M" && !diff.entry.submodule && count > 0;
    const cell = (item, side) => {
      const left = side === "left", line = item.row[side], changed = line && item.row.changed;
      const tint = left ? (font.dark ? "#f8514938" : "#ffebe9") : (font.dark ? "#93c93d38" : "#dafbe1");
      return h_flex().flex_1().min_w(0).h_full().overflow_hidden().items_center()
        .when(Boolean(changed), el => el.bg(tint)).when(!line, el => el.bg(t.chrome))
        .child(div().w(this.gutter).pr(4).flex_none().text_right().text_color(colors.gutter)
          .child(line && item.first ? String(line.number) : ""))
        .child(div().w(15).flex_none().text_color(left ? t.ansi1 : t.ansi2)
          .child(changed && item.first ? (left ? "−" : "+") : ""))
        .child(h_flex().min_w(0).flex_1().overflow_hidden().whitespace_nowrap()
          .children(coloredLine(item, side, file, colors, data.rows)));
    };
    const rows = this.items;
    const row = item => {
      const button = editable && item.first && item.row.start;
      return h_flex().h(height).w_full().flex_none()
        .child(cell(item, "left"))
        .child(h_flex().w(22).h_full().flex_none().justify_center().items_center().bg(t.chrome)
          .when(button, el => el.rounded(4).cursor_pointer().bg(item.row.change === this.selected ? t.selected : t.raised)
            .text_color(t.foreground).child(svg("mods/workspace-chrome/" + (staged ? "minus" : "plus") + ".svg").size(16))))
        .child(cell(item, "right"));
    };
    const button = (icon, title, action) => h_flex().id("diff-" + icon).size(24).flex_none().rounded(4)
      .items_center().justify_center().cursor_pointer().tooltip(title).accessibility_label(title)
      .hover(s => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => action(cx))
      .child(svg("mods/files-code/assets/codicons/" + icon + ".svg").size(15));
    const before = diff.kind === "staged" ? "HEAD" : diff.commit ? "Parent" : diff.kind === "conflicts" ? "Ours" : "Index";
    return v_flex().id("split-diff").size_full().min_w(0).min_h(0).bg(t.background).overflow_hidden()
      .text_color(t.muted).text_size(12.5).track_focus(this.handle)
      .on_mouse_down("left", () => this.handle.focus())
      .on_key_down((e, cx) => {
        if (e.key === "escape") { this.confirm = this.notice = null; cx.notify(); return; }
        if (e.key !== "f7") return;
        this.step(e.modifiers.shift ? -1 : 1, cx); cx.stop_propagation();
      })
      .on_size_change((size, cx) => {
        this.width = size.width / (settings().zoom || 1);
        this.reflow();
        if (this.reveal) { this.reveal = false; this.step(0, cx); }
        cx.notify();
      })
      .child(h_flex().h(36).flex_none().px(10).gap(5).items_center().border_b(1).border_color(t.border)
        .child(image(projectIcon(file, font.dark)).size(16).flex_none())
        .child(div().flex_1().min_w(0).truncate().tooltip(file).child(path))
        .child(div().flex_none().text_size(11.5).child(before + "  →  " + revision(diff)))
        .when(Boolean(count), el => el
          .child(div().text_color(t.ansi2).child("+" + data.plus))
          .child(div().text_color(t.ansi1).child("−" + data.minus))
          .child(div().pl(5).child((this.selected + 1) + " / " + count))
          .child(button("arrow-up", "Previous Change (Shift+F7)", cx => this.step(-1, cx)))
          .child(button("arrow-down", "Next Change (F7)", cx => this.step(1, cx))))
        .when(editable && !staged, el => el.child(button("discard", "Revert Selected Change…",
          cx => this.apply(this.selected, true, cx))))
        .when(!diff.commit && diff.entry.status !== "D" && !diff.entry.submodule, el =>
          el.child(button("go-to-file", "Open File", cx => {
            const line = data.rows[data.changes[this.selected]]?.right?.number ?? 1;
            this.openFile(this.doc, cx, line - 1);
          }))))
      .when(this.confirm != null || Boolean(this.notice), el => el.child(h_flex().h(32).flex_none().px(12).gap(10).items_center().bg(t.raised)
        .child(div().flex_1().truncate().text_color(t.foreground).child(this.notice || "Discard change " + (this.confirm + 1) + " on disk? This cannot be undone."))
        .when(this.confirm != null, e => e.child(div().id("revert-hunk").cursor_pointer().text_color(t.ansi1)
          .on_click((_e, cx) => this.apply(this.confirm, true, cx)).child("Discard")))
        .child(button("close", "Dismiss", cx => { this.confirm = this.notice = null; cx.notify(); }))))
      .child(this.error || !rows.length
        ? div().p(20).child(this.error || (this.request ? "Loading comparison…" : data.note))
        : div().id("diff-body").flex_1().min_h(0).relative().text_color(colors.foreground).font_family(font.font_family)
          .text_size(font.font_size)
          // Virtual rows cannot own handlers. The list supplies the clicked
          // row, while the parent records which column received the press.
          .on_mouse_down("left", e => {
            this.inGutter = Math.abs(e.local_position.x - e.bounds.width / 2) < 11 * (font.zoom || 1);
          })
          .child(v_virtual_list("diff-lines", rows.length, height, i => String(i),
            range => rows.slice(range.start, range.end).map(row)).size_full().track_scroll(this.scroll)
            .on_item_click((key, cx) => {
              const item = rows[Number(key)];
              if (rows !== this.items || !item?.row.changed) return;
              this.confirm = null;
              this.selected = item.row.change;
              if (editable && this.inGutter && item.first && item.row.start) this.apply(this.selected, false, cx);
              cx.notify();
            }))
          .child(Scrollbar.vertical("diff-lines").viewport_from_layout().absolute().inset_0()));
  }
}
