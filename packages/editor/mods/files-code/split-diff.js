import { div, image, svg } from "gpui-kit";
import { h_flex, v_flex, v_virtual_list, Scrollbar, VirtualListScrollHandle, Textarea, TextareaState } from "gpui-base";
import { run, settings, theme } from "herdr";
import { sourceColors, initialTokens, fencedTokens } from "./syntax.js";
import { projectIcon } from "./project-icons.js";
import { applyChange, patch } from "./source-git.js";

export const revision = ({ kind, commit, number, prefix }) => kind === "review" ? (prefix || "PR") + " #" + number :
  kind === "staged" ? "Index" : commit ? commit.slice(0, 8) : "Working Tree";

const expired = "Review expired. Open this request again in Git reviews to load the latest files.";
function reviewSession(diff) {
  const session = globalThis[Symbol.for("herdr.git-reviews")]?.get(diff.commit);
  return session && session.id === diff.commit && session.number === diff.number && session.prefix === diff.prefix
    ? session : null;
}

// Replacements share a visual row, but their two sides are independent
// comment targets. Unchanged context needs both coordinates after insertions.
function reviewTarget(row, side, file) {
  if (!file || !row[side]) return null;
  const left = row.changed && side === "left";
  const old = left || !row.changed ? row.left?.number ?? row.oldNumber ?? null : null;
  const next = left ? null : row.right.number;
  const line = next ?? old;
  if (!Number.isSafeInteger(line) || line <= 0) return null;
  return { path: file.filename, previousPath: file.previous_filename, old, next, line, side: left ? "LEFT" : "RIGHT" };
}

const expandTabs = raw => !raw.includes("\t") ? raw :
  raw.replace(/[^\t]*\t/g, s => s.slice(0, -1) + " ".repeat(4 - (s.length - 1) % 4));

// Git emits the removed lines of a replacement first, then the additions.
// Give the shorter side blank rows so both line numbers stay aligned.
export function parsePatch(text, showHunks = false) {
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
      if (showHunks) rows.push({ hunk: line.slice(0, 240).replace(/\r$/, "") });
      continue;
    }
    if (left == null) continue;
    if (line.startsWith("\\") && last) { last.noNewline = true; continue; }
    if (!line) continue;
    if (line.length > 12001 || rows.length + removed.length + added.length >= 50000)
      throw new Error("Comparison exceeds 50,000 lines or 12,000 characters on one line");
    const raw = line.slice(1).replace(/\r$/, "");
    const value = expandTabs(raw);
    if (line[0] === "-") removed.push(last = { number: left++, value });
    else if (line[0] === "+") added.push(last = { number: right++, value });
    else if (line[0] === " ") {
      flush();
      rows.push({ left: { number: left++, value }, right: last = { number: right++, value } });
    } else continue;
    if (showHunks && raw !== value) last.raw = raw;
  }
  flush();
  const note = !text ? "No differences" : /Binary files |GIT binary patch/.test(text) ? "Binary file changed"
    : text.split("\n").filter(s => /^(old mode |new mode |new file |deleted file |rename )/.test(s)).join(" · ") || "No text differences";
  return { rows, changes, plus, minus, note };
}

const removedFile = file => /^(?:removed|deleted|D)$/i.test(file.status);
const addedFile = file => /^(?:added|new|A)$/i.test(file.status);

// Unfold replacements in patch order. Keep old and new coordinates even
// in the gaps between hunks, where the full view displays only the new side.
function fullFile(split, file, source) {
  const removed = removedFile(file), added = addedFile(file);
  const { plus, minus } = split;
  const mismatch = () => { throw new Error("The patch does not match the reviewed file. Refresh the review or use Split."); };
  // A complete creation or deletion patch needs no other Git object.
  if (source == null && (!(added || removed) || !split.rows.length || /[\0\ufffd]/.test(file.patch))) mismatch();
  if (source?.length > 2_000_000 || source?.includes("\0")) throw new Error("This file is too large or binary. Use Split.");
  const lines = source ? source.split("\n") : [];
  if (source?.endsWith("\n")) lines.pop();
  if (lines.length + (removed ? 0 : minus) > 50000 || lines.some(s => s.length > (s.endsWith("\r") ? 12001 : 12000)))
    throw new Error("File exceeds 50,000 lines or 12,000 characters on one line. Use Split.");
  const rows = [], changes = [];
  let old = 1, next = 1, oldEnd = 1, nextEnd = 1;
  function outside(until) {
    if (until < next || until > lines.length + 1) mismatch();
    while (next < until) {
      const raw = lines[next - 1].replace(/\r$/, "");
      const line = { number: next, value: expandTabs(raw) };
      if (line.value !== raw) line.raw = raw;
      const row = removed ? { left: line } : { right: line };
      if (added || removed) {
        if (!changes.length) changes.push(0);
        row.changed = true;
        row.change = 0;
      } else if (split.rows.length || file.status === "unchanged" || (file.additions === 0 && file.deletions === 0)) {
        row.oldNumber = old;
      }
      rows.push({ ...row, outside: true });
      old++; next++;
    }
  }
  function append(left, right, changed) {
    if ((left && left.number !== old) || (right && right.number !== next)) mismatch();
    const line = removed ? left : right;
    if (source != null && line) {
      if (lines[line.number - 1]?.replace(/\r$/, "") !== (line.raw ?? line.value)) mismatch();
      if (line.noNewline && (line.number !== lines.length || source.endsWith("\n"))) mismatch();
    }
    if (left) old++;
    if (right) next++;
    // Lexing depends on the surrounding code. Don't reuse Split's spans.
    rows.push({ left: left && { ...left, spans: null }, right: right && { ...right, spans: null },
      changed, change: changed ? changes.length - 1 : undefined });
  }
  for (let i = 0; i < split.rows.length;) {
    const row = split.rows[i++];
    if (row.hunk) {
      const h = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(row.hunk);
      if (!h || old !== oldEnd || next !== nextEnd) mismatch();
      // A zero-length span names the preceding line.
      const before = Number(h[2] ?? 1), after = Number(h[4] ?? 1);
      const a = Number(h[1]) + (before === 0 ? 1 : 0), b = Number(h[3]) + (after === 0 ? 1 : 0);
      // A file type change may contain a full deletion and a new creation.
      if (a === 1 && b === 1 && !before && old > 1 && next === 1) old = 1;
      if (a - old !== b - next || ((added || removed) && b !== next)) mismatch();
      if (b !== next) outside(b);
      oldEnd = a + before;
      nextEnd = b + after;
    } else if (row.changed) {
      changes.push(rows.length);
      const start = i - 1;
      while (split.rows[i]?.change === row.change) i++;
      for (let j = start; j < i; j++) if (split.rows[j].left) append(split.rows[j].left, null, true);
      for (let j = start; j < i; j++) if (split.rows[j].right) append(null, split.rows[j].right, true);
    } else append(row.left, row.right, false);
  }
  if (old !== oldEnd || next !== nextEnd) mismatch();
  if (split.rows.length && ((file.additions != null && Number(file.additions) !== plus) ||
      (file.deletions != null && Number(file.deletions) !== minus))) mismatch();
  if ((added || removed) && split.rows.length) {
    if ((added ? old : next) !== 1 || (source != null && lines.length !== plus + minus)) mismatch();
  } else outside(lines.length + 1);
  return { rows, changes, plus: added ? rows.length : plus, minus: removed ? rows.length : minus, note: "Empty file" };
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

export function wrapRows(rows, columns, annotations) {
  const items = [], starts = [];
  for (const [index, row] of rows.entries()) {
    const left = wrap(row.left, columns), right = wrap(row.right, columns);
    starts.push(items.length);
    if (row.hunk) items.push({ row, index, first: true });
    let leftAt = 0, rightAt = 0;
    for (let i = 0; i < Math.max(left.length, right.length); i++) {
      items.push({ row, index, first: !i, left: left[i], right: right[i], leftAt, rightAt });
      leftAt += left[i]?.length ?? 0;
      rightAt += right[i]?.length ?? 0;
    }
    annotations?.append(items, row);
  }
  return { items, starts };
}

// A virtual row has a fixed height. Format each logical line before wrapping
// it so inline styles and the code lexer's multiline state survive a reflow.
function* commentLines(body) {
  const lines = body.split(/\r\n?|\n/).map(expandTabs);
  let fence, lexer;
  for (const [i, raw] of lines.entries()) {
    const mark = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(raw);
    if (fence) {
      if (mark && mark[1].startsWith(fence) && !mark[2].trim()) fence = null;
      else yield { value: raw, code: true, spans: lexer.next().value };
      continue;
    }
    if (mark && !mark[2].includes(mark[1][0])) {
      fence = mark[1];
      lexer = fencedTokens(mark[2], lines, i + 1);
      continue;
    }
    const heading = /^ {0,3}#{1,6} +/.exec(raw);
    const prose = heading ? raw.slice(heading[0].length) : raw.replace(/^( *)[-*+] /, "$1• ");
    const spans = [];
    let removed = 0;
    const inline = /(?<!\\)(?:`[^`]+`|\*\*[^*]+\*\*|\b__[^_]+__\b|\*[^*\s][^*]*\*|\b_[^_\s][^_]*_\b)/g;
    const value = prose.replace(inline, (part, at) => {
      const n = part[0] === part[1] ? 2 : 1, text = part.slice(n, -n);
      const start = at - removed;
      spans.push([start, start + text.length, n === 2 ? "strong" : part[0] === "`" ? "code" : "emphasis"]);
      removed += 2 * n;
      return text;
    });
    yield { value, heading: !!heading, spans };
  }
}

// Published comments occupy their own virtual rows below the *last* wrapped
// fragment. Keep them out of the patch, token stream and code coordinates.
function inlineComments(comments, columns, folded, session) {
  const LEFT = new Map(), RIGHT = new Map(), stops = [];
  for (const comment of comments) {
    const side = comment.side === "LEFT" ? LEFT : RIGHT;
    if (!side.has(comment.line)) side.set(comment.line, []);
    side.get(comment.line).push(comment);
  }
  function append(items, side, line) {
    const group = side.get(line);
    if (!group) return;
    side.delete(line);
    for (const comment of group) {
      const collapsed = folded.has(comment);
      stops.push(items.length);
      const compact = session.mediaPreview?.(comment.body);
      const lines = commentLines(compact ?? comment.body);
      items.push({ comment, collapsed, preview: collapsed ? lines.next().value?.value : "" });
      if (collapsed) continue;
      for (const content of lines) {
        let offset = 0;
        for (const text of wrap(content, columns)) {
          items.push({ comment, text, content, offset });
          offset += text.length;
        }
      }
      if (compact != null) items.push({ comment, media: true });
    }
  }
  return { stops, append(items, row) {
    append(items, LEFT, row.left?.number ?? row.oldNumber);
    append(items, RIGHT, row.right?.number);
  } };
}

function commentRow({ comment, text, collapsed, preview, content, offset, media }, height, t, width, colors) {
  const left = comment.side === "LEFT", reply = !!comment.replyTo;
  const date = String(comment.createdAt ?? "").slice(0, 10);
  const line = (left ? "Old " : "New ") + comment.line;
  const bar = h_flex().h(height).w_full().items_center().overflow_hidden().cursor_pointer()
    .bg(t.chrome).pl(reply ? 22 : 10).pr(10).gap(7).border_l(2).border_color(t.accent);
  if (media) return bar.hover(s => s.bg(t.hover))
    .child(div().pl(21).text_size(12).text_color(t.accent).font_medium().child("View media ↗"));
  if (content) {
    if (content.code) bar.bg(t.background);
    const body = h_flex().pl(21).whitespace_nowrap()
      .when(content.heading, el => el.font_semibold().text_color(colors.heading));
    return bar.child(content.spans.length ? body.children(coloredText(text, content.spans, offset, colors)) : body.child(text));
  }
  return bar.bg(t.raised).text_size(12).hover(s => s.bg(t.hover))
    .child(svg("mods/files-code/chevron-" + (collapsed ? "right" : "down") + ".svg").size(14).flex_none().text_color(t.muted))
    .child(div().text_color(t.accent).font_semibold().truncate().child((reply ? "↳ " : "") + comment.author))
    .child(div().flex_none().text_color(t.muted).child(line))
    .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(preview ?? ""))
    .when(!!date && width > 380, el => el.child(div().flex_none().text_color(t.muted).child(date)));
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
  return coloredText(text, line.spans, offset, colors);
}

function coloredText(text, spans, offset, colors) {
  const result = [];
  let from = 0;
  const add = (end, kind) => {
    if (end <= from) return;
    const value = text.slice(from, end).replace(/ /g, "\u00a0");
    if (kind === "strong") result.push(div().font_semibold().child(value));
    else if (kind === "emphasis") result.push(div().italic().child(value));
    else result.push(colors[kind] ? div().text_color(colors[kind]).child(value) : value);
    from = end;
  };
  for (const [a, b, kind] of spans) {
    if (b <= offset) continue;
    if (a >= offset + text.length) break;
    add(a - offset);
    add(Math.min(b - offset, text.length), kind);
  }
  add(text.length);
  return result;
}

export class SplitDiff {
  constructor(doc, openFile, cx, pin) {
    this.doc = doc;
    this.openFile = openFile;
    this.scroll = VirtualListScrollHandle.new();
    this.handle = cx.focus_handle();
    this.selected = 0;
    this.data = parsePatch("");
    if (doc.diff.kind === "review") {
      this.folded = new WeakSet();
      this.full = doc.diff.full === true;
      this.pendingLine = doc.diff.line;
      this.message = TextareaState.new({ placeholder: "Comment on this line…", rows: 2 });
      this.message.set_auto_grow(2, 5);
      this.message.on("change", (_, cx) => {
        if (this.message.value()) pin?.();
        cx.notify();
      });
    }
    this.refresh(cx);
  }

  // Review props can survive an app restart. Never resolve an opaque review
  // ID as a Git commit or keep the session's authenticated callbacks alive.
  syncReview() {
    const { file, diff } = this.doc;
    const session = reviewSession(diff);
    if (!session && this.error === expired) return null;
    const same = session && this.binding?.has(session);
    const advanced = same && session.version !== this.reviewVersion;
    // A squash can replace every commit without changing a single file.
    // Don't revive the old tab's contents when Files indexes that path.
    if ((!same && this.splitData) || (advanced && session.comparison && !session.files.length)) this.full = false;
    const empty = !!session?.comparison && !session.files.length && !this.full;
    const entry = empty ? undefined : session?.files.find(item => item.filename === file) ?? session?.fileAt?.(file);
    if (same && !advanced && empty === this.empty && this.reviewFile === entry && this.text === entry?.patch) return session;
    this.empty = empty;
    this.reviewVersion = session?.version;
    this.reloadRevision = (advanced && !empty && (this.full || !entry || entry.status === "unchanged")) ||
      (same && this.full && !this.reviewFile && !!entry);
    this.resolving = this.pendingComment = this.lastComment = this.notice = null;
    if (advanced) {
      this.pendingLine = null;
      if (!this.message.value()) this.target = this.anchorBinding = this.rejected = this.commentError = null;
    }
    this.editRow = null;
    this.fullData = this.sourceRequest = null;
    this.binding = session ? new WeakSet([session]) : null;
    this.reviewFile = entry;
    this.text = entry?.patch;
    this.selected = 0;
    this.data = parsePatch("");
    this.error = !session ? expired : !entry && !empty ? "This file is missing from the review snapshot." : null;
    if (empty) this.data.note = "No changes";
    if (this.target) this.commentError = "The review changed. This draft cannot be sent to a different snapshot.";
    if (entry) {
      try {
        this.data = parsePatch(entry.patch ?? "", true);
        if (!entry.patch) this.data.note = entry.status === "unchanged" ? "No differences. Select File to view this file."
          : "No text diff available. The file may be binary, renamed or too large.";
        this.reveal = true;
      } catch (error) { this.error = String(error).replace(/^Error: /, ""); }
    }
    this.splitData = this.data;
    return session;
  }

  // The request can advance without replacing this tab. A path that left
  // the diff can still exist in the new head, indexed lazily by its folder.
  reloadReview(session, cx) {
    this.reloadRevision = false;
    const missing = !this.reviewFile;
    if (this.error && !missing) return;
    this.full = true;
    this.error = null;
    this.data = { ...parsePatch(""), note: "Loading updated file…" };
    const request = this.resolving = {}, version = session.version;
    const current = () => !this.closed && this.resolving === request && reviewSession(this.doc.diff) === session &&
      session.version === version;
    cx.spawn(async cx => {
      await cx.sleep(0);
      if (!current()) return;
      if (missing) {
        try { await session.resolveFile?.(this.doc.file); }
        catch (error) {
          if (current()) { this.resolving = null; this.error = String(error?.message ?? error); cx.notify(); }
          return;
        }
        if (!current()) return;
        if (!session.fileAt?.(this.doc.file)) {
          this.resolving = null;
          this.error = "This file is no longer present in the updated review.";
          cx.notify();
          return;
        }
      }
      this.setFull(true, cx);
    });
  }

  showReview(data, cx) {
    if (this.data !== data) {
      this.editRow = null;
      this.data = data;
      this.reflow();
      if (this.width) this.step(0, cx);
      else this.reveal = true;
    }
    cx.notify();
  }

  setFull(full, cx) {
    if (this.closed || !this.message) return;
    const session = this.syncReview();
    if (session?.comparison && !session.files.length && !!full !== this.full) {
      if (full && !session.fileAt?.(this.doc.file)) return;
      this.full = !!full;
      this.syncReview();
    }
    if (this.reloadRevision && !this.reviewFile) return this.reloadReview(session, cx);
    if (this.resolving && !this.reviewFile) return;
    this.resolving = null;
    this.reloadRevision = false;
    this.full = !!full;
    if (!full || !session || this.error) return this.showReview(this.splitData, cx);
    if (this.fullData) return this.showReview(this.fullData, cx);
    this.showReview({ ...parsePatch(""), note: "Loading file…" }, cx);
    if (this.sourceRequest) return;
    const request = this.sourceRequest = {}, file = this.reviewFile;
    cx.spawn(async cx => {
      try {
        let source;
        try {
          source = await session.source?.(file);
          if (typeof source !== "string") throw new Error("Full file unavailable. Use Split.");
        } catch (error) {
          if (!(addedFile(file) || removedFile(file)) || !this.splitData.rows.length) throw error;
          source = null;
        }
        if (this.closed || this.syncReview() !== session || this.sourceRequest !== request) return;
        this.fullData = fullFile(this.splitData, file, source);
        if (this.full) this.showReview(this.fullData, cx);
      } catch (error) {
        if (!this.closed && this.syncReview() === session && this.sourceRequest === request && this.full)
          this.showReview({ ...parsePatch(""), note: String(error).replace(/^Error: /, "") }, cx);
      } finally {
        if (this.sourceRequest === request) this.sourceRequest = null;
        if (!this.closed) cx.notify();
      }
    });
  }

  anchor(item, side, cx) {
    const session = reviewSession(this.doc.diff);
    if (this.busy || this.error || !this.binding?.has(session) || session.comparison || session.advancing || session.version !== this.reviewVersion ||
        item[side] == null || this.data.rows[item.index] !== item.row) return;
    const target = reviewTarget(item.row, side, this.reviewFile);
    if (!target) return;
    if (this.target && this.message.value().trim()) {
      if (target.line !== this.target.line || target.side !== this.target.side)
        this.commentError = "Finish or discard the current comment before choosing another line.";
    } else {
      this.target = target;
      this.anchorBinding = this.binding;
      this.rejected = null;
      this.commentError = this.notice = null;
    }
    this.message.focus();
    cx.notify();
  }

  clearComment(cx) {
    if (this.busy) return;
    this.message.set_value("");
    this.message.blur();
    this.target = this.anchorBinding = this.commentError = this.rejected = null;
    this.handle.focus();
    cx.notify();
  }

  // Another tab can start or finish a review between rendering the button
  // and handling the click. Never reinterpret a queued comment as a post.
  checkBatch(batch, active) {
    const session = this.syncReview();
    if (!session) throw new Error(this.error || expired);
    if (session.comparison || session.advancing || session.batch !== batch || !!batch?.active !== active || batch?.sending)
      throw new Error("Review status changed. Check the review before trying again.");
    return session;
  }

  toggleReview(cx, batch, active) {
    if (this.closed || this.busy || (!active && this.target)) return;
    try {
      this.checkBatch(batch, active);
      if (active && this.message.value().trim())
        throw new Error("Add or discard your comment before finishing the review.");
      this.notice = null;
      if (active) batch.open();
      else batch.start();
    } catch (error) { this.notice = String(error).replace(/^Error: /, ""); }
    cx.notify();
  }

  sendComment(cx, action = "send", target = this.target, batch) {
    if (this.busy || !target || this.target !== target || this.closed) return;
    const body = this.message.value();
    if (action === "discuss" && this.rejected !== target) return;
    if (!body.trim()) return;
    this.busy = true;
    this.commentError = this.notice = this.rejected = null;
    cx.notify();
    cx.spawn(async cx => {
      try {
        if (this.closed) return;
        const session = this.checkBatch(batch, action === "add");
        if (this.error || this.anchorBinding !== this.binding)
          throw new Error(this.error || "This comment belongs to an earlier snapshot.");
        if (action === "send") await session.comment(body, target);
        else if (action === "discuss") await session.discussLine(body, target);
        else batch.add(body, target);
        if (this.closed) return;
        if (action === "send" || action === "discuss")
          this.notice = (action === "discuss" ? "Posted in discussion on " : "Comment sent on ") +
            revision(this.doc.diff) + " · " + (target.side === "LEFT" ? "old" : "new") + " line " + target.line;
        if (this.message.value() === body) {
          this.message.set_value("");
          this.message.blur();
          this.target = this.anchorBinding = null;
        }
      } catch (error) {
        // Some servers only allow an anchor inside their own diff. Never
        // retry a write or move it to the discussion without a separate click.
        if (action === "send" && (error?.status === 400 || error?.status === 422) &&
            this.anchorBinding === this.binding && reviewSession(this.doc.diff)?.discussLine)
          this.rejected = target;
        this.commentError = String(error).replace(/^Error: /, "");
      } finally {
        this.busy = false;
        if (!this.closed) cx.notify();
      }
    });
  }

  refresh(cx) {
    if (this.busy) return;
    if (this.doc.diff.kind === "review") { this.setFull(this.full, cx); return; }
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
    if (this.rows !== rows) {
      this.lastLine = this.message ? rows.reduce((n, r) => Math.max(n, r.left?.number ?? 0, r.right?.number ?? 0), 0) : rows.length;
    }
    this.gutter = Math.ceil(Math.max(3, String(this.lastLine).length) * size * 0.63 + 11);
    const columns = Math.max(4, Math.floor(((this.width ?? 900) / (this.full ? 1 : 2) - this.gutter - 39) / (size * 0.63)));
    const session = this.message && reviewSession(this.doc.diff);
    const comments = !session?.comparison && session?.comments?.forFile(this.doc.file);
    const commentColumns = Math.max(4, Math.floor(((this.width ?? 900) - 72) / (size * 0.64)));
    if (this.columns === columns && this.rows === rows && this.comments === comments &&
        (!comments || this.commentColumns === commentColumns)) return;
    this.comments = comments;
    this.commentColumns = commentColumns;
    const annotations = comments?.length ? inlineComments(comments, commentColumns, this.folded, session) : null;
    this.commentStops = annotations?.stops ?? [];
    this.columns = columns; this.rows = rows;
    Object.assign(this, wrapRows(rows, columns, annotations));
  }

  nextComment(cx) {
    if (this.closed || !this.syncReview()) return;
    this.reflow();
    if (!this.comments?.length) return;
    // Comments outside the hunks only have a row in the full file.
    if (!this.full && this.commentStops.length < this.comments.length) {
      const visible = new Set(this.commentStops.map(i => this.items[i].comment));
      this.pendingComment = this.comments.find(comment => !visible.has(comment));
      this.setFull(true, cx);
      return;
    }
    if (!this.commentStops.length) {
      this.notice = "No matching lines in this view. Open Review… to read the discussion.";
      cx.notify();
      return;
    }
    const index = this.commentStops.findIndex(i => this.items[i].comment === this.lastComment);
    const stop = this.commentStops[(index + 1) % this.commentStops.length];
    this.lastComment = this.items[stop].comment;
    this.scroll.scroll_to_item(stop, "center");
    cx.notify();
  }

  seek(line, cx) {
    this.pendingLine = line;
    if (this.width && this.data === this.fullData) this.step(0, cx);
    else this.reveal = true;
  }

  step(delta, cx) {
    const { changes } = this.data;
    this.editRow = null;
    if (!delta && this.pendingComment && this.data === this.fullData) {
      const stop = this.commentStops.find(i => this.items[i].comment === this.pendingComment);
      this.pendingComment = null;
      if (stop != null) {
        this.lastComment = this.items[stop].comment;
        this.scroll.scroll_to_item(stop, "center");
        cx.notify();
        return;
      }
    }
    if (!delta && this.pendingLine != null && this.data === this.fullData) {
      const index = this.data.rows.findIndex(row => row.right?.number === this.pendingLine + 1);
      this.pendingLine = null;
      if (index >= 0) {
        this.scroll.scroll_to_item(this.starts[index], "center");
        cx.notify();
        return;
      }
    }
    if (!changes.length) return;
    if (delta) this.confirm = null;
    this.selected = (this.selected + delta + changes.length) % changes.length;
    this.scroll.scroll_to_item(this.starts[changes[this.selected]], "center");
    cx.notify();
  }

  canEditReview(session) {
    return !!session?.branch && !session.comparison && !session.advancing && !!session.worktree && !!this.openFile && !!this.reviewFile &&
      !removedFile(this.reviewFile) && this.doc.file.toLowerCase() !== ".env";
  }

  editReview(session, index, cx) {
    if (this.closed || this.reviewVersion !== session.version || this.syncReview() !== session || !this.canEditReview(session)) return;
    const { rows } = this.data;
    // In File view the removed half comes first. Jump to the replacement
    // or its closest surviving neighbour, never to a deleted line number.
    let next = index, prev = index - 1;
    while (rows[next] && !rows[next].right && !rows[next].hunk) next++;
    while (rows[prev] && !rows[prev].right && !rows[prev].hunk) prev--;
    const line = rows[next]?.right ?? rows[prev]?.right;
    this.openFile(this.doc, cx, (line?.number ?? 1) - 1, line?.raw ?? line?.value);
  }

  apply(index, revert, cx) {
    if (this.busy || this.error || this.doc.diff.kind === "review" || this.readOnly?.()) return;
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

  close() {
    this.closed = true;
    this.request = null;
    this.sourceRequest = null;
    this.message?.release();
    this.scroll.release();
  }

  reviewButton(id, label, action, primary = false, disabled = false) {
    const t = theme();
    return div().id("diff-" + id).flex_none().rounded(5).px(9).py(4).cursor_pointer()
      .bg(primary ? t.solid : t.raised).text_color(primary ? t.solid_foreground : t.foreground)
      .when(disabled, el => el.opacity(0.5))
      .when(!disabled, el => el.hover(s => s.opacity(0.8)).on_click((_e, cx) => action(cx)))
      .child(label);
  }

  composer(t, batch) {
    const { target, message, busy } = this;
    const empty = !message.value().trim(), active = !!batch?.active;
    const disabled = !!busy || !!batch?.sending || empty || !!this.error || this.anchorBinding !== this.binding;
    const stacked = !!batch && (this.width ?? 900) < 500;
    const actions = h_flex().flex_none().items_center().justify_end().gap(6)
      .when(!!batch && !active, el => el.child(this.reviewButton("start-review", "Start review",
        cx => this.sendComment(cx, "start", target, batch), false, disabled)
        .tooltip("Keep this comment in a draft review until you submit it.")))
      .child(active ? this.reviewButton("add-review", "Add to review",
        cx => this.sendComment(cx, "add", target, batch), true, disabled)
        : this.reviewButton("send-comment", busy ? "Sending…" : "Send comment",
          cx => this.sendComment(cx, "send", target, batch), true, disabled));
    const label = (target.side === "LEFT" ? "Old" : "New") + " line " + target.line + " · " + target.path;
    return v_flex().flex_none().p(10).gap(6).border_t_1().border_color(t.border).bg(t.chrome)
      .child(h_flex().items_center().gap(6)
        .child(div().flex_1().min_w(0).truncate().text_color(t.accent).tooltip(label).child(label))
        .child(this.reviewButton("cancel-comment", empty ? "Cancel" : "Discard", cx => this.clearComment(cx), false, busy))
        .when(!stacked, el => el.child(actions)))
      .child(Textarea.new(message).w_full().px(9).py(7).rounded(6).border_1().border_color(t.input)
        .bg(t.background).text_color(t.foreground).text_size(13))
      .when(stacked, el => el.child(actions))
      .when(!!this.commentError, el => el.child(div().text_color(t.ansi1).child(this.commentError)))
      .when(!active && this.rejected === target && this.anchorBinding === this.binding, el => el.child(
        h_flex().items_center().gap(8)
          .child(div().flex_1().min_w(0).text_size(12).text_color(t.muted)
            .child("Post a general comment with the file, line and revision."))
          .child(this.reviewButton("discuss-line", "Post in discussion",
            cx => this.sendComment(cx, "discuss", target, batch), false, disabled))));
  }

  render(cx) {
    const t = theme(), font = settings(), { file, diff } = this.doc;
    const review = diff.kind === "review";
    const session = review ? this.syncReview() : null;
    if (session && this.reloadRevision) this.reloadReview(session, cx);
    const data = this.data;
    const comparison = session?.comparison;
    const canComment = !!session && !comparison;
    const batch = canComment && session.batch, reviewing = !!batch?.active, width = this.width ?? 900;
    const reviewAction = batch && (reviewing || !this.target) ? this.reviewButton(
      reviewing ? "finish-review" : "start-review", reviewing ? "Finish review (" + batch.items.length + ")" : "Start review",
      cx => this.toggleReview(cx, batch, reviewing), reviewing, !!this.busy || !!batch.sending || !!this.message.value().trim()
    ) : null;
    const pending = reviewing ? new Set() : null;
    if (pending) for (const { target } of batch.items)
      if (target?.path === file) pending.add(target.side + ":" + target.line);
    const full = review && this.full, deleted = full && this.reviewFile && removedFile(this.reviewFile);
    const canEdit = this.canEditReview(session);
    this.reflow();
    const height = Math.ceil(font.font_size * 1.62), colors = sourceColors(t.background);
    const count = data.changes.length, path = this.empty ? comparison.label : file.split("/").join("  ›  ");
    const staged = diff.kind === "staged";
    const editable = !this.error && !this.busy && (staged || diff.kind === "working") &&
      diff.entry.status === "M" && !diff.entry.submodule && count > 0;
    const cell = (item, side) => {
      const left = side === "left", line = item.row[side], changed = line && item.row.changed;
      const active = !!this.target && this.anchorBinding === this.binding &&
        this.target.side === (left ? "LEFT" : "RIGHT") && this.target.line === line?.number;
      const tint = left ? (font.dark ? "#f8514938" : "#ffebe9") : (font.dark ? "#93c93d38" : "#dafbe1");
      return h_flex().flex_1().min_w(0).h_full().overflow_hidden().items_center()
        .when(Boolean(changed), el => el.bg(tint)).when(!line, el => el.bg(t.chrome))
        .when(canComment && item[side] != null, el => el.cursor_pointer().hover(s => s.bg(t.hover)))
        .when(active, el => el.bg(t.selected))
        .child(div().w(this.gutter).pr(4).flex_none().text_right()
          .text_color(full && !item.row.outside ? t.accent : colors.gutter)
          .when(!!line && item.first && !!pending?.has((left ? "LEFT:" : "RIGHT:") + line.number), el =>
            el.bg(t.selected).border_l(3).border_color(t.accent).text_color(t.foreground))
          .child(line && item.first ? String(line.number) : ""))
        .child(div().w(15).flex_none().text_color(left ? t.ansi1 : t.ansi2)
          .child(changed && item.first ? (left ? "−" : "+") : ""))
        .child(h_flex().min_w(0).flex_1().overflow_hidden().whitespace_nowrap()
          .children(coloredLine(item, side, file, colors, data.rows)));
    };
    const rows = this.items;
    const fileSide = item => item.row.right ? "right" : "left";
    const row = item => {
      if (item.comment) return commentRow(item, height, t, width, colors);
      if (full) return h_flex().h(height).w_full().flex_none().child(cell(item, fileSide(item)));
      if (item.row.hunk) return div().h(height).w_full().px(9).bg(t.chrome).text_color(t.muted)
        .truncate().child("⋯   " + item.row.hunk);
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
    const left = comparison ? (comparison.kind === "commit" ? "Parent" : "Before") +
      " · " + (comparison.from?.slice(0, 8) || "Empty tree") : "Base · " + session?.base;
    const right = comparison ? (comparison.kind === "commit" ? "Commit" : "After") +
      " · " + comparison.to.slice(0, 8) : "Head · " + session?.head;
    return v_flex().id("split-diff").size_full().min_w(0).min_h(0).bg(t.background).overflow_hidden()
      .text_color(t.muted).text_size(12.5).track_focus(this.handle)
      .when(!review, el => el.on_mouse_down("left", () => this.handle.focus()))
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
        .when(!this.empty, el => el.child(image(projectIcon(file, font.dark)).size(16).flex_none()))
        .child(div().flex_1().min_w(0).truncate().tooltip(this.empty ? path : file).child(path))
        .child(div().flex_none().text_size(11.5).child(review ? revision(diff) : before + "  →  " + revision(diff)))
        .when(Boolean(count), el => el
          .child(div().text_color(t.ansi2).child("+" + data.plus))
          .child(div().text_color(t.ansi1).child("−" + data.minus))
          .child(div().pl(5).child((this.selected + 1) + " / " + count))
          .child(button("arrow-up", "Previous Change (Shift+F7)", cx => this.step(-1, cx)))
          .child(button("arrow-down", "Next Change (F7)", cx => this.step(1, cx))))
        .when(editable && !staged, el => el.child(button("discard", "Revert Selected Change…",
          cx => this.apply(this.selected, true, cx))))
        .when(!!session && !this.empty, el => el
          .child(this.reviewButton("file", "File", cx => this.setFull(true, cx), full))
          .child(this.reviewButton("split", "Split", cx => this.setFull(false, cx), !full)))
        .when(canEdit, el => el.child(this.reviewButton("edit", "Edit", cx =>
          this.editReview(session, this.editRow ?? data.changes[this.selected] ?? 0, cx))))
        .when(canComment, el => el.child(this.reviewButton("review", "Review…", cx => {
          try { if (this.syncReview() === session && !session.comparison) session.openReview(); }
          catch (error) { this.notice = String(error).replace(/^Error: /, ""); }
          cx.notify();
        }, false, !!this.busy)))
        .when(!review && !diff.commit && diff.entry.status !== "D" && !diff.entry.submodule, el =>
          el.child(button("go-to-file", "Open File", cx => {
            const line = data.rows[data.changes[this.selected]]?.right?.number ?? 1;
            this.openFile(this.doc, cx, line - 1);
          }))))
      .when(!!session, el => el.child(h_flex().h(28).flex_none().gap(10).px(10).items_center().bg(t.chrome)
        .tooltip(session.repo + " · " + session.title + "\n" + (comparison?.label ?? session.head + " → " + session.base))
        .when(!full, el =>
          el.child(div().min_w(0).flex_1().truncate().child(left)))
        .child(h_flex().min_w(0).flex_1().gap(8).items_center()
          .child(div().min_w(0).flex_1().truncate().child(deleted ? left : right))
          .when(!!comparison, el => el.child(div().flex_none().text_color(t.accent).child("Read only")))
          .when(canComment && !this.target && rows.length > 0 && !this.comments?.length && width > (batch ? 850 : 560), el =>
            el.child(div().flex_none().child(full && canEdit ? "Click to comment · Double-click to edit" :
              "Click a line to comment")))
          .when(!!this.comments?.length, el => el.child(h_flex().id("diff-comments").flex_none().gap(4)
            .items_center().px(5).py(3).rounded(4).cursor_pointer().text_color(t.accent).hover(s => s.bg(t.hover))
            .tooltip("Next published comment · Show File for comments outside the diff")
            .on_click((_, cx) => this.nextComment(cx))
            .child(svg("mods/files-code/comment.svg").size(14)).child(String(this.comments.length))))
          .when(!!reviewAction && width >= 500, el => el.child(reviewAction)))
        .when(!!reviewAction && width < 500, el => el.child(reviewAction))))
      .when(this.confirm != null || Boolean(this.notice), el => el.child(h_flex().h(32).flex_none().px(12).gap(10).items_center().bg(t.raised)
        .child(div().flex_1().truncate().text_color(t.foreground).child(this.notice || "Discard change " + (this.confirm + 1) + " on disk? This cannot be undone."))
        .when(this.confirm != null, e => e.child(div().id("revert-hunk").cursor_pointer().text_color(t.ansi1)
          .on_click((_e, cx) => this.apply(this.confirm, true, cx)).child("Discard")))
        .child(button("close", "Dismiss", cx => { this.confirm = this.notice = null; cx.notify(); }))))
      .child(this.error || !rows.length
        ? div().flex_1().p(20).child(this.error || (this.request ? "Loading comparison…" : data.note))
        : div().id("diff-body").flex_1().min_h(0).relative().text_color(colors.foreground).font_family(font.font_family)
          .text_size(font.font_size)
          // Virtual rows cannot own handlers. The list supplies the clicked
          // row, while the parent records which column received the press.
          .on_mouse_down("left", e => {
            const x = e.local_position.x - e.bounds.width / 2;
            this.inGutter = Math.abs(x) < 11 * (font.zoom || 1);
            if (review) {
              this.handle.focus();
              this.doubleClick = e.click_count === 2;
              this.side = this.inGutter ? null : x < 0 ? "left" : "right";
            }
          })
          .child(v_virtual_list("diff-lines", rows.length, height, i => String(i),
            range => rows.slice(range.start, range.end).map(row)).size_full().track_scroll(this.scroll)
            .on_item_click((key, cx) => {
              const item = rows[Number(key)];
              if (rows !== this.items || !item) return;
              if (item.media) {
                this.side = null;
                try {
                  if (this.syncReview() === session && !session.comparison) session.openComment(file, item.comment);
                } catch (error) { this.notice = String(error).replace(/^Error: /, ""); }
                cx.notify();
                return;
              }
              if (item.comment) {
                if (this.folded.has(item.comment)) this.folded.delete(item.comment);
                else this.folded.add(item.comment);
                this.rows = null;
                this.reflow();
                this.side = null;
                cx.notify();
                return;
              }
              if (item.row.hunk) return;
              if (full && canEdit) {
                this.editRow = item.index;
                if (this.doubleClick) {
                  if (this.target && !this.message.value()) this.clearComment(cx);
                  return this.editReview(session, item.index, cx);
                }
              }
              if (canComment && (full || this.side)) {
                this.anchor(item, full ? fileSide(item) : this.side, cx);
                this.side = null;
              }
              if (!item.row.changed) return;
              this.confirm = null;
              this.selected = item.row.change;
              if (editable && this.inGutter && item.first && item.row.start) this.apply(this.selected, false, cx);
              cx.notify();
            }))
          .child(Scrollbar.vertical("diff-lines").viewport_from_layout().absolute().inset_0()))
      .when(!comparison && !!this.target, el => el.child(this.composer(t, batch)));
  }
}
