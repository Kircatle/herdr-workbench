function inline(source, start, end, mark) {
  const word = source.slice(start, end);
  if (!word.trim() || word.includes("\n")) return;
  const from = start + word.length - word.trimStart().length, to = end - (word.length - word.trimEnd().length);
  const text = source.slice(from, to);
  const before = source.slice(0, from), after = source.slice(to);
  // One star toggles italics, two toggle bold, three combine them.
  const symbols = mark === "**" ? ["**", "__"] : mark === "*" ? ["*", "_"] : [mark];
  for (const symbol of symbols) {
    if (!before.endsWith(symbol) || !after.startsWith(symbol)) continue;
    if (symbol.length === 1 && before.endsWith(symbol.repeat(2)) && !before.endsWith(symbol.repeat(3))) continue;
    const a = from - symbol.length;
    return { from: a, to: to + symbol.length, text, start: a, end: a + text.length };
  }
  if (mark === "`" && text.includes("`")) return;
  return { from, to, text: mark + text + mark, start: from + mark.length, end: to + mark.length };
}

export function formatEdit(source, { start, end }, action) {
  if (action === "**" || action === "*" || action === "`") return inline(source, start, end, action);
  const line = start ? source.lastIndexOf("\n", start - 1) + 1 : 0;
  const newline = source.indexOf("\n", line);
  const row = source.slice(line, newline < 0 ? source.length : newline);
  if (action === "task") {
    const task = /^(\s*(?:[-+*]|\d+[.)])\s+\[)([ xX])\]/.exec(row);
    if (!task) return;
    const from = line + task[1].length;
    return { from, to: from + 1, text: task[2] === " " ? "x" : " ", start, end };
  }
  if (action !== "#" && action !== "##") return;
  // A heading prefix would turn a list item, quote or table row into prose.
  if (/^(?: {4}|\t| {0,3}(?:>|[-+*]\s|\d+[.)]\s))/.test(row) || row.includes("|")) return;
  const prefix = /^ {0,3}#{1,6}(?:[ \t]+|$)/.exec(row)?.[0] ?? "";
  if (start < line + prefix.length || end > line + row.length) return;
  const text = prefix.trim() === action ? "" : action + " ";
  const delta = text.length - prefix.length;
  return { from: line, to: line + prefix.length, text, start: start + delta, end: end + delta };
}
