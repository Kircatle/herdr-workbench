import { initialTokens } from "./syntax.js";

// Split before expanding tabs. Lexer offsets refer to the original UTF-16
// string. Attach whitespace to the next token to avoid wrapping it alone.
export function codeRuns(code, spans) {
  const parts = [];
  let start = 0;
  function add(end, kind) {
    if (end <= start) return;
    parts.push([code.slice(start, end).replace(/\t/g, "    "), kind]);
    start = end;
  }
  for (const [a, b, kind] of spans) {
    if (a > start && /\S/.test(code.slice(start, a))) add(a);
    add(b, kind);
  }
  add(code.length);
  return parts;
}

// A unified patch interleaves two source files. Feed context to both lexers,
// but only paint it once, using the new file's syntax. A hunk boundary skips
// unknown source and must end any preceding multiline string or comment.
export function highlightDiff(file, rows, previous) {
  function side(key, path) {
    let context = previous?.[key] ?? [];
    const batch = [];
    function flush() {
      if (!batch.length) return;
      // Keep minified files out of the lexer and bound the number of native
      // text elements. The actual patch and comment positions stay intact.
      const lines = context.concat(batch.map(r => r.text.length > 4097 ? "" : r.text.slice(1)));
      const lexer = initialTokens(path, lines);
      for (let i = 0; i < context.length; i++) lexer.next();
      for (const row of batch) {
        const spans = lexer.next().value;
        if ((key === "next" || row.next == null) && spans.length && spans.length <= 96)
          row.runs = codeRuns(row.text.slice(1), spans);
      }
      batch.length = 0;
      // A page break can be inside a hunk. Carry a small source window
      // alongside its cursor so paging back uses the same syntax context.
      context = lines.slice(-48);
    }
    for (const row of rows) {
      if (row[key] != null) batch.push(row);
      else if (row.text.startsWith("@@")) {
        flush();
        context = [];
      }
    }
    flush();
    return context;
  }
  return { old: side("old", file.previous_filename || file.filename), next: side("next", file.filename) };
}
