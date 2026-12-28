// Check visibility before adapters discard the provider's draft flags.
export function unpublished(item) {
  return item?.deleted || item?.deleted_at || item?.pending || item?.draft ||
    item?.type === "DraftNote" || /^(PENDING|DRAFT|DELETED)$/i.test(item?.state);
}

// Provider IDs are local to a pull request. Keep this index alongside the
// compared commits, never in persisted file props, the PR list or Git state.
export function publishedIndex(comments, files) {
  const paths = new Map(), byId = new Map(), seen = new Set();
  const names = new Set(files.map(file => file.filename));
  const renamed = new Map();
  for (const file of files) {
    const old = file.previous_filename;
    if (!old || names.has(old) || /^(copied|C)$/i.test(file.status)) continue;
    renamed.set(old, renamed.has(old) ? null : file.filename);
  }
  for (const item of comments) if (item?.id != null) byId.set(String(item.id), item);
  // Replies can arrive before the parent or on a different API page.
  const anchorOf = item => {
    const chain = new Set();
    while (item?.replyTo != null && byId.has(String(item.replyTo))) {
      if (chain.has(item) || chain.size >= 100 || item.outdated) return;
      chain.add(item);
      item = byId.get(String(item.replyTo));
    }
    if (item && !item.outdated && item.path && ["LEFT", "RIGHT"].includes(item.side) &&
        Number.isSafeInteger(item.line) && item.line > 0) return item;
  };
  for (const item of comments) {
    if (!item || item.outdated || item.deleted || item.pending || typeof item.body !== "string" ||
        !item.body.trim() || (item.id != null && seen.has(String(item.id)))) continue;
    const anchor = anchorOf(item);
    if (!anchor) continue;
    const { side, line } = anchor;
    const path = side === "LEFT" && renamed.has(anchor.path) ? renamed.get(anchor.path) : anchor.path;
    if (!path) continue;
    if (item.id != null) seen.add(String(item.id));
    if (!paths.has(path)) paths.set(path, []);
    paths.get(path).push({ id: item.id, author: item.author || "Unknown", body: item.body,
      createdAt: item.createdAt, replyTo: item.replyTo, side, line });
  }
  let total = 0;
  for (const items of paths.values()) {
    total += items.length;
    items.sort((a, b) => String(a.createdAt ?? "").localeCompare(String(b.createdAt ?? "")));
  }
  return { total, count: path => paths.get(path)?.length ?? 0, forFile: path => paths.get(path) };
}
