import { div, image } from "gpui-kit";
import { h_flex, v_flex, TextView } from "gpui-base";
import { settings } from "herdr";
import { codeRuns } from "./diff-syntax.js";
import { DiffScroll } from "./diff-scroll.js";
import { fencedTokens, sourceColors } from "./syntax.js";
import { ReviewMedia } from "./review-media.js";
import { webUrl } from "./hosts.js";

// Keep native Markdown for ordinary paragraphs, but never let it fetch an
// image itself. Parse only src/alt on provider-generated HTML, never the HTML.
const destination = /\(\s*(?:<([^>\n]+)>|((?:\\.|[^\s()\\]|\([^()\n]*\))+))(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/;
const linked = new RegExp(/^\]/.source + destination.source);
const pictures = new RegExp(/(`+)[^`\n]*\1|<img\b[^>]*>|!\[([^\]\n]*)\]/.source +
  "(?:" + destination.source + "|" + /\[([^\]\n]*)\]/.source + ")?", "gi");
const definition = /^ {0,3}\[([^\]\n]+)\]:[ \t]*(?:<([^>\n]+)>|(\S+)).*$/gm;
function attribute(tag, name) {
  const match = new RegExp("\\s" + name + "\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)'|([^\\s>]+))", "i").exec(tag);
  return (match?.[1] ?? match?.[2] ?? match?.[3] ?? "").replace(/&amp;/gi, "&");
}

function paragraphBlocks(text, refs, blocks) {
  const addText = part => {
    if (refs.size) part = part.replace(definition, (line, name) =>
      refs.has(name.trim().toLowerCase()) ? "" : line);
    if (part.trim()) blocks.push({ text: part.replace(/!+\[(\]?)/g, (_, empty) => empty ? "[Image]" : "[") });
  };
  let cursor = 0, match;
  pictures.lastIndex = 0;
  while ((match = pictures.exec(text))) {
    if (match[1] || text[match.index - 1] === "\\") continue;
    const html = match[0][0] === "<";
    const alt = html ? attribute(match[0], "alt") : match[2];
    const url = html ? attribute(match[0], "src") :
      match[3] || match[4] || refs.get((match[5] || alt).trim().toLowerCase());
    if (!html && !url) continue;
    const link = text[match.index - 1] === "[" && linked.exec(text.slice(pictures.lastIndex));
    addText(text.slice(cursor, match.index - (link ? 1 : 0)));
    if (link) pictures.lastIndex += link[0].length;
    blocks.push({ image: true, alt, url: url.replace(/\\([()])/g, "$1"), href: link && (link[1] || link[2]) });
    cursor = pictures.lastIndex;
  }
  addText(text.slice(cursor));
}

export function markdownBlocks(body, compact = false) {
  const lines = body.split(/\r\n?|\n/), blocks = [];
  const refs = new Map();
  if (body.includes("![") && body.includes("]:")) {
    const names = new Set();
    for (const m of body.matchAll(/!\[([^\]\n]*)\](?:\[([^\]\n]*)\])?(?!\()/g))
      names.add((m[2] || m[1]).trim().toLowerCase());
    for (const m of body.matchAll(definition)) {
      const name = m[1].trim().toLowerCase();
      if (names.has(name)) refs.set(name, m[2] || m[3]);
    }
  }
  let start = 0, budget = 2400;
  function paragraph(end) {
    paragraphBlocks(lines.slice(start, end).join("\n"), refs, blocks);
  }
  function snippet(info, code, original) {
    // Bound native elements on pasted logs and minified files. Keep the
    // original code for copying, including tabs and blank lines.
    const source = code.join("\n");
    const language = info.split(/\s/, 1)[0];
    const diagram = /^(?:mermaid|mmd)$/i.test(language) ? { text: source, start: 0 } : null;
    if (compact) return blocks.push({ diagram, text: original });
    const tokens = fencedTokens(info, code.map(line => line.length > 4096 ? "" : line));
    const rows = [];
    for (let n = 0; n < code.length; n++) {
      if (budget <= 0) {
        rows.push({ text: code.slice(n).join("\n") });
        break;
      }
      const spans = tokens.next().value;
      const runs = spans.length && spans.length <= 96 ? codeRuns(code[n], spans) : null;
      budget -= 1 + (runs?.length ?? 0);
      rows.push({ text: code[n], runs });
    }
    blocks.push({ source, language, rows, pan: new DiffScroll(), diagram, start: 0 });
  }
  const indented = /^(?:    |\t)/;
  for (let i = 0; i < lines.length; i++) {
    const mark = /^( {0,3})(`{3,}|~{3,})(.*)$/.exec(lines[i]);
    if (mark && !(mark[2][0] === "`" && mark[3].includes("`"))) {
      paragraph(i);
      const code = [], first = i;
      while (++i < lines.length) {
        const close = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(lines[i]);
        if (close?.[1].startsWith(mark[2])) break;
        const line = lines[i];
        let skip = 0;
        while (skip < mark[1].length && line[skip] === " ") skip++;
        code.push(line.slice(skip));
      }
      snippet(mark[3].trim(), code, compact && lines.slice(first, i + 1).join("\n"));
    } else if (indented.test(lines[i]) && lines[i].trim() && !lines[i - 1]?.trim()) {
      paragraph(i);
      const code = [], first = i;
      do {
        code.push(lines[i].replace(indented, ""));
        i++;
      } while (i < lines.length && (indented.test(lines[i]) || !lines[i].trim()));
      while (code.length && !code.at(-1).trim()) code.pop();
      snippet("", code, compact && lines.slice(first, i).join("\n"));
      i--;
    } else continue;
    start = i + 1;
  }
  paragraph(lines.length);
  return blocks;
}

// Virtual rows in the editor use a compact label and a separate preview.
export function mediaPreview(body) {
  if (!/!\[|<img\b|(?:`{3,}|~{3,})[ \t]*(?:mermaid|mmd)\b/i.test(body)) return null;
  const blocks = markdownBlocks(body, true);
  if (!blocks.some(b => b.diagram || b.image)) return null;
  return blocks.map(b => b.diagram ? "[Mermaid]" : b.image ? "[" + (b.alt || "Image") + "]" : b.text).join("\n");
}

function openLink(url, cx) {
  if (/^https?:\/\/[^/?#\s\\]+(?:[/?#]|$)/i.test(url) && !/[\x00-\x1f\x7f\\]/.test(url))
    cx.open_url(url);
}

function renderSnippet(id, block, t) {
  const { pan, rows, source, language } = block;
  const font = settings(), zoom = font.zoom || 1, colors = sourceColors(t.background);
  const code = v_flex().flex_none().min_w_full().font_family(font.font_family)
    .text_size(12.5).line_height("20px").text_color(colors.foreground).whitespace_nowrap()
    .children(rows.map(row => row.runs
      ? h_flex().flex_none().h(20).items_center().children(row.runs.map(([value, kind]) =>
        div().flex_none().text_color(colors[kind] ?? colors.foreground).child(value)))
      : div().flex_none().min_h(20).child(row.text.replace(/\t/g, "    "))));
  return v_flex().flex_none().min_w(0).rounded(6).bg(t.background).border_1().border_color(t.border)
    .child(h_flex().flex_none().items_center().px(10).py(4).gap(6).text_size(12).text_color(t.muted)
      .child(div().min_w(0).flex_1().truncate().child(language || "Code"))
      .child(div().id(id + "-copy").rounded(4).px(6).py(2).cursor_pointer().child("Copy")
        .hover(s => s.bg(t.hover).text_color(t.foreground)).on_click((_, cx) => cx.write_to_clipboard(source))))
    .child(v_flex().flex_none().min_w(0).mx(12).pb(9).relative()
      .child(h_flex().flex_none().w_full().child(pan.viewport(id, code, zoom)))
      .when(pan.limit > 0, el => el.pb(15).child(pan.bar(id, 0, zoom, t))));
}

function visual(id, block, media, t) {
  const diagram = block.diagram;
  const item = block.image && media.images.get(block.url);
  const result = diagram ? media.diagrams?.items.get(block.source) : item?.picture;
  const error = diagram ? (media.diagrams ? result?.error : "Mermaid renderer unavailable") : item?.error;
  const deferred = diagram && !error && !media.enabled.has(block.source);
  const ready = !!result?.path;
  const title = diagram ? "Mermaid" : block.alt || "Image";
  const zoom = settings().zoom || 1;
  const scale = ready ? Math.min(1, (block.width || 320) / result.width, 440 / result.height) : 1;
  const host = item?.target?.host;
  const origin = host ? " · " + (host.length > 44 ? "…" + host.slice(-43) : host) : "";
  const button = (key, label, fn) => div().id(id + "-" + key).flex_none().rounded(4).px(7).py(3)
    .cursor_pointer().text_color(t.accent).hover(s => s.bg(t.hover)).child(label)
    .on_click((_, cx) => { fn(cx); cx.notify(); });
  const header = h_flex().flex_none().items_center().gap(6).min_h(30).px(8).text_size(12)
    .text_color(t.muted).child(div().flex_1().min_w(0).truncate().child(title).tooltip(title))
    .when(!!error, el => el.child(div().min_w(0).truncate().text_color(t.ansi1).child(error).tooltip(error)))
    .when(!!deferred, el => el.child(button("render", "Render diagram", cx => media.renderDiagram(block.source, cx))))
    .when(!ready && !error && !deferred && !!(diagram || item?.loading), el => el.child(div().child(diagram ? "Rendering…" : "Loading…")))
    .when(!ready && !item?.loading && !!item?.target, el => el.child(button("load", (error ? "Retry" : "Load image") +
      origin, cx => media.load(item, cx)).tooltip(item.target.url || item.target.path || "Embedded image")))
    .when(!!error && !!item, el => el.child(button("pr", "Open request ↗", cx => cx.open_url(webUrl(media.repo, media.pr)))))
    .when(/^https?:\/\//i.test(block.href), el => el.child(button("link", "Open link ↗",
      cx => openLink(block.href, cx)).tooltip(block.href)))
    .when(scale < 1 && !block.showSource, el => el.child(button("size", block.actual ? "Fit" : "Expand",
      () => { block.actual = !block.actual; })))
    .when(!!diagram && !error, el => el.child(button("source", block.showSource ? "Diagram" : "Source",
      () => { block.showSource = !block.showSource; })));
  const frame = v_flex().id(id + "-frame").min_w(0).flex_none().rounded(6).overflow_hidden()
    .border_1().border_color(t.border).bg(t.chrome).child(header)
    .on_size_change(({ width }, cx) => {
      const available = Math.max(1, width / zoom - 20);
      if (available !== block.width) { block.width = available; cx.notify(); }
    });
  if (diagram && (block.showSource || error)) return frame.child(renderSnippet(id + "-code", block, t));
  if (!ready) return frame;
  const factor = block.actual ? 1 : scale;
  const picture = image(result.path).flex_none().w(Math.max(1, result.width * factor)).h(Math.max(1, result.height * factor));
  const pan = block.pictureScroll ??= new DiffScroll();
  const content = h_flex().min_w_full().flex_none().justify_center().child(picture);
  return frame.child(v_flex().flex_none().min_w(0).mx(9).pb(9).relative()
    .child(h_flex().w_full().flex_none().child(pan.viewport(id, content, zoom)))
    .when(pan.limit > 0, el => el.pb(15).child(pan.bar(id, 0, zoom, t))));
}

// Reuse lexer output and horizontal positions while typing a reply. Keep
// view state off the provider objects, which can be serialized to disk.
const parsed = new WeakMap();
function blocksFor(item) {
  if (!item?.body) return [];
  let entry = parsed.get(item);
  if (!entry || entry.body !== item.body) {
    entry = { body: item.body, blocks: markdownBlocks(item.body) };
    parsed.set(item, entry);
  }
  return entry.blocks;
}

export function prepareMedia(model, scope, items, cx) {
  const blocks = items.flatMap(blocksFor).filter(b => b.image || b.diagram);
  if (model.media && (model.media.pr !== scope.pr || !blocks.length)) {
    model.media.close();
    model.media = null;
  }
  if (!blocks.length) return;
  const media = model.media ??= new ReviewMedia(scope);
  media.update(blocks, settings().dark, cx);
  return media;
}

export function reviewBody(id, item, t, media) {
  return v_flex().min_w(0).flex_none().gap(10).children(blocksFor(item).map((block, i) => {
    const key = id + "-" + i;
    if (block.diagram || block.image) return visual(key, block, media, t);
    return block.text == null ? renderSnippet(key, block, t) :
      TextView.markdown(key, block.text).raw_html(false).selectable(true).scrollable(false)
        .on_link_click(openLink).w_full().text_size(13).text_color(t.foreground);
  }));
}
