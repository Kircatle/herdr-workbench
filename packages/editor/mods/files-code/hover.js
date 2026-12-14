import { div } from "gpui-kit";
import { h_flex, v_flex, Scrollbar, TextView } from "gpui-base";
import { initialTokens } from "./syntax.js";

const languages = { python: "py", typescript: "ts", javascript: "js", rust: "rs", cplusplus: "cpp" };
const fence = /^ {0,3}(`{3,}|~{3,})([^\n]*)$/;
const sectionTitle = /^(Args|Arguments|Parameters|Keyword Args|Keyword Arguments|Returns|Yields|Raises|Attributes):\s*$/;

function codeBlock(text, language, file) {
  const path = language ? "hover." + (languages[language.toLowerCase()] ?? language) : file;
  const lines = text.replace(/\t/g, "    ").split("\n");
  return { kind: "code", lines, tokens: [...initialTokens(path, lines)] };
}

// Pyright returns Google-style fields as indented Markdown with escaped underscores.
// Jedi returns the same docstring with literal indentation and plain field names.
function documentation(blocks, text, format, python) {
  const lines = text.split("\n");
  let prose = [], inFence = null;
  function flush() {
    const value = prose.join("\n").trimEnd();
    if (value.trim()) blocks.push({ kind: format, text: value });
    prose = [];
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (format === "markdown") {
      const delimiter = fence.exec(line);
      if (inFence || delimiter) {
        if (!inFence) inFence = delimiter[1];
        else if (line.trim().startsWith(inFence) && /^(`+|~+)$/.test(line.trim())) inFence = null;
        prose.push(line); continue;
      }
    }
    const heading = python && sectionTitle.exec(line);
    if (!heading) { prose.push(line); continue; }
    let end = i + 1;
    const body = [];
    for (; end < lines.length; end++) {
      const value = lines[end].replace(/^(?:(?:&nbsp;|&#160;|\u00a0)|[ \t])+/g, indent =>
        indent.replace(/&nbsp;|&#160;|\u00a0/g, " "));
      if (value.trim() && !/^\s/.test(value)) break;
      body.push(value);
    }
    if (!body.some(s => s.trim())) { prose.push(line); continue; }
    flush();
    blocks.push({ kind: "heading", text: heading[1] });
    const indent = body.reduce((n, s) => s.trim() ? Math.min(n, s.match(/^\s*/)[0].length) : n, Infinity);
    let field = null;
    for (const value of body) {
      const entry = value.slice(indent);
      const match = /^(\*{0,2}[\p{L}_][\p{L}\p{N}_.\\]*(?:\s*\([^)]*\))?):\s*(.*)$/u.exec(entry);
      if (match) {
        flush();
        field = { kind: "field", name: match[1].replace(/\\_/g, "_"), text: match[2], format };
        blocks.push(field);
      } else if (field) field.text += "\n" + entry.trimStart();
      else prose.push(entry);
    }
    flush();
    i = end - 1;
  }
  flush();
}

export function hoverBlocks(info, file) {
  const blocks = [], python = /\.py[wi]?$/i.test(file);
  const addText = (text, format) => {
    if (typeof text !== "string" || !text.trim()) return;
    text = text.replace(/\r\n?/g, "\n");
    if (format === "markdown") {
      // A leading fenced block is the signature. Later fences can be examples
      // nested in lists or sections and belong to the Markdown document.
      const lines = text.trimStart().split("\n"), open = fence.exec(lines[0]);
      if (open) {
        const close = lines.findIndex((line, i) => i > 0 && line.trim().startsWith(open[1]) && /^(`+|~+)$/.test(line.trim()));
        if (close > 0) {
          blocks.push(codeBlock(lines.slice(1, close).join("\n"), open[2].trim().split(/\s/)[0], file));
          text = lines.slice(close + 1).join("\n");
        }
      }
      if (blocks.at(-1)?.kind === "code") text = text.replace(/^\s*(?:-{3,}|\*{3,}|_{3,})[ \t]*(?:\n|$)/, "");
    }
    documentation(blocks, text, format, python && format === "markdown");
  };
  if (info?.contents != null) {
    for (const part of Array.isArray(info.contents) ? info.contents : [info.contents]) {
      if (typeof part === "string") addText(part, "markdown");
      else if (part?.language && part.value) blocks.push(codeBlock(part.value, part.language, file));
      else if (part) addText(part.value, part.kind === "plaintext" ? "text" : "markdown");
    }
  } else if (info) {
    // The bundled Jedi and TypeScript services return the signature separately.
    if (info.signature) blocks.push(codeBlock(info.signature, null, file));
    if (info.docs) documentation(blocks, info.docs, "markdown", python);
  }
  return blocks;
}

function codeView(block, colors, font) {
  return v_flex().min_w(0).font_family(font.font_family).text_size(font.font_size)
    .children(block.lines.map((line, i) => {
      const runs = [];
      let offset = 0;
      const add = (end, color) => {
        if (end <= offset) return;
        const value = line.slice(offset, end).replace(/ /g, "\u00a0");
        runs.push(div().flex_none().text_color(color).child(value));
        offset = end;
      };
      for (const [start, end, role] of block.tokens[i]) {
        add(start, colors.foreground);
        add(end, role.startsWith("bracket") ? colors.punctuation : colors[role] ?? colors.foreground);
      }
      add(line.length, colors.foreground);
      return h_flex().min_h(Math.ceil(font.font_size * 1.45)).flex_none().flex_wrap().items_center().children(runs);
    }));
}

function prose(id, text, format) {
  return format === "markdown" ? TextView.markdown(id, text).raw_html(false).scrollable(false).selectable(true) : div().child(text);
}

export function hoverPopup(preview, colors, theme, font) {
  const { card, viewSize: view, rowHeight, cell } = preview;
  const scroll = preview.scroll.offset(), y = preview.rowTop(card.row) - scroll.y;
  if (!view || y + rowHeight <= 0 || y >= view.height) return div();
  const { blocks, key } = card;
  const length = card.columns ??= blocks.reduce((max, b) => {
    for (const line of b.lines ?? [b.name ?? "", ...b.text.split("\n")]) max = Math.max(max, line.length);
    return max;
  }, 1);
  const width = Math.min(Math.max(1, view.width - 8), Math.max(185, Math.min(cell * 84 + 24, cell * length + 28)));
  const x = Math.max(4, Math.min(view.width - width - 4, preview.gutter + preview.cellsBefore(card.row, card.start) * cell - scroll.x));
  const above = y - 4, below = view.height - y - rowHeight - 4, cap = Math.round(rowHeight * 16);
  const topSide = above >= cap || above >= below;
  const height = Math.max(1, Math.min(cap, topSide ? above : below));
  const edge = topSide ? y : y + rowHeight;
  card.box = { x, width, height, edge, above: topSide };
  const border = font.dark ? "#454545" : "#C8C8C8";
  const surface = font.dark ? "#202020" : "#F8F8F8";
  return v_flex().id("symbol-documentation-" + key).absolute().left(x).w(width).max_h(height)
    .when(topSide, el => el.bottom(view.height - edge)).when(!topSide, el => el.top(edge))
    .bg(surface).border_1().border_color(border).rounded(6).shadow_lg().overflow_hidden()
    .on_scroll_wheel((_event, cx) => cx.stop_propagation())
    .on_mouse_down("left", (_event, cx) => cx.stop_propagation())
    .on_mouse_up("left", (_event, cx) => cx.stop_propagation())
    .on_hover(over => { card.hovered = over; if (over) card.exit = null; })
    .on_size_change(size => { card.measuredHeight = size.height / (font.zoom || 1); })
    .child(v_flex().id("symbol-documentation-scroll-" + key).max_h(Math.max(1, height - 2)).min_h(0)
      .overflow_y_scroll().py(4).text_size(font.font_size).text_color(theme.foreground)
      .children(blocks.map((block, i) => {
        const id = "hover-" + key + "-" + i;
        let row = v_flex().px(9).py(3).min_w(0).flex_none();
        if (i && (blocks[i - 1].kind === "code" || block.kind === "code")) row = row.border_t(1).border_color(border).pt(7);
        if (block.kind === "code") return row.child(codeView(block, colors, font));
        if (block.kind === "heading") return row.pt(6).text_size(font.font_size * 1.28).font_semibold().child(block.text);
        if (block.kind === "field") return row.pl(24).gap(2).child(div().font_semibold().child(block.name))
          .when(Boolean(block.text.trim()), el => el.child(prose(id, block.text.trimEnd(), block.format)));
        return row.child(prose(id, block.text, block.kind));
      })))
    .child(Scrollbar.vertical("symbol-documentation-scroll-" + key).mode("always").absolute().right(0).top(0).bottom(0).w(10));
}
