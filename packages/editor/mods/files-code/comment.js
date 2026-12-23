// EditorState ranges and string offsets are UTF-16. Replace the affected
// region once so the native undo stack sees a single edit.
export function toggleComment(state, { open, close }) {
  const source = state.value(), { start, end } = state.selected_range();
  const selected = start !== end;
  const from = start ? source.lastIndexOf("\n", start - 1) + 1 : 0;
  // A selection ending at column zero excludes the following line.
  const newline = source.indexOf("\n", selected ? end - 1 : end);
  const to = newline < 0 ? source.length : newline;
  if (close) {
    const a = selected ? start : from, b = selected ? end : to;
    const value = source.slice(a, b), body = value.trim();
    const left = a + value.length - value.trimStart().length, right = left + body.length;
    const remove = body.startsWith(open) && body.endsWith(close);
    const inner = remove ? body.slice(open.length, -close.length) : body;
    if (inner.includes(close) || (open === "<!--" && inner.includes(open))) return;
    const text = remove ? inner.replace(/^ | $/g, "") : open + " " + body + " " + close;
    state.set_selected_range({ start: left, end: right });
    state.replace(text);
    const pos = Math.max(left, Math.min(left + text.length, start + (remove ? -open.length - 1 : open.length + 1)));
    state.set_selected_range(selected ? { start, end: end + text.length - body.length } : { start: pos, end: pos });
    return;
  }

  const lines = source.slice(from, to).split("\n");
  let indent = Infinity, remove = true;
  for (const line of lines) {
    const col = line.search(/\S/);
    if (col < 0) continue;
    indent = Math.min(indent, col);
    if (!line.startsWith(open, col)) remove = false;
  }
  if (indent === Infinity) {
    if (lines.length > 1) return;
    indent = lines[0].length;
    remove = false;
  }

  // Align markers at the shallowest indent. Remap both selection edges
  // across each insertion or deletion, including a caret inside a marker.
  let offset = from, first = start, last = end;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i], col = remove ? line.search(/\S/) : indent;
    if (lines.length === 1 || line.trim()) {
      const at = offset + col;
      const count = remove ? open.length + Number(line[col + open.length] === " ") : 0;
      const insert = remove ? "" : open + " ";
      const move = pos => pos < at ? pos : Math.max(at, pos - count) + insert.length;
      if (!selected || first !== at) first = move(first);
      last = move(last);
      lines[i] = line.slice(0, col) + insert + line.slice(col + count);
    }
    offset += lines[i].length + 1;
  }
  state.set_selected_range({ start: from, end: to });
  state.replace(lines.join("\n"));
  state.set_selected_range({ start: first, end: last });
}
