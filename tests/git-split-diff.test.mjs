import test from "node:test";
import assert from "node:assert/strict";
import { events, functionsFrom } from "./mod-view.mjs";

const source = new URL("../packages/editor/mods/files-code/split-diff.js", import.meta.url);
const syntax = functionsFrom(new URL("syntax.js", source), {}, ["initialTokens", "fencedTokens", "sourceColors"]);
const background = "#17191c";
const file = "src/new.js", previousPath = "src/old.js";
const patch = "@@ -10,4 +20,3 @@ fn\n unchanged\n-before\n-also removed\n+after\n tail\n@@ -12340 +12500 @@\n-x\n+y\n";

// Exercise actual virtual rows and native callbacks, with no Herdr profile,
// repository or credentials. The virtual list receives a separate column hit.
function fixture({ entry = { filename: file, previous_filename: previousPath, patch }, read, full = false } = {}) {
  const { cx, settle } = events(), moves = [], posts = [], labels = [], marked = [], styled = new Map();
  cx.focus_handle = () => ({ focus() {} });
  const doc = { file, diff: { kind: "review", full, commit: "opaque", prefix: "MR", number: 12, entry: { path: file } } };
  const session = {
    id: "opaque", prefix: "MR", number: 12, repo: "org/app", base: "main", head: "feature",
    files: entry.status === "unchanged" ? [] : [entry],
    fileAt: path => entry.status === "unchanged" && path === file ? entry : undefined,
    source: read,
    comment: async (body, target) => posts.push([body, { ...target }]),
    openReview() { this.opened = true; },
  };
  const sessions = new Map([[session.id, session]]);
  const buttons = new Map();
  let hit, click, keyDown, pins = 0, git = 0, released = false;
  function element() {
    let id, pending, style;
    const el = new Proxy({
      id(value) { id = value; return el; },
      border_l(width) { pending = width === 3; return el; },
      text_color(color) { style = color; return el; },
      font_semibold() { style = "semibold"; return el; },
      italic() { style = "italic"; return el; },
      child(value) {
        if (typeof value === "string") {
          labels.push(value);
          if (style) styled.set(value, style);
          if (pending) marked.push(value);
        }
        return el;
      },
      when(cond, fn) { return cond ? fn(el) : el; },
      on_mouse_down(_, fn) { if (id === "diff-body") hit = fn; return el; },
      on_click(fn) { buttons.set(id, () => fn({}, cx)); return el; },
      on_key_down(fn) { keyDown = fn; return el; },
      on_item_click(fn) { click = fn; return el; },
    }, { get: (target, key) => target[key] ?? (() => el) });
    return el;
  }
  const { SplitDiff, revision } = functionsFrom(source, {
    [Symbol.for("herdr.git-reviews")]: sessions,
    div: element, h_flex: element, v_flex: element, svg: element, image: element, projectIcon() {},
    theme: () => ({ background }), settings: () => ({ font_size: 13 }), ...syntax,
    v_virtual_list: (id, count, height, key, render) => {
      assert.equal(render({ start: 0, end: count }).length, count);
      return element();
    },
    Scrollbar: { vertical: element },
    VirtualListScrollHandle: { new: () => ({ release() {}, scroll_to_item(i) { moves.push(i); } }) },
    Textarea: { new: element },
    TextareaState: { new: () => ({
      text: "", value() { return this.text; }, set_value(text) { this.text = text; this.change({}, cx); },
      on(key, fn) { this[key] = fn; }, focus() {}, blur() {}, set_auto_grow() {}, release() { released = true; },
    }) },
    patch() { git++; }, applyChange() { git++; }, run: assert.fail,
  }, ["SplitDiff", "revision"]);
  const diff = new SplitDiff(doc, assert.fail, cx, () => pins++);
  function render() {
    buttons.clear();
    styled.clear();
    labels.length = 0;
    marked.length = 0;
    diff.render(cx);
  }
  function select(index, x, clicks = 1) {
    render();
    hit({ local_position: { x }, bounds: { width: diff.width ?? 900 }, click_count: clicks }, cx);
    click(String(index), cx);
  }
  render();
  return { cx, settle, session, sessions, diff, posts, doc, revision, moves, labels, marked, styled, buttons, render, select,
    f7: shift => keyDown({ key: "f7", modifiers: { shift } }, { ...cx, stop_propagation() {} }),
    stats: () => ({ pins, git, released }) };
}

function enableReview(view) {
  const batch = view.session.batch = {
    active: false, sending: false, items: [], opens: 0,
    start() { this.active = true; },
    add(body, target) {
      this.active = true;
      this.items.push({ id: this.items.length + 1, body, target: { ...target } });
    },
    open() { this.opens++; },
  };
  view.render();
  return batch;
}

test("A pending search hit scrolls to the reviewed line even in a file without changes", async () => {
  const { diff, cx, settle, moves } = fixture({
    entry: { filename: file, status: "unchanged" }, full: true,
    read: async () => "first\nsecond\nthird\nfourth\n",
  });
  diff.width = 800;
  diff.seek(2, cx);
  await settle();
  assert.deepEqual(moves, [2]);
  diff.seek(0, cx);
  assert.deepEqual(moves, [2, 0]);
});

test("Edit jumps to the working file at the hunk without replacing the review snapshot", () => {
  const { session, doc, diff, render, buttons, cx, sessions } = fixture();
  const opened = [], before = structuredClone(doc);
  diff.openFile = (source, context, line) => opened.push([source, context, line]);
  assert.equal(buttons.has("diff-edit"), false);
  session.branch = "herdr/mr-12";
  session.worktree = "/local/review";
  render();
  const edit = buttons.get("diff-edit");
  edit();
  assert.deepEqual(opened, [[doc, cx, 20]]);
  assert.deepEqual(structuredClone(doc), before);
  sessions.delete(session.id);
  edit();
  assert.equal(opened.length, 1);
});

test("Split review uses only the snapshot, marks hunk gaps and keeps change navigation", async () => {
  const { diff, doc, cx, session, revision, moves, buttons, labels, select, stats, settle } = fixture();
  assert.equal(revision(doc.diff), "MR #12");
  assert.equal(revision({ kind: "history", commit: "a".repeat(40) }), "aaaaaaaa");
  assert.ok(labels.includes("Base · main") && labels.includes("Head · feature"));
  assert.equal(labels.filter(s => s.includes("@@")).length, 2);
  assert.deepEqual(Array.from(diff.data.changes), [2, 6]);
  buttons.get("diff-arrow-down")();
  buttons.get("diff-arrow-up")();
  assert.deepEqual(moves, [6, 2]);
  assert.equal(buttons.has("diff-go-to-file"), false);
  assert.equal(buttons.has("diff-discard"), false);
  buttons.get("diff-review")();
  assert.equal(session.opened, true);
  diff.apply(0, false, cx);
  diff.refresh(cx);
  await settle();
  select(0, 200); // hunk
  select(2, 450); // center gutter
  select(3, 700); // alignment padding
  assert.ok(!diff.target);
  assert.equal(stats().git, 0);
});

const renamed = { filename: file, previous_filename: previousPath, status: "renamed",
  patch: "@@ -2,4 +2,3 @@ fn\n \tstart\n-before\n-old\n+after\n tail\n@@ -7,0 +7,2 @@\n+one\n+two\n@@ -9 +9,0 @@\n-gone\n" };
const head = "prefix\r\n\tstart\r\nafter\r\ntail\r\nmid\r\nmid2\r\none\r\ntwo\r\nlast\r\nend\r\n";

test("Historical diffs label both revisions and reject old comment, review and worktree actions", async () => {
  const view = fixture({ entry: renamed, read: async () => head });
  const { diff, session, render, select, settle, labels, buttons, posts } = view;
  Object.assign(session, { worktree: "/pr", branch: "review" });
  const batch = enableReview(view);
  const start = buttons.get("diff-start-review"), edit = buttons.get("diff-edit");
  session.comparison = { kind: "commit", from: "a".repeat(40), to: "b".repeat(40), label: "Commit bbbbbbbb" };
  session.comments = { forFile: assert.fail };
  session.version = 1;
  start(); edit();
  select(2, 700);
  assert.ok(!diff.target && !batch.active);
  assert.ok(labels.includes("Parent · aaaaaaaa") && labels.includes("Commit · bbbbbbbb"));
  assert.ok(labels.includes("Read only") && !labels.includes("Click a line to comment"));
  for (const id of ["diff-edit", "diff-start-review", "diff-review", "diff-comments", "diff-send-comment"])
    assert.ok(!buttons.has(id), id);
  buttons.get("diff-file")();
  await settle();
  select(2, 200, 2);
  assert.ok(!diff.target && !buttons.has("diff-edit"));
  session.comparison = null;
  delete session.comments;
  session.version++;
  render();
  await settle();
  select(2, 200);
  assert.equal(diff.target.line, 3);
  assert.ok(buttons.has("diff-edit") && buttons.has("diff-start-review"));
  assert.deepEqual(posts, []);
});

test("A squash clears stale code, ignores pending source and only reopens a file on explicit selection", async () => {
  let finish;
  const { diff, session, labels, buttons, render, settle, cx, stats } = fixture({
    entry: renamed, full: true, read: () => new Promise(resolve => { finish = resolve; }),
  });
  session.comparison = { kind: "update", from: "a".repeat(40), to: "b".repeat(40), label: "aaaaaaaa → bbbbbbbb" };
  Object.assign(session, { files: [], version: 1, resolveFile: assert.fail, source: assert.fail });
  render();
  finish(head);
  await settle();
  const entry = { filename: file, status: "unchanged" };
  session.fileAt = () => entry;
  render();
  assert.ok(labels.includes("No changes") && labels.includes("Before · aaaaaaaa") && labels.includes("After · bbbbbbbb"));
  assert.ok(!labels.includes("src  ›  new.js"));
  assert.equal(diff.data.rows.length, 0);
  assert.equal(diff.error, null);
  assert.ok(!buttons.has("diff-edit") && !buttons.has("diff-file") && !buttons.has("diff-start-review"));
  session.source = async f => { assert.equal(f, entry); return "explicitly opened\n"; };
  diff.setFull(true, cx);
  await settle();
  render();
  assert.equal(diff.data.rows[0].right.value, "explicitly opened");
  buttons.get("diff-split")();
  render();
  assert.ok(labels.includes("No changes"));
  session.comparison = null;
  session.version++;
  session.files = [renamed];
  render();
  assert.ok(diff.data.rows.some(row => row.right?.value === "after"));
  assert.equal(stats().git, 0);
});

test("An in-place revision refresh replaces File source, keeps Split selected and ignores older reads", async () => {
  let finish;
  const { diff, doc, session, render, settle, buttons, stats } = fixture({
    entry: renamed, full: true, read: () => new Promise(resolve => { finish = resolve; }),
  });
  const next = { ...renamed, patch: renamed.patch.replace("+after", "+updated") };
  const reads = [];
  Object.assign(session, {
    version: 1, files: [next], source: async entry => {
      reads.push(entry);
      return head.replace("after", "updated").replace("prefix", "new prefix");
    },
  });
  render();
  render();
  finish(head);
  await settle();
  render();
  assert.equal(diff.full, true);
  assert.deepEqual(reads, [next]);
  assert.equal(diff.data.rows[0].right.value, "new prefix");
  assert.equal(diff.data.rows[4].right.value, "updated");
  // Even an identical patch can have different surrounding code.
  session.version++;
  session.source = async () => head.replace("after", "updated").replace("prefix", "second prefix");
  render();
  await settle();
  assert.equal(diff.data.rows[0].right.value, "second prefix");
  render();
  buttons.get("diff-split")();
  session.version++;
  session.files = [renamed];
  render();
  assert.equal(diff.full, false);
  assert.equal(diff.data.rows[2].right.value, "after");
  assert.equal(diff.doc, doc);
  assert.equal(doc.diff.commit, "opaque");
  assert.equal(stats().git, 0);
});

test("An open changed path can become unchanged or disappear in a later revision", async () => {
  const { diff, session, render, settle, select, stats } = fixture();
  let cached;
  const lookups = [];
  Object.assign(session, {
    version: 1, files: [], fileAt: path => path === file ? cached : undefined,
    async resolveFile(path) {
      lookups.push(path);
      if (this.version === 1) return cached = { filename: path, status: "unchanged" };
    },
    source: async entry => { assert.equal(entry, cached); return "still here\n"; },
  });
  render();
  await settle();
  render();
  assert.equal(diff.full, true);
  assert.equal(diff.error, null);
  assert.equal(diff.data.rows[0].right.value, "still here");
  assert.equal(diff.data.changes.length, 0);
  select(0, 700);
  assert.equal(diff.target.line, 1);
  cached = undefined;
  session.version++;
  render();
  await settle();
  render();
  assert.match(diff.error, /no longer present/);
  assert.equal(diff.data.rows.length, 0);
  assert.equal(diff.target, null);
  assert.deepEqual(lookups, [file, file]);
  assert.equal(stats().git, 0);
});

test("A draft started during refresh cannot be sent against different code under the same snapshot ID", async () => {
  const { diff, session, buttons, select, render, settle, posts } = fixture();
  select(2, 700);
  diff.message.set_value("Keep my note");
  render();
  const send = buttons.get("diff-send-comment");
  session.advancing = true;
  send();
  await settle();
  assert.deepEqual(posts, []);
  assert.equal(diff.message.value(), "Keep my note");
  session.version = 1;
  session.advancing = false;
  send();
  await settle();
  render();
  assert.deepEqual(posts, []);
  assert.equal(diff.message.value(), "Keep my note");
  assert.ok(!buttons.has("diff-send-comment"));
  buttons.get("diff-cancel-comment")();
  select(2, 700);
  diff.message.set_value("Check current version");
  render();
  buttons.get("diff-send-comment")();
  await settle();
  assert.equal(posts.length, 1);
});

test("A refresh places published comments below the exact old and new lines without changing F7 or code targets", async () => {
  const { diff, session, labels, render, select, f7, moves, posts, doc, buttons } = fixture();
  assert.ok(!buttons.has("diff-comments"));
  const comments = [
    { id: 5, side: "LEFT", line: 11, author: "Ana", body: "Old side" },
    { id: 6, side: "RIGHT", line: 21, author: "Ben", body: "New side\nAnother paragraph", createdAt: "2026-10-02T12:00:00Z" },
    { id: 7, side: "RIGHT", line: 21, author: "Cam", body: "Reply", replyTo: 6 },
  ];
  const data = diff.data;
  session.comments = { forFile: path => path === file ? comments : undefined };
  render();
  assert.equal(diff.data, data);
  assert.deepEqual(Array.from(diff.commentStops), [3, 5, 8]);
  for (const label of ["Ana", "Old 11", "Old side", "Ben", "New 21", "New side", "Another paragraph",
    "2026-10-02", "↳ Cam", "Reply"]) assert.ok(labels.includes(label), label);
  assert.equal(diff.items[2].row.right.number, 21);
  assert.equal(diff.items[diff.starts[3]].row.left.number, 12);
  buttons.get("diff-comments")();
  buttons.get("diff-comments")();
  f7(false);
  assert.deepEqual(moves, [3, 5, diff.starts[diff.data.changes[1]]]);
  select(diff.starts[3], 100);
  diff.message.set_value("Draft survives");
  const target = diff.target;
  select(3, 180);
  render();
  assert.equal(diff.items[3].collapsed, true);
  assert.equal(diff.commentStops[1], 4);
  assert.equal(diff.target, target);
  assert.equal(diff.target.line, 12);
  assert.equal(diff.message.value(), "Draft survives");
  assert.deepEqual(posts, []);
  assert.doesNotMatch(JSON.stringify(doc), /Old side|Ben|Reply/);
  session.comments = { forFile: () => undefined };
  render();
  assert.ok(!labels.includes("Ana"));
  assert.ok(!buttons.has("diff-comments"));
  assert.equal(diff.starts[3], 3);
});

test("Inline Markdown renders before wrapping and keeps code colors, reply stops and original comment text", () => {
  const { diff, session, render, select, styled, labels } = fixture();
  const body = ["## Проверка", "- **Важно** и *курсив* с `user_id`", "~~~python",
    "def run():", "    text = \"\"\"start", "continuation\"\"\"", "~~~", "After"].join("\r\n");
  const reply = "```js\nconst name = 'a_long_string_spanning_more_than_one_fragment';\n```";
  const comments = [
    { id: 1, side: "RIGHT", line: 21, author: "Ada", body },
    { id: 2, side: "RIGHT", line: 21, author: "Ben", body: reply, replyTo: 1 },
  ];
  session.comments = { forFile: () => comments };
  const colors = syntax.sourceColors(background);
  render();
  assert.equal(styled.get("Проверка"), colors.heading);
  assert.equal(styled.get("Важно"), "semibold");
  assert.equal(styled.get("курсив"), "italic");
  assert.equal(styled.get("user_id"), colors.code);
  assert.equal(styled.get("def"), colors.keyword);
  assert.equal(styled.get('continuation"""'), colors.string);
  assert.ok(labels.includes("After"));
  const [stop, replyStop] = diff.commentStops;
  assert.equal(diff.items[stop + 2].text, "• Важно и курсив с user_id");
  assert.equal(diff.items[replyStop + 1].text, reply.split("\n")[1]);
  diff.width = 240;
  render();
  const fragments = diff.items.filter(item => item.comment === comments[1] && item.content);
  assert.ok(fragments.length > 1);
  assert.equal(fragments.map(item => item.text).join(""), reply.split("\n")[1]);
  assert.equal(styled.get(fragments.at(-1).text.slice(0, -1)), colors.string);
  const narrowStop = diff.commentStops[0];
  select(narrowStop + 1, 25);
  render();
  assert.equal(diff.items[narrowStop].collapsed, true);
  assert.equal(diff.commentStops[1], narrowStop + 1);
  assert.equal(diff.items[narrowStop].preview, "Проверка");
  assert.equal(comments[0].body, body);
  assert.equal(comments[1].body, reply);
  assert.equal(diff.items[diff.starts[3]].row.left.number, 12);
});

test("Inline media has one compact action per attachment comment and opens the exact reply without folding or losing drafts", () => {
  const { diff, session, render, select, labels, posts } = fixture();
  const image = "![Diagram](data:image/png;base64," + "xyz".repeat(2000) + ")";
  const diagram = "See\n~~~mermaid\nflowchart LR\nA --> B\n~~~";
  const comments = [
    { id: 1, side: "RIGHT", line: 21, author: "Ada", body: image },
    { replyTo: 1, side: "RIGHT", line: 21, author: "Ben", body: diagram },
    { id: 2, side: "RIGHT", line: 21, author: "Eve", body: "Regular note" },
  ];
  session.comments = { forFile: () => comments };
  const md = new URL("../packages/gitverse/mods/gitverse/review-markdown.js", import.meta.url);
  Object.assign(session, functionsFrom(md, {}, ["mediaPreview"]));
  const opens = [];
  session.openComment = (path, comment) => opens.push({ path, comment });
  render();
  const [first, reply] = diff.commentStops;
  assert.equal(labels.filter(label => label === "View media ↗").length, 2);
  assert.equal(diff.items[first + 1].text, "[Diagram]");
  assert.equal(diff.items[reply + 1].text, "See");
  assert.equal(diff.items[reply + 2].text, "[Mermaid]");
  assert.doesNotMatch(labels.join(""), /base64|flowchart|xyz/);
  select(diff.starts[3], 100);
  diff.message.set_value("Draft");
  const target = diff.target;
  select(reply + 3, 30);
  assert.equal(opens.length, 1);
  assert.equal(opens[0].path, file);
  assert.equal(opens[0].comment, comments[1]);
  assert.equal(diff.target, target);
  assert.equal(diff.message.value(), "Draft");
  assert.deepEqual(posts, []);
  select(first, 30);
  render();
  assert.equal(diff.items[first].preview, "[Diagram]");
  assert.equal(labels.filter(label => label === "View media ↗").length, 1);
  session.openComment = () => { throw new Error("Comment changed"); };
  select(diff.commentStops[1] + 3, 30);
  assert.equal(diff.notice, "Comment changed");
});

test("Comment navigation opens full context outside a hunk and maps old unchanged line numbers after removals", async () => {
  const { diff, session, buttons, render, moves, settle, labels, select } = fixture({ entry: renamed, read: async () => head });
  diff.width = 420;
  const c = { id: 9, side: "LEFT", line: 7, author: "Review", body: "Check the unchanged line" };
  session.comments = { forFile: () => [c] };
  render();
  assert.equal(diff.commentStops.length, 0);
  buttons.get("diff-comments")();
  await settle();
  render();
  assert.equal(diff.full, true);
  const stop = diff.commentStops[0];
  assert.equal(diff.items[stop - 1].row.right.number, 6);
  assert.equal(diff.items[stop - 1].row.oldNumber, 7);
  assert.equal(moves.at(-1), stop);
  assert.ok(labels.includes("Check the unchanged line"));
  select(stop, 80, 2);
  assert.ok(!diff.target);
  select(diff.starts[8], 80);
  assert.equal(diff.target.line, 7);
  assert.equal(diff.target.side, "RIGHT");
});

test("Published comments in a wrapped unchanged file stay below the full line and clear with the review session", async () => {
  const { diff, session, sessions, render, labels, settle, buttons } = fixture({
    entry: { filename: file, status: "unchanged" }, full: true, read: async () => "wide ".repeat(40) + "\nnext\n",
  });
  await settle();
  diff.width = 270;
  const c = { side: "RIGHT", line: 1, author: "Rita", body: "Existing" };
  session.comments = { forFile: () => [c] };
  render();
  assert.ok(diff.commentStops[0] > 1);
  assert.equal(diff.items[diff.commentStops[0] - 1].row.right.number, 1);
  assert.ok(labels.includes("Rita"));
  const jump = buttons.get("diff-comments");
  sessions.clear();
  jump();
  render();
  assert.ok(!labels.includes("Rita"));
  assert.ok(!buttons.has("diff-comments"));
});

test("Edit and double-click jump to the head side while keeping the full diff and comment draft intact", async () => {
  const { diff, session, render, select, settle, buttons, posts } = fixture({
    full: true, entry: renamed, read: async () => head,
  });
  Object.assign(session, { worktree: "/pr", branch: "herdr/mr-12" });
  const opened = [];
  diff.openFile = (_, _cx, line, text) => opened.push([line, text]);
  await settle();
  render();
  buttons.get("diff-edit")();
  select(2, 200);
  diff.message.set_value("Keep this comment");
  const target = diff.target;
  select(11, 200, 2);
  select(1, 200, 2);
  assert.deepEqual(opened, [[2, "after"], [9, "end"], [1, "\tstart"]]);
  assert.equal(diff.full, true);
  assert.equal(diff.target, target);
  assert.equal(diff.message.value(), "Keep this comment");
  assert.deepEqual(posts, []);
});

test("File review anchors unchanged lines before, between and after hunks while F7 still steps through edits", async () => {
  const reads = [];
  const { diff, render, select, settle, buttons, labels, posts, moves, f7, stats } = fixture({
    full: true, entry: renamed, read: async entry => { reads.push(entry); return head; },
  });
  assert.equal(diff.full, true);
  assert.match(diff.data.note, /Loading/);
  await settle();
  render();
  assert.equal(reads[0], renamed);
  assert.deepEqual(Array.from(diff.data.rows, row => (row.changed ? row.left ? "-" : "+" : "") +
    (row.right ?? row.left).value), ["prefix", "    start", "-before", "-old", "+after", "tail",
    "mid", "mid2", "+one", "+two", "last", "-gone", "end"]);
  assert.ok(labels.includes("Head · feature") && !labels.includes("Base · main"));
  assert.ok(!labels.some(label => label.includes("@@")));
  assert.deepEqual(Array.from(diff.data.changes), [2, 8, 11]);
  f7(false);
  f7(true);
  f7(true);
  assert.deepEqual(moves, [8, 2, 11]);
  select(0, 100);
  assert.deepEqual({ ...diff.target }, { path: file, previousPath, side: "RIGHT", line: 1, old: 1, next: 1 });
  select(7, 600);
  assert.deepEqual({ ...diff.target }, { path: file, previousPath, side: "RIGHT", line: 6, old: 7, next: 6 });
  select(10, 100);
  assert.deepEqual({ ...diff.target }, { path: file, previousPath, side: "RIGHT", line: 9, old: 8, next: 9 });
  select(12, 450);
  assert.deepEqual({ ...diff.target }, { path: file, previousPath, side: "RIGHT", line: 10, old: 10, next: 10 });
  select(4, 100);
  assert.deepEqual({ ...diff.target }, { path: file, previousPath, side: "RIGHT", line: 3, old: null, next: 3 });
  select(5, 450);
  assert.deepEqual({ ...diff.target }, { path: file, previousPath, side: "RIGHT", line: 4, old: 5, next: 4 });
  select(11, 800);
  assert.deepEqual({ ...diff.target }, { path: file, previousPath, side: "LEFT", line: 9, old: 9, next: null });
  diff.message.set_value("Keep this");
  buttons.get("diff-split")();
  render();
  assert.equal(diff.full, false);
  assert.equal(diff.message.value(), "Keep this");
  assert.ok(labels.some(label => label.includes("@@")));
  buttons.get("diff-file")();
  render();
  assert.equal(reads.length, 1);
  buttons.get("diff-send-comment")();
  await settle();
  assert.deepEqual(posts, [["Keep this", { path: file, previousPath, side: "LEFT", line: 9, old: 9, next: null }]]);
  assert.equal(stats().git, 0);
});

test("File review allows comments on blank lines and complete files, even with no patch", async () => {
  for (const status of ["unchanged", "renamed", "added", "removed"]) {
    const entry = { filename: file, status };
    const { settle, select, render, buttons, diff, cx, labels, stats, posts } = fixture({ entry, read: async f => {
      assert.equal(f, entry);
      return "\ntext";
    } });
    diff.setFull(true, cx);
    await settle();
    assert.equal(diff.data.rows.length, 2);
    select(0, 600);
    assert.equal(diff.target.line, 1);
    select(1, 100);
    const old = status === "removed" || status === "unchanged" ? 2 : null;
    const next = status === "removed" ? null : 2;
    const target = { path: file, previousPath: undefined, old, next, line: 2, side: next ? "RIGHT" : "LEFT" };
    assert.deepEqual({ ...diff.target }, target);
    diff.message.set_value("Check the surrounding code");
    render();
    buttons.get("diff-send-comment")();
    await settle();
    assert.deepEqual(posts, [["Check the surrounding code", target]]);
    assert.ok(labels.includes(status === "removed" ? "Base · main" : "Head · feature"));
    assert.equal(stats().git, 0);
  }
});

test("Posting an expanded line preserves both coordinates and its draft across File and Split", async () => {
  const { diff, select, buttons, settle, render, posts } = fixture({ entry: renamed, full: true, read: async () => head });
  await settle();
  select(7, 300);
  diff.message.set_value("Context before addition");
  render();
  buttons.get("diff-split")();
  render();
  assert.equal(diff.message.value(), "Context before addition");
  buttons.get("diff-send-comment")();
  await settle();
  assert.deepEqual(posts, [["Context before addition", { path: file, previousPath, side: "RIGHT", line: 6, old: 7, next: 6 }]]);
});

test("A rejected anchor can be posted to the discussion only by a separate click on that draft", async () => {
  const { diff, session, select, render, buttons, settle, posts } = fixture({ entry: renamed, full: true, read: async () => head });
  await settle();
  let attempts = 0;
  session.comment = async () => { attempts++; throw Object.assign(new Error("Outside the diff"), { status: 422 }); };
  session.discussLine = async (text, target) => posts.push([text, { ...target }]);
  select(7, 300);
  diff.message.set_value("Consider this too");
  render();
  assert.ok(!buttons.has("diff-discuss-line"));
  buttons.get("diff-send-comment")();
  await settle();
  render();
  assert.equal(diff.message.value(), "Consider this too");
  assert.equal(attempts, 1);
  assert.deepEqual(posts, []);
  const discuss = buttons.get("diff-discuss-line");
  discuss();
  discuss();
  await settle();
  assert.deepEqual(posts, [["Consider this too", { path: file, previousPath, side: "RIGHT", line: 6, next: 6, old: 7 }]]);
  assert.match(diff.notice, /discussion/);
  select(0, 100);
  diff.message.set_value("Other draft");
  discuss();
  await settle();
  assert.equal(posts.length, 1);
  assert.equal(diff.message.value(), "Other draft");
});

test("Ambiguous failures and permission errors never offer another way to publish", async () => {
  const { diff, session, select, render, buttons, settle } = fixture({ entry: renamed, full: true, read: async () => head });
  await settle();
  session.discussLine = assert.fail;
  select(0, 300);
  diff.message.set_value("Comment");
  for (const status of [undefined, 401, 403, 409, 500]) {
    session.comment = async () => { throw Object.assign(new Error("Check the request"), { status }); };
    render();
    buttons.get("diff-send-comment")();
    await settle();
    render();
    assert.ok(!buttons.has("diff-discuss-line"));
    assert.equal(diff.message.value(), "Comment");
  }
});

test("File review reconstructs complete creation and deletion patches if the object is missing", async () => {
  for (const [status, patch, side] of [["added", "@@ -0,0 +1,2 @@\n+a\n+b", "RIGHT"],
    ["D", "@@ -1,2 +0,0 @@\n-a\n-b", "LEFT"]]) {
    const entry = { filename: file, status, patch };
    const { diff, settle, select, stats } = fixture({ entry, full: true, read: async () => { throw new Error("Missing"); } });
    await settle();
    assert.equal(diff.data.rows.length, 2);
    select(1, 700);
    assert.equal(diff.target.side, side);
    assert.equal(diff.target.line, 2);
    assert.equal(stats().git, 0);
  }
});

test("File review rejects stale or truncated source and incomplete patches but keeps Split usable", async () => {
  for (const [entry, text] of [
    [renamed, head.replace("\t", "    ")],
    [renamed, head.replace("after", "different")],
    [renamed, "prefix"],
    [{ ...renamed, patch: renamed.patch.replace("-2,4", "-2,3") }, head],
    [{ ...renamed, patch: renamed.patch.replace("-7,0", "-6,0") }, head],
    [{ filename: file, status: "added", patch: "@@ -0,0 +1,2 @@\n+first" }, null],
    [{ filename: file, status: "deleted", patch: "@@ -1 +0,0 @@\n-only", deletions: 2 }, null],
  ]) {
    const { diff, settle, buttons, render } = fixture({ entry, full: true, read: async () => text });
    await settle();
    render();
    assert.match(diff.data.note, /does not match/);
    assert.equal(diff.data.rows.length, 0);
    buttons.get("diff-split")();
    render();
    assert.ok(diff.data.rows.length && !diff.error);
  }
});

test("Switching views during source loading retains the draft and ignores stale completions", async () => {
  let finish, attempts = 0;
  const { diff, settle, buttons, render, select, sessions, session } = fixture({ entry: renamed, read: async () => {
    if (++attempts === 1) throw new Error("Commit unavailable");
    return new Promise(resolve => { finish = resolve; });
  } });
  select(2, 100);
  diff.message.set_value("Test");
  buttons.get("diff-file")();
  await settle();
  assert.equal(diff.data.note, "Commit unavailable");
  render();
  buttons.get("diff-file")();
  buttons.get("diff-file")();
  render();
  buttons.get("diff-split")();
  assert.equal(attempts, 2);
  finish(head);
  await settle();
  render();
  assert.ok(diff.data.rows[0].hunk);
  assert.equal(diff.message.value(), "Test");
  buttons.get("diff-file")();
  assert.equal(diff.data.rows.length, 13);
  sessions.delete(session.id);
  render();
  assert.match(diff.error, /expired/);
  assert.equal(diff.fullData, null);
  assert.equal(diff.data.rows.length, 0);
  assert.ok(!buttons.has("diff-send-comment"));

  const stale = fixture({ entry: renamed, full: true, read: () => new Promise(resolve => { finish = resolve; }) });
  stale.sessions.clear();
  finish(head);
  await stale.settle();
  stale.render();
  assert.match(stale.diff.error, /expired/);
  assert.ok(!stale.diff.fullData && !stale.diff.data.rows.length);
});

test("Split review sends exactly one comment at the clicked side of a replacement", async () => {
  const { diff, buttons, render, select, posts, settle, stats, doc } = fixture();
  select(2, 200);
  render();
  assert.ok(!buttons.has("diff-send-comment"));
  diff.message.set_value("Restore the original");
  assert.equal(stats().pins, 1);
  assert.ok(!JSON.stringify(doc).includes("Restore"));
  render();
  const send = buttons.get("diff-send-comment");
  send();
  send();
  await settle();
  assert.deepEqual(posts, [["Restore the original", { path: file, previousPath, side: "LEFT", line: 11, old: 11, next: null }]]);
  assert.equal(diff.message.value(), "");
  assert.equal(diff.target, null);
  assert.match(diff.notice, /MR #12.*old line 11/);
  select(2, 700);
  assert.deepEqual({ ...diff.target }, { path: file, previousPath, side: "RIGHT", line: 21, old: null, next: 21 });
  select(4, 200);
  assert.deepEqual({ ...diff.target }, { path: file, previousPath, side: "RIGHT", line: 22, old: 13, next: 22 });
  diff.close();
  assert.ok(stats().released);
});

test("Start review on a narrow diff queues the first comment and marks only pending file and side matches", async () => {
  const view = fixture();
  const { diff, buttons, select, render, settle, labels, marked, posts, doc } = view;
  diff.width = 320;
  const batch = enableReview(view);
  const { columns, gutter } = diff;
  select(diff.starts[2], 100);
  render();
  assert.ok(!buttons.has("diff-start-review") && !buttons.has("diff-send-comment"));
  diff.message.set_value("Old code");
  render();
  assert.ok(buttons.has("diff-send-comment"));
  const start = buttons.get("diff-start-review");
  start();
  start();
  await settle();
  assert.equal(diff.target, null);
  assert.equal(diff.message.value(), "");
  assert.equal(batch.active, true);
  assert.deepEqual(batch.items, [{ id: 1, body: "Old code",
    target: { path: file, previousPath, side: "LEFT", line: 11, old: 11, next: null } }]);
  batch.add("Another file", { path: "other.js", side: "RIGHT", line: 21 });
  render();
  assert.deepEqual(marked, ["11"]);
  assert.ok(labels.includes("−") && labels.includes("+"));
  assert.equal(diff.columns, columns);
  assert.equal(diff.gutter, gutter);
  assert.ok(labels.includes("Finish review (2)"));
  select(diff.starts[2], 230);
  diff.message.set_value("New code");
  render();
  assert.ok(!buttons.has("diff-send-comment") && !buttons.has("diff-start-review"));
  const add = buttons.get("diff-add-review");
  add();
  add();
  await settle();
  render();
  assert.deepEqual(marked, ["11", "21"]);
  assert.equal(batch.items.length, 3);
  assert.equal(batch.items[2].target.side, "RIGHT");
  assert.deepEqual(posts, []);
  assert.ok(!JSON.stringify(doc).includes("Old code"));
  batch.items.splice(0, 1);
  render();
  assert.deepEqual(marked, ["21"]);
  buttons.get("diff-finish-review")();
  assert.equal(batch.opens, 1);
});

test("Header review starts without a comment and blocks Finish for unsaved drafts and submission", async () => {
  const view = fixture({ entry: renamed, full: true, read: async () => head });
  const { diff, select, buttons, render, settle, labels, marked, posts } = view;
  await settle();
  const batch = enableReview(view);
  buttons.get("diff-start-review")();
  render();
  assert.equal(batch.active, true);
  assert.ok(labels.includes("Finish review (0)"));
  const finish = buttons.get("diff-finish-review");
  select(7, 200);
  diff.message.set_value("Surrounding context");
  render();
  assert.ok(!buttons.has("diff-finish-review"));
  finish();
  assert.equal(batch.opens, 0);
  const add = buttons.get("diff-add-review");
  batch.sending = true;
  render();
  assert.ok(!buttons.has("diff-add-review") && !buttons.has("diff-finish-review"));
  add();
  await settle();
  assert.equal(batch.items.length, 0);
  assert.equal(diff.message.value(), "Surrounding context");
  batch.sending = false;
  render();
  buttons.get("diff-add-review")();
  await settle();
  render();
  assert.deepEqual(batch.items[0].target, { path: file, previousPath, side: "RIGHT", line: 6, old: 7, next: 6 });
  assert.deepEqual(marked, ["6"]);
  buttons.get("diff-split")();
  render();
  assert.deepEqual(marked, []);
  assert.ok(labels.includes("Finish review (1)"));
  buttons.get("diff-finish-review")();
  assert.equal(batch.opens, 1);
  assert.deepEqual(posts, []);
});

test("Stale review controls never switch between immediate posting and queueing", async () => {
  const view = fixture();
  const { diff, buttons, session, select, render, settle, posts } = view;
  const batch = enableReview(view);
  select(2, 700);
  diff.message.set_value("Keep my draft");
  render();
  const send = buttons.get("diff-send-comment"), start = buttons.get("diff-start-review");
  batch.start();
  send();
  start();
  await settle();
  render();
  assert.match(diff.commentError, /status changed/);
  assert.deepEqual(batch.items, []);
  const add = buttons.get("diff-add-review");
  batch.active = false;
  add();
  await settle();
  const replacement = enableReview(view);
  replacement.start();
  batch.active = true;
  add();
  await settle();
  assert.deepEqual(batch.items, []);
  assert.deepEqual(replacement.items, []);
  assert.equal(diff.message.value(), "Keep my draft");
  assert.deepEqual(posts, []);
  session.batch = batch;
  batch.active = false;
  render();
  buttons.get("diff-send-comment")();
  await settle();
  assert.equal(posts.length, 1);
  assert.equal(posts[0][0], "Keep my draft");
  assert.equal(batch.active, false);
  assert.equal(diff.target, null);
  select(3, 100);
  diff.message.set_value("Later draft");
  send();
  start();
  await settle();
  assert.equal(diff.message.value(), "Later draft");
  assert.equal(posts.length, 1);
  assert.equal(batch.items.length, 0);
});

test("Starting a review elsewhere blocks a stale immediate discussion fallback", async () => {
  const view = fixture();
  const { diff, session, buttons, render, select, settle, posts } = view;
  const batch = enableReview(view);
  session.comment = async () => { throw Object.assign(new Error("Outside the diff"), { status: 422 }); };
  session.discussLine = async body => posts.push(body);
  select(2, 700);
  diff.message.set_value("Check this");
  render();
  buttons.get("diff-send-comment")();
  await settle();
  render();
  const post = buttons.get("diff-discuss-line");
  batch.start();
  render();
  assert.ok(!buttons.has("diff-discuss-line"));
  post();
  await settle();
  assert.deepEqual(posts, []);
  assert.equal(diff.message.value(), "Check this");
  render();
  buttons.get("diff-add-review")();
  await settle();
  assert.equal(batch.items.length, 1);
  assert.equal(batch.items[0].target.line, 21);
});

test("Review errors keep the selected line and draft, and stale header actions fail closed", async () => {
  const view = fixture();
  const { diff, buttons, session, sessions, select, render, settle, posts } = view;
  const batch = enableReview(view);
  batch.start = () => { throw new Error("Cannot start here"); };
  buttons.get("diff-start-review")();
  assert.match(diff.notice, /Cannot start/);
  select(2, 100);
  diff.message.set_value("Fix this");
  const target = diff.target;
  batch.add = () => { throw new Error("Refresh this review"); };
  render();
  buttons.get("diff-start-review")();
  await settle();
  assert.match(diff.commentError, /Refresh this review/);
  assert.equal(diff.target, target);
  assert.equal(diff.message.value(), "Fix this");
  assert.deepEqual(posts, []);
  buttons.get("diff-cancel-comment")();
  batch.active = true;
  render();
  const finish = buttons.get("diff-finish-review");
  session.batch = null;
  finish();
  assert.equal(batch.opens, 0);
  assert.match(diff.notice, /status changed/);
  session.batch = batch;
  sessions.clear();
  finish();
  assert.equal(batch.opens, 0);
  assert.match(diff.notice, /expired/);
});

test("Split review retains rejected drafts and will not silently move them to another line", async () => {
  const { diff, session, select, render, buttons, settle } = fixture();
  session.comment = async () => { throw new Error("The request changed"); };
  select(6, 700);
  diff.message.set_value("Please check");
  render();
  buttons.get("diff-send-comment")();
  await settle();
  assert.match(diff.commentError, /request changed/);
  assert.equal(diff.message.value(), "Please check");
  select(2, 700);
  assert.equal(diff.target.line, 12500);
  render();
  buttons.get("diff-cancel-comment")();
  assert.equal(diff.message.value(), "");
  assert.equal(diff.target, null);
});

test("Split review fails closed on expired or replaced sessions and handles missing or binary patches", async () => {
  const { diff, session, sessions, select, render, posts, buttons, settle, stats, cx } = fixture();
  select(2, 700);
  diff.message.set_value("Draft");
  render();
  const oldHandler = buttons.get("diff-send-comment");
  sessions.delete(session.id);
  oldHandler();
  await settle();
  render();
  assert.match(diff.error, /expired/);
  assert.equal(diff.message.value(), "Draft");
  assert.equal(diff.data.rows.length, 0);
  assert.ok(!buttons.has("diff-review"));
  sessions.set(session.id, { ...session });
  render();
  assert.ok(!buttons.has("diff-send-comment"));
  diff.sendComment(cx);
  await settle();
  assert.deepEqual(posts, []);
  sessions.set(session.id, { ...session, files: [] });
  render();
  assert.match(diff.error, /missing/);
  sessions.set(session.id, { ...session, files: [{ filename: file, patch: null }] });
  render();
  assert.match(diff.data.note, /binary/);
  assert.equal(stats().git, 0);
});
