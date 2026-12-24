// All positions refer to the original UTF-16 buffer, including blank lines,
// cell padding and hidden Markdown delimiters. Never serialize a parsed page.
function span(text, start) {
  return { text, start, end: start + text.length };
}

function cells(line) {
  const { text, start } = line;
  const bars = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\\") i++;
    else if (text[i] === "`") {
      let ticks = "`";
      while (text[i + 1] === "`") { i++; ticks += "`"; }
      const close = text.indexOf(ticks, i + 1);
      if (close >= 0) i = close + ticks.length - 1;
    } else if (text[i] === "|") bars.push(i);
  }
  if (!bars.length) return null;
  const first = text.slice(0, bars[0]).trim(), last = text.slice(bars[bars.length - 1] + 1).trim();
  if (first) bars.unshift(-1);
  if (last) bars.push(text.length);
  const items = bars.slice(1).map((end, index) => {
    const left = bars[index] + 1;
    const value = text.slice(left, end), content = value.trim();
    const indent = content ? value.length - value.trimStart().length : Math.min(1, value.length);
    return { ...span(content, start + left + indent), left: start + left, right: start + end };
  });
  if (!items.length) return null;
  return { ...line, cells: items, trailing: !last };
}

function tableAt(lines, i) {
  if (!lines[i + 1]?.text.includes("|") || !lines[i].text.includes("|")) return;
  const rule = cells(lines[i + 1]);
  if (!rule || !rule.cells.every(cell => /^:?-+:?$/.test(cell.text))) return;
  const header = cells(lines[i]), width = rule.cells.length;
  if (header?.cells.length !== width) return;
  const rows = [header];
  for (let j = i + 2; j < lines.length; j++) {
    const row = cells(lines[j]);
    if (row?.cells.length !== width) break;
    rows.push(row);
  }
  return { type: "table", start: header.start, end: Math.max(rule.end, rows[rows.length - 1].end), rows, rule, width };
}

export function tableEdit(table, action, col = 0) {
  if (action === "row") {
    const empty = "  |";
    const text = "\n|" + empty.repeat(table.width);
    const start = table.end + 3 + empty.length * col;
    return { from: table.end, to: table.end, text, start, end: start };
  }
  // Keep the original whitespace, alignments, and optional outer pipes.
  const row = line => {
    const last = line.cells[line.cells.length - 1];
    const before = line.trailing ? last.right + 1 - line.start : line.text.length;
    return line.text.slice(0, before) + (line.trailing ? "" : " |") +
      (line === table.rule ? " --- |" : "  |") + line.text.slice(before);
  };
  const [header, ...body] = table.rows;
  const text = [header, table.rule, ...body].map(row).join("\n");
  const start = table.start + row(header).trimEnd().length - 2;
  return { from: table.start, to: table.end, text, start, end: start };
}

export function cellAt(table, offset) {
  for (let r = 0; r < table.rows.length; r++) {
    const row = table.rows[r];
    if (offset < row.start || offset > row.end) continue;
    const c = row.cells.findIndex(cell => offset >= cell.left && offset <= cell.right);
    if (c >= 0) return { row: r, col: c, cell: row.cells[c] };
  }
}

// Markdown images can share a line with prose. Keep the runs between them
// separate so the native renderer never gets the image URL.
const destination = /\(\s*(?:<([^>]+)>|((?:\\.|[^\s()\\]|\([^()]*\))+))(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/;
const imagePattern = new RegExp(/!\[([^\]]*)\]/.source + destination.source, "g");
const linkedImage = new RegExp(/^\]/.source + destination.source);

function images(line) {
  if (!line.text.includes("![")) return;
  const runs = [];
  let cursor = 0, m;
  imagePattern.lastIndex = 0;
  while ((m = imagePattern.exec(line.text))) {
    if (line.text[m.index - 1] === "\\" || (line.text.slice(0, m.index).split("`").length % 2 === 0)) continue;
    // A linked badge has two distinct addresses. Only its image is loaded.
    const link = line.text[m.index - 1] === "[" && line.text[m.index - 2] !== "\\" &&
      linkedImage.exec(line.text.slice(imagePattern.lastIndex));
    const left = link ? m.index - 1 : m.index;
    if (left > cursor) runs.push(span(line.text.slice(cursor, left), line.start + cursor));
    if (link) imagePattern.lastIndex += link[0].length;
    cursor = imagePattern.lastIndex;
    const part = span(line.text.slice(left, cursor), line.start + left);
    if (link) part.href = (link[1] || link[2]).replace(/\\([()])/g, "$1");
    runs.push({ ...part, url: (m[2] || m[3]).replace(/\\([()])/g, "$1"), alt: m[1] });
  }
  if (!runs.length) return;
  if (cursor < line.text.length) runs.push(span(line.text.slice(cursor), line.start + cursor));
  return runs;
}

export function parseDocument(source, fencedTokens, standalone = false) {
  let start = 0, fence, lexer, opener;
  const textLines = source.split("\n");
  const lines = textLines.map(text => {
    const line = span(text, start);
    start = line.end + 1;
    return line;
  });
  // Keep the individual lines for hit testing, scroll targets and native
  // editing. They share one preview when the caret is outside the diagram.
  if (standalone) {
    const diagram = { start: 0, end: source.length, at: 0, text: source };
    const tokens = fencedTokens?.("mermaid", textLines);
    return lines.map(line => ({ ...line, type: "code", diagram, tokens: tokens?.next().value }));
  }
  const blocks = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const mark = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line.text);
    if (fence) {
      if (mark && mark[1].startsWith(fence) && !mark[2].trim()) {
        fence = null;
        line.type = "close";
        const first = lines[opener];
        if (/^(?:mermaid|mmd)(?:\s|$)/i.test(first.lang)) {
          const at = first.end + 1;
          const diagram = { start: first.start, end: line.end, at, text: source.slice(at, line.start) };
          for (let j = opener; j <= i; j++) lines[j].diagram = diagram;
        }
      } else {
        line.type = "code";
        line.tokens = lexer?.next().value;
      }
    } else if (mark) {
      fence = mark[1];
      opener = i;
      line.type = "open";
      line.lang = mark[2].trim();
      lexer = fencedTokens?.(line.lang, textLines, i + 1);
    } else {
      const table = tableAt(lines, i);
      if (table) {
        for (const row of table.rows) for (const cell of row.cells) cell.runs = images(cell);
        blocks.push(table);
        i += table.rows.length;
        continue;
      }
      const task = /^(\s*(?:[-+*]|\d+[.)])\s+\[)([ xX])\](?:\s+|$)/.exec(line.text);
      if (task) {
        line.task = { at: line.start + task[1].length, checked: task[2] !== " " };
        line.label = span(line.text.slice(task[0].length), line.start + task[0].length);
      }
      const content = line.label || line;
      content.runs = images(content);
    }
    blocks.push(line);
  }
  return blocks;
}

export function blockAt(blocks, pos) {
  let lo = 0, hi = blocks.length;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (blocks[mid].start <= pos) lo = mid;
    else hi = mid;
  }
  return lo;
}

// TextView resolves the clicked link, but only the editor knows the path of
// the document. Resolve relative paths on that same machine, never via a shell.
export function linkTarget(href, documentPath) {
  if (!href || /[\x00-\x1f\x7f]/.test(href)) return;
  if (href.startsWith("//")) href = "https:" + href;
  if (/^https?:\/\/[^/?#\s\\]+(?:[/?#]|$)/i.test(href)) return { url: href };
  if (!documentPath) return;
  const base = documentPath.replace(/\\/g, "/");
  const hash = href.indexOf("#");
  let anchor, path;
  try {
    anchor = hash < 0 ? "" : decodeURIComponent(href.slice(hash + 1));
    path = decodeURIComponent(href.split(/[?#]/, 1)[0]).replace(/\\/g, "/");
  } catch { return; }
  if (/[\x00-\x1f\x7f]/.test(path + anchor)) return;
  path = path.replace(/^file:(?:\/\/(?:localhost)?)?(?=\/(?!\/))/i, "");
  if (/^\/[a-z]:\//i.test(path) && /^[a-z]:\//i.test(base)) path = path.slice(1);
  if (path.startsWith("//") || (/^[a-z][a-z0-9+.-]*:/i.test(path) && !/^[a-z]:\//i.test(path))) return;
  if (!path) path = base;
  else if (!/^(?:\/|[a-z]:\/)/i.test(path)) path = base.slice(0, base.lastIndexOf("/") + 1) + path;
  const root = /^(?:[a-z]:)?\//i.exec(path)?.[0];
  if (!root) return;
  const segments = [];
  for (const segment of path.slice(root.length).split("/")) {
    if (segment === "..") segments.pop();
    else if (segment && segment !== ".") segments.push(segment);
  }
  path = root + segments.join("/");
  const at = /^L([1-9]\d*)(?:C([1-9]\d*))?(?:-L?\d+(?:C\d+)?)?$/i.exec(anchor);
  if (at) return { path, line: Number(at[1]) - 1, character: Number(at[2] || 1) - 1 };
  return { path, line: 0, character: 0, markdown: { anchor } };
}

// Index headings on demand. Repeated heading names get the same -1, -2
// suffixes as on GitHub. Fenced code and table rows are never headings.
export function headingIndex(blocks, anchor) {
  if (!anchor || anchor === "top") return 0;
  const wanted = anchor.toLowerCase().replace(/\s/g, "-");
  const used = new Map();
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    if (block.type) continue;
    const title = /^ {0,3}#{1,6}\s+(.+)$/.exec(block.text)?.[1];
    if (!title) continue;
    const slug = title.replace(/\s+#+\s*$/, "").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      .trim().toLowerCase().replace(/[^\p{L}\p{N}\p{M}_\s-]/gu, "").replace(/\s/g, "-");
    let id = slug, n = used.get(slug) ?? 0;
    while (used.has(id)) id = slug + "-" + ++n;
    if (id === wanted) return i;
    used.set(slug, n);
    used.set(id, 0);
  }
  return -1;
}

// Split only at token, soft-wrap and selection boundaries. Offsets in a
// lexer's row are local, whereas the editor's selection is document-wide.
export function fragments(run, from, to, range) {
  const a = range?.start - run.start, b = range?.end - run.start;
  const result = [];
  function add(end, kind) {
    end = Math.min(to, end);
    while (from < end) {
      const next = from < a ? Math.min(a, end) : from < b ? Math.min(b, end) : end;
      result.push({ start: from, end: next, kind, selected: from >= a && from < b });
      from = next;
    }
  }
  for (const [left, right, kind] of run.tokens || []) {
    if (left >= to) break;
    if (right <= from) continue;
    add(left);
    add(right, kind);
  }
  add(to);
  return result;
}

export function wordAt(run, position) {
  const offset = position - run.start;
  const re = /[\p{L}\p{M}\p{N}_]+|[^\s]/gu;
  let word, before;
  while ((word = re.exec(run.text))) {
    if (word.index <= offset && offset <= re.lastIndex) {
      const start = run.start + word.index;
      const range = { start, end: start + word[0].length };
      if (offset < re.lastIndex || /[\p{L}\p{N}]/u.test(word[0])) return range;
      before = range;
    }
  }
  return before || { start: position, end: position };
}
