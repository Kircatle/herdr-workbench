import { div, image, svg } from "gpui-kit";
import { h_flex, v_flex, InputState, Input } from "gpui-base";
import { layout, run, settings, theme, window, watchFolder } from "herdr";
import { projectIcon } from "./project-icons.js";
import { repositories, status, history, commitFiles, patch, changeIndex, discard, commitChanges } from "./source-git.js";

const name = path => path.split(/[\\/]/).pop();
const icon = (key, size = 14) => svg("mods/" + (key.includes("/") ? key : "workspace-chrome/" + key) + ".svg").size(size).flex_none();
const action = (id, glyph, tip, t, fn) => h_flex().id("sc-" + id).size(21).flex_none().rounded(4)
  .items_center().justify_center().cursor_pointer().tooltip(tip).accessibility_label(tip)
  .text_color(t.muted).hover(s => s.bg(t.raised).text_color(t.foreground))
  .on_click((_e, cx) => { cx.stop_propagation(); fn(cx); }).child(icon(glyph));
const chevron = folded => icon(folded ? "chevron-right" : "chevron-down", 13);
const titles = { working: "Changes", staged: "Staged Changes", conflicts: "Merge Changes" };
const labels = { M: "Modified", A: "Added", D: "Deleted", U: "Untracked", "!": "Conflict", R: "Renamed", C: "Copied", T: "Type changed" };
const reviews = () => globalThis[Symbol.for("herdr.git-reviews")];
const reviewStatus = new Map([
  ["unchanged", ""],
  ["added", "A"], ["removed", "D"], ["deleted", "D"], ["renamed", "R"], ["copied", "C"], ["typechanged", "T"],
]);
export function reviewFile(file) {
  const code = String(file.status);
  const status = /^[ADRCT]$/.test(code) ? code : reviewStatus.get(code.toLowerCase()) ?? "M";
  return { path: file.filename, original: file.previous_filename, status, add: file.additions, del: file.deletions };
}

export function reviewCount(count, t) {
  const label = count + (count === 1 ? " published comment" : " published comments");
  return h_flex().flex_none().items_center().gap(3).text_size(11.5).text_color(t.accent)
    .tooltip(label).accessibility_label(label).child(icon("files-code/comment", 12)).child(String(count));
}

// These props can outlive the in-memory snapshot. Keep patch content out of them.
export function reviewDocument(session, file, full = false) {
  const { context: { cwd, on }, id, prefix, number } = session;
  const { path, status } = reviewFile(file);
  const diff = { kind: "review", commit: id, number, prefix, entry: { path, status }, cwd };
  if (full) diff.full = true;
  return { root: cwd, on, file: path, diff };
}

const worktrees = new WeakSet(), lastDocument = new WeakMap();
const prepared = session => Boolean(session?.worktree && session.branch);
const inWorktree = session => prepared(session) && worktrees.has(session);

// The editor opens an immutable PR comparison explicitly, even when the
// last visit to Changes was on the editable branch of the same review.
export function selectReviewChanges(session) {
  worktrees.delete(session);
  lastDocument.set(session, null);
}

function followDocument(session, doc) {
  if (!prepared(session) || !doc || (session.context.on ?? null) !== (doc.on ?? null)) return;
  const key = JSON.stringify([doc.root, doc.file, doc.diff?.kind, doc.diff?.commit]);
  const previous = lastDocument.get(session);
  if (previous === key) return;
  lastDocument.set(session, key);
  // Focus moves after the editor asks to open a PR. Ignore the outgoing
  // document, and keep a manual tab choice while the same file is focused.
  if (previous === null) return;
  if (doc.diff?.kind === "review" && doc.diff.commit === session.id) worktrees.delete(session);
  else if (doc.root === session.worktree) worktrees.add(session);
}

function tabs(session, active, t, other, select) {
  const tab = (label, review) => h_flex().id(review ? "sc-review" : other === "Local" ? "sc-local" : "sc-worktree").flex_1().min_w(0).h(24)
    .items_center().justify_center().rounded(5).text_size(12)
    .when(active === review, el => el.bg(t.selected).font_semibold())
    .when(active !== review, el => el.text_color(t.muted).cursor_pointer().hover(s => s.bg(t.hover))
      .on_click((_e, cx) => select(review, cx)))
    .child(div().truncate().child(label));
  const pr = tab(session.prefix + " #" + session.number, true), local = tab(other, false);
  return h_flex().flex_none().px(9).py(6).gap(4).children(other === "Local" ? [local, pr] : [pr, local]);
}

export function reviewModes(session, active, t, location, full = false) {
  return tabs(session, active, t, "Local", (review, cx) => {
    const api = reviews();
    if (!api || api.latest(location()) !== session) return;
    if (review) api.activate(session.id, true, full);
    else api.leave(session.id);
    cx.notify();
  });
}

export function worktreeModes(session, review, t, location, select) {
  return tabs(session, review, t, "Worktree", (showReview, cx) => {
    if (!prepared(session) || reviews()?.current(location()) !== session) return;
    select(showReview, cx);
    cx.notify();
  });
}

const PAGE = 80;
function reviewTime(value) {
  const stamp = new Date(value);
  if (!value || !Number.isFinite(stamp.getTime())) return "";
  const pad = n => String(n).padStart(2, "0");
  return pad(stamp.getDate()) + "." + pad(stamp.getMonth() + 1) + " " + pad(stamp.getHours()) + ":" + pad(stamp.getMinutes());
}

function lineStats({ add, del, binary }, t) {
  if (add == null) return div().flex_none().text_size(11).text_color(t.muted)
    .tooltip(binary ? "Binary file" : "Line counts unavailable").child(binary ? "Bin" : "—");
  if (!add && !del) return null;
  const lines = n => n === 1 ? "1 line" : n + " lines";
  return h_flex().flex_none().items_center().gap(5).text_size(11.5).font_medium()
    .tooltip([add && lines(add) + " added", del && lines(del) + " deleted"].filter(Boolean).join(", "))
    .when(add > 0, el => el.child(div().text_color(t.ansi2).child("+" + add)))
    .when(del > 0, el => el.child(div().text_color(t.ansi1).child("−" + del)));
}
const note = (message, tone) => div().px(10).py(5).flex_none().text_color(tone).text_size(12).child(message);
const find = (node, id) => node?.id === id ? node : node?.children?.map(n => find(n, id)).find(Boolean);
const visible = () => {
  const root = layout();
  return !find(root, "panel")?.hidden && find(root, "panel-body")?.active === "changes";
};

export class SourceControl {
  constructor(location, openDiff, openFile, cx) {
    this.location = location;
    this.openDiff = openDiff;
    this.openFile = openFile;
    this.handle = cx.focus_handle();
    this.repos = [];
    this.drafts = new Map();
    this.reviewViews = new WeakMap();
    this.refresh(cx);
    cx.timer.every(500, cx => {
      if (window()?.active === false || !visible()) return;
      if (!this.sameTarget() || Date.now() >= this.context?.due) this.refresh(cx);
    });
  }

  key({ cwd, on, space, reviewBranch, reviewVersion, blocked }) {
    return JSON.stringify([cwd, on, space, reviewBranch, reviewVersion, blocked]);
  }

  target() {
    const here = this.location(this.context), api = reviews(), session = api?.current(here);
    if (!session && api?.isReviewFolder?.(here.cwd, here.on)) return { ...here, blocked: true };
    if (!session) return here;
    if (!inWorktree(session)) return null;
    return { space: here.space, cwd: session.worktree, on: session.context.on ?? null,
      session, reviewBranch: session.branch, reviewVersion: session.headSha ?? session.version };
  }

  sameTarget(next = this.target()) {
    return next ? this.context?.key === this.key(next) && this.context.session === next.session : !this.context;
  }

  current(repo) {
    return this.repos.includes(repo) && !repo.error && !this.error && !this.context?.session?.advancing && this.sameTarget();
  }

  release(repo) {
    this.drafts.set(repo.key, repo.input.value());
    repo.input.release();
  }

  close() {
    this.context?.pending?.cancel();
    this.context = null;
    for (const repo of this.repos) this.release(repo);
    this.repos = [];
    this.active = this.typing = this.error = this.hover = null;
  }

  watch(context, root, cx) {
    if (context.on || context.watching === root) return;
    context.pending?.cancel();
    context.watching = root;
    cx.spawn(async cx => {
      try {
        while (this.context === context && context.watching === root) {
          const paths = await (context.pending = watchFolder(root));
          if (paths.length) context.due = Math.min(context.due, Date.now() + 250);
        }
      } catch { context.watching = null; }
    });
  }

  create(root, on) {
    const { session, reviewBranch } = this.context;
    const key = JSON.stringify([on, root, session?.id, reviewBranch]);
    const submit = window()?.platform === "macos" ? "⌘Enter" : "Ctrl+Enter";
    const input = InputState.new({ placeholder: "Message (" + submit + " to commit)", value: this.drafts.get(key) || "" });
    const repo = { root, on, key, input, reviewBranch, folded: {}, limits: {} };
    repo.canWrite = () => this.current(repo);
    input.on("change", (_e, cx) => { repo.confirm = null; cx.notify(); });
    input.on("focus", (_e, cx) => { this.typing = repo; this.select(repo, cx); });
    input.on("blur", (_e, cx) => { if (this.typing === repo) this.typing = null; cx.notify(); });
    input.on("submit", (event, cx) => { if (event.secondary) this.commit(repo, cx); });
    return repo;
  }

  refresh(cx, force = false) {
    const next = this.target();
    if (!next) return this.close();
    const key = this.key(next);
    if (!this.sameTarget(next)) {
      this.close();
      this.context = { ...next, key };
    }
    const context = this.context, { cwd, on, reviewBranch } = context;
    if (context.blocked) this.error = "Reopen this request in its review space to change the worktree.";
    if (!cwd || context.blocked) { context.due = Infinity; return; }
    if (context.loading || this.repos.some(repo => repo.busy)) {
      if (force) context.due = 0;
      return;
    }
    const start = Date.now();
    context.loading = true;
    context.due = start + 10000;
    cx.spawn(async cx => {
      try {
        // A review only owns its prepared root, never a parent repository
        // or an independently checked out submodule.
        const roots = reviewBranch ? [cwd] : await repositories(cwd, on);
        if (this.context !== context || !this.sameTarget()) return;
        this.watch(context, roots[0], cx);
        const snapshots = await Promise.all(roots.map(root => {
          const limit = this.repos.find(r => r.root === root)?.limits.working ?? PAGE;
          return status({ root, on, reviewBranch }, limit).catch(error => ({ error: String(error) }));
        }));
        if (this.context !== context || !this.sameTarget()) return;
        this.error = null;
        for (const repo of this.repos) if (!roots.includes(repo.root)) this.release(repo);
        this.repos = roots.map((root, i) => {
          const repo = this.repos.find(r => r.root === root) ?? this.create(root, on);
          const snapshot = snapshots[i];
          if (repo.head !== snapshot.head || force) repo.log = repo.commit = null;
          repo.error = null;
          Object.assign(repo, snapshot);
          return repo;
        });
        if (!this.repos.includes(this.active)) this.active = this.repos[0];
        this.select(this.active, cx);
      } catch (error) {
        if (this.context === context) this.error = String(error).replace(/^Error: /, "");
      } finally {
        if (this.context === context) {
          context.loading = false;
          const duration = Date.now() - start;
          if (duration > 500 && context.due) context.due = Math.max(context.due, Date.now() + Math.min(60000, duration * 4));
          cx.notify();
        }
      }
    });
  }

  select(repo, cx) {
    if (!this.repos.includes(repo)) return;
    this.active = repo;
    if (!repo.log && !repo.error && !this.graphClosed) {
      const head = repo.head;
      repo.log = [];
      cx.spawn(async cx => {
        try {
          const entries = await history(repo);
          if (repo.head === head) repo.log = entries;
        } catch (error) { repo.notice = String(error); }
        cx.notify();
      });
    }
    cx.notify();
  }

  inspect(repo, commit, cx) {
    repo.commit = repo.commit === commit ? null : commit;
    if (repo.commit && !commit.files) cx.spawn(async cx => {
      try { commit.files = await commitFiles(repo, commit.id); }
      catch (error) { repo.notice = String(error); }
      cx.notify();
    });
    cx.notify();
  }

  perform(repo, cx, task) {
    if (!this.current(repo) || repo.busy) return;
    repo.busy = true;
    repo.confirm = repo.notice = null;
    this.select(repo, cx);
    cx.spawn(async cx => {
      try { if (this.current(repo)) await task(); }
      catch (error) { repo.notice = String(error).replace(/^Error: /, ""); }
      finally {
        repo.busy = false;
        if (this.current(repo)) {
          this.refresh(cx, true);
          run("files-code.refresh_diff");
          cx.notify();
        }
      }
    });
  }

  commit(repo, cx, all = !repo.staged.length) {
    if (!this.current(repo) || repo.privateStaged || repo.busy) return;
    const message = repo.input.value();
    if (!message.trim() || repo.conflicts.length || !(all ? repo.working : repo.staged).length) return;
    const snapshot = { ...repo };
    const save = cx => this.perform(repo, cx, async () => {
      await commitChanges(snapshot, message, all);
      if (this.repos.includes(repo) && repo.input.value() === message) repo.input.set_value("");
      else if (this.drafts.get(repo.key) === message) this.drafts.delete(repo.key);
    });
    repo.menu = false;
    if (!all) return save(cx);
    repo.confirm = { text: "Stage and commit all changes in " + name(repo.root) + "?", label: "Commit All", save };
    cx.notify();
  }

  requestDiscard(repo, file, cx) {
    this.perform(repo, cx, async () => {
      const expected = await patch(repo, "working", file);
      repo.confirm = { text: "Discard unstaged changes to " + file.path + "? This cannot be undone.", label: "Discard",
        save: cx => this.perform(repo, cx, () => discard(repo, file, expected)) };
    });
  }

  fileRow(repo, kind, source, t, current, commit = null) {
    const file = repo.review ? reviewFile(source) : source;
    const { path, status } = file, slash = path.lastIndexOf("/");
    const id = JSON.stringify([repo.root, kind, path]);
    const selected = current?.root === repo.root && current.file === path && current.diff?.kind === kind &&
      (current.diff.commit ?? null) === commit && (!repo.review || (current.on ?? null) === (repo.on ?? null));
    const color = status === "D" || status === "!" ? t.ansi1 : "AU".includes(status) ? t.ansi2 : t.blocked;
    const narrow = this.width < 240;
    const hover = !repo.review && (this.hover === id || (selected && !narrow)), staged = kind === "staged";
    const canOpen = !commit && !file.submodule && status !== "D";
    const canDiscard = kind === "working" && !file.submodule && status !== "U";
    const title = labels[status] + " · " + (file.original ? file.original + " → " : "") + path;
    const stats = lineStats(file, t);
    const comments = repo.comments?.count(path) ?? 0;
    return h_flex().id(id).h(26).flex_none().pl(narrow ? 5 : 23).pr(narrow ? 4 : 8).gap(narrow ? 2 : 4).items_center().rounded(4).cursor_pointer()
      .when(selected, el => el.bg(settings().dark ? "#16436b" : "#cce5ff")).when(!selected, el => el.hover(s => s.bg(t.hover)))
      .when(!repo.review, el => el.on_hover((over, cx) => {
        if (over) this.hover = id;
        else if (this.hover === id) this.hover = null;
        cx.notify();
      }))
      .on_click((_e, cx) => {
        const here = this.location(this.context), session = reviews()?.current(here);
        if (repo.review) {
          if (session === repo.review && session.version === repo.reviewVersion && !inWorktree(session))
            this.openDiff(reviewDocument(session, source), cx);
          return;
        }
        if (!this.current(repo)) return;
        this.select(repo, cx);
        const diff = { kind, entry: file, commit, cwd: this.context.cwd };
        if (repo.reviewBranch) Object.assign(diff, { reviewId: session.id, reviewBranch: repo.reviewBranch });
        this.openDiff({ root: repo.root, on: repo.on, file: path, diff }, cx);
      })
      .when(!narrow || !hover, el => el.child(image(projectIcon(path, settings().dark)).size(15).flex_none()))
      .child(h_flex().flex_1().min_w(0).gap(5).tooltip(title).overflow_hidden()
        .child(div().flex_none().max_w_full().truncate().when(status === "D", el => el.line_through()).child(path.slice(slash + 1)))
        .when(slash > 0 && (!hover || this.width > 340), el =>
          el.child(div().min_w(0).text_size(11.5).text_color(selected ? t.muted : t.dim).truncate().child(path.slice(0, slash)))))
      .when(hover && !commit && !repo.busy, el => el
        .when(canOpen, e => e.child(action(id + "open", "files-code/assets/codicons/go-to-file", "Open File", t,
          cx => { if (this.current(repo)) this.openFile({ root: repo.root, on: repo.on, file: path }, cx); })))
        .when(canDiscard, e => e.child(action(id + "discard", "files-code/assets/codicons/discard", "Discard Changes…", t,
          cx => this.requestDiscard(repo, file, cx))))
        .child(action(id + "stage", staged ? "minus" : "plus", staged ? "Unstage Changes" : "Stage Changes", t,
          cx => this.perform(repo, cx, () => changeIndex(repo, kind, file)))))
      .when(comments > 0, el => el.child(reviewCount(comments, t)))
      .when(stats !== null, el => el.child(stats))
      .child(div().w(13).flex_none().text_center().text_size(11.5).font_semibold().text_color(color).child(status));
  }

  files(repo, kind, list, t, current, commit) {
    const limit = repo.limits[kind] ?? PAGE;
    const rows = list.slice(0, limit).map(file => this.fileRow(repo, kind, file, t, current, commit));
    if (list.length > limit) rows.push(div().id("more-" + kind + repo.root).pl(28).h(25).flex_none().cursor_pointer()
      .text_color(t.accent).on_click((_e, cx) => {
        repo.limits[kind] = limit + PAGE;
        if (kind === "working") this.refresh(cx, true);
        cx.notify();
      }).child("Show more…"));
    return rows;
  }

  group(repo, kind, t, current) {
    const list = repo[kind], closed = repo.folded[kind], staged = kind === "staged";
    const id = repo.root + "-" + kind;
    return v_flex().flex_none()
      .child(h_flex().id(id).h(26).flex_none().pl(12).pr(7).gap(5).items_center().cursor_pointer().rounded(4).hover(s => s.bg(t.hover))
        .on_click((_e, cx) => { repo.folded[kind] = !closed; this.select(repo, cx); })
        .child(chevron(closed)).child(div().flex_1().min_w(0).truncate().child(titles[kind]))
        .when(kind !== "conflicts" && !repo.busy && !repo.conflicts.length, el => el.child(action(id + "-all",
          staged ? "minus" : "plus", staged ? "Unstage All Changes" : "Stage All Changes", t,
          cx => this.perform(repo, cx, () => changeIndex(repo, kind)))))
        .child(div().rounded(9).px(6).py(1).bg(t.raised).text_size(11).child(String(list.length))))
      .when(!closed, el => el.children(this.files(repo, kind, list, t, current)));
  }

  composer(repo, t) {
    const ready = !repo.busy && !repo.privateStaged && !repo.conflicts.length && Boolean(repo.working.length || repo.staged.length);
    const enabled = ready && Boolean(repo.input.value().trim());
    const choice = (label, all) => div().id(repo.root + label).h(24).px(8).rounded(4)
      .when(enabled, el => el.cursor_pointer().hover(s => s.bg(t.hover)).on_click((_e, cx) => this.commit(repo, cx, all)))
      .when(!enabled, el => el.text_color(t.dim)).child(label);
    return v_flex().flex_none().pl(12).pr(6).py(4).gap(6)
      .when(!!repo.privateStaged, el => el.child(note("Unstage private environment files before committing.", t.ansi1)))
      .child(Input.new(repo.input).w_full().min_w(0).h(28).px(7).rounded(4).border_1().text_size(12)
        .border_color(this.typing === repo ? t.accent : t.input).bg(t.raised).text_color(t.foreground))
      .child(h_flex().h(27).flex_none().rounded(4).items_center().bg(t.accent).text_color(t.accent_foreground)
        .when(!ready, el => el.opacity(0.4))
        .child(h_flex().id("commit-" + repo.root).flex_1().h_full().gap(6).items_center().justify_center()
          .tooltip(repo.staged.length ? "Commit Staged Changes" : "Stage and Commit All Changes…")
          .when(ready, el => el.cursor_pointer().on_click((_e, cx) => enabled ? this.commit(repo, cx) : repo.input.focus()))
          .child(icon("check", 16)).child(repo.busy ? "Working…" : "Commit"))
        .child(h_flex().id("choices-" + repo.root).w(28).h_full().justify_center().items_center().border_l(1)
          .border_color(t.border).when(ready, el => el.cursor_pointer()
            .on_click((_e, cx) => { repo.menu = !repo.menu; cx.notify(); })).child(icon("chevron-down"))))
      .when(Boolean(repo.menu && ready), el => el
        .when(Boolean(repo.staged.length), e => e.child(choice("Commit Staged", false)))
        .when(Boolean(repo.working.length), e => e.child(choice("Commit All…", true))))
      .when(Boolean(repo.confirm), el => el.child(div().text_size(12).child(repo.confirm.text))
        .child(h_flex().h(25).items_center().gap(10)
          .child(div().id("yes-" + repo.root).cursor_pointer().text_color(t.ansi1)
            .on_click((_e, cx) => repo.confirm?.save(cx)).child(repo.confirm.label))
          .child(div().id("no-" + repo.root).cursor_pointer().on_click((_e, cx) => { repo.confirm = null; cx.notify(); }).child("Cancel"))));
  }

  repository(repo, t, current) {
    return v_flex().flex_none()
      .child(h_flex().id("repo-" + repo.root).h(29).flex_none().px(6).gap(5).items_center().cursor_pointer()
        .rounded(4).hover(s => s.bg(t.hover))
        .on_click((_e, cx) => { repo.closed = !repo.closed; this.select(repo, cx); })
        .child(chevron(repo.closed)).child(icon("monitor", 15))
        .child(div().flex_1().min_w(0).truncate().font_medium().tooltip(repo.root).child(this.context.session?.repo ?? name(repo.root)))
        .when(Boolean(repo.branch), el => el.child(h_flex().max_w(100).min_w(0).gap(3).items_center().text_color(t.muted)
          .tooltip([repo.branch, repo.upstream, repo.aheadBehind].filter(Boolean).join(" · "))
          .child(icon("git-branch", 13)).child(div().truncate().text_size(12).child(repo.branch))))
        .child(action("refresh-" + repo.root, "project-search/refresh", "Refresh", t, cx => this.refresh(cx, true))))
      .when(!repo.closed && Boolean(repo.error), el => el.child(note(repo.error, t.ansi1)))
      .when(!repo.closed && !repo.error, el => el.child(this.composer(repo, t))
        .when(Boolean(repo.notice), e => e.child(note(repo.notice, t.ansi1)))
        .children(["conflicts", "staged", "working"].filter(kind => repo[kind].length).map(kind => this.group(repo, kind, t, current))));
  }

  graph(t, current) {
    const repo = this.active;
    return v_flex().flex_none().h(this.graphClosed ? 32 : Math.max(105, (this.height || 700) * 0.4))
      .border_t(1).border_color(t.border)
      .child(h_flex().id("graph").h(32).flex_none().px(10).gap(5).items_center().cursor_pointer()
        .on_click((_e, cx) => { this.graphClosed = !this.graphClosed; this.select(repo, cx); })
        .child(chevron(this.graphClosed)).child(div().font_semibold().child("Graph"))
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(this.context.session?.repo ?? name(repo.root)))
        .when(this.repos.length > 1, el => el.child(action("next-repo", "git-compare", "Next Repository", t,
          cx => this.select(this.repos[(this.repos.indexOf(repo) + 1) % this.repos.length], cx)))))
      .when(!this.graphClosed, el => el.child(v_flex().id("history-" + repo.root).flex_1().min_h(0).px(5).overflow_y_scrollbar()
        .when(!repo.head, e => e.child(note("No commits yet", t.dim)))
        .children((repo.log ?? []).map((entry, i) => v_flex().flex_none()
          .child(h_flex().id("log-" + entry.id).h(25).flex_none().px(6).gap(6).items_center().rounded(4).cursor_pointer()
            .when(repo.commit === entry, e => e.bg(t.selected)).hover(s => s.bg(t.hover))
            .tooltip([entry.title, entry.id.slice(0, 8), entry.author, entry.age, entry.refs].filter(Boolean).join(" · "))
            .on_click((_e, cx) => this.inspect(repo, entry, cx))
            .child(h_flex().w(12).h_full().relative().flex_none().items_center().justify_center()
              .child(div().absolute().top(i ? 0 : 12).bottom(i === repo.log.length - 1 ? 12 : 0).w(1).bg(t.accent))
              .child(div().size(i ? 8 : 11).rounded(6).border_2().border_color(t.accent).bg(i ? t.accent : t.background)))
            .child(div().flex_1().min_w(0).truncate().when(!i, e => e.font_semibold()).child(entry.title))
            .when(!i, e => e.child(div().max_w(80).truncate().rounded(7).px(5).text_size(11).bg(t.selected).text_color(t.accent).child(repo.branch))))
          .when(repo.commit === entry, e => e.child(note(entry.id.slice(0, 8) + " · " + entry.author + " · " + entry.age, t.muted))
            .children(this.files(repo, "history", entry.files || [], t, current, entry.id)))))));
  }

  currentReview(session, view) {
    return view.version === session.version && !inWorktree(session) &&
      reviews()?.current(this.location(this.context)) === session;
  }

  reviewAction(session, view, cx, task) {
    if (view.busy || !this.currentReview(session, view)) return;
    view.busy = true;
    view.error = null;
    cx.notify();
    cx.spawn(async cx => {
      try {
        if (this.currentReview(session, view)) await task();
      } catch (error) {
        // A successful local advance may be followed by a warning about
        // a different project. Report it on the updated list.
        this.reviewView(session).error = String(error).replace(/^Error: /, "");
      } finally {
        this.reviewView(session).busy = false;
        cx.notify();
      }
    });
  }

  reviewView(session) {
    const previous = this.reviewViews.get(session);
    if (!previous || previous.version !== session.version)
      this.reviewViews.set(session, { version: session.version, limits: previous?.limits ?? {}, busy: previous?.busy });
    return this.reviewViews.get(session);
  }

  reviewSection(session, view, section, cx) {
    if (view.busy || !this.currentReview(session, view)) return;
    view.section = section;
    cx.notify();
    if (section === "diff" || view.commits || view.loading) return;
    view.loading = true;
    view.commitError = null;
    cx.spawn(async cx => {
      try {
        if (this.currentReview(session, view)) view.commits = await session.commits();
      } catch (error) {
        view.commitError = String(error?.message ?? error);
      } finally {
        view.loading = false;
        cx.notify();
      }
    });
  }

  compare(session, view, spec, cx) {
    this.reviewAction(session, view, cx, async () => {
      await session.compare(spec);
      const next = this.reviewView(session);
      next.section = "diff";
      if (this.currentReview(session, next))
        globalThis[Symbol.for("herdr.files-code.reviews")]?.open(session, false);
    });
  }

  comparisonTabs(session, view, t) {
    const commits = view.section === "commits", menu = view.section === "menu";
    const tab = (id, label, active) => h_flex().id("sc-" + id).h(27).px(9).items_center().rounded(3)
      .when(active, el => el.text_color(t.accent).font_semibold().border_b(2).border_color(t.accent))
      .when(!active || menu, el => el.cursor_pointer().hover(s => s.bg(t.hover))
        .on_click((_, cx) => this.reviewSection(session, view, id, cx)))
      .child(label);
    const selection = session.comparison?.label ?? "All changes";
    return v_flex().flex_none().px(8).gap(6).text_size(12)
      .child(h_flex().flex_none().gap(4).border_b(1).border_color(t.border)
        .child(tab("diff", "Diff", !commits)).child(tab("commits", "Commits", commits))
        .when(!!view.commits, el => el.child(div().self_center().text_color(t.muted).child(String(view.commits.length)))))
      .when(!commits, el => el.child(h_flex().flex_none().items_center().gap(4)
        .child(h_flex().id("sc-comparison").flex_1().min_w(0).h(27).items_center().px(7).gap(5).rounded(4)
          .border_1().border_color(menu ? t.accent : t.input).cursor_pointer().hover(s => s.bg(t.hover))
          .tooltip(selection + " · Choose a commit or update")
          .on_click((_, cx) => {
            this.handle.focus();
            this.reviewSection(session, view, menu ? "diff" : "menu", cx);
          })
          .child(icon("git-compare", 13)).child(div().min_w(0).flex_1().truncate().child(selection))
          .child(icon("chevron-down", 13)))
        .when(!!session.comparison && !menu && session.files.length > 0, row => row.child(action("all-changes", "files-code/assets/codicons/close",
          "Show all changes", t, cx => this.compare(session, view, null, cx))))));
  }

  reviewHistory(session, view, t) {
    const menu = view.section === "menu", selected = session.comparison;
    const updates = menu ? session.updates ?? [] : [];
    const rows = (kind, list, draw) => {
      const limit = view.limits[kind] ?? PAGE, items = list.slice(0, limit).map(draw);
      if (list.length > limit) items.push(div().id("sc-more-" + kind).px(8).py(5).flex_none().cursor_pointer()
        .text_color(t.accent).on_click((_, cx) => { view.limits[kind] = limit + PAGE; cx.notify(); }).child("Show more…"));
      return items;
    };
    const option = (id, spec, active, tip) => v_flex().id("sc-" + id).flex_none().px(8).py(6).gap(2).rounded(4)
      .when(active, el => el.bg(t.selected)).cursor_pointer().hover(s => s.bg(t.hover)).tooltip(tip)
      .on_click((_, cx) => this.compare(session, view, spec, cx));
    const meta = (author, at) => [author, reviewTime(at)].filter(Boolean).join(" · ");
    return v_flex().id("sc-" + view.section + "-" + session.id).flex_1().min_h(0).px(5).py(4).text_size(12).overflow_y_scrollbar()
      .when(menu, el => el.child(option("full", null, !selected, session.head + " → " + session.base).child("All changes")))
      .when(updates.length > 0, el => el.child(note("Updates", t.muted))
        .children(rows("updates", updates, ({ from, to, author, at }, i) => {
          const range = from.slice(0, 8) + " → " + to.slice(0, 8);
          return option("update-" + i, { kind: "update", from, to }, selected?.kind === "update" &&
            from === selected.from && to === selected.to, [author, at, from + " → " + to].filter(Boolean).join("\n"))
            .child(h_flex().items_center().gap(5)
              .child(div().min_w(0).flex_1().truncate().child(range))
              .child(div().flex_none().text_color(t.accent).child("View diff")))
            .child(div().truncate().text_color(t.muted).child(meta(author, at)));
        })))
      .when(menu, el => el.child(note("Commits", t.muted)))
      .when(!!view.loading, el => el.child(note("Loading commits…", t.muted)))
      .when(!!view.commitError, el => el.child(note(view.commitError, t.ansi1))
        .child(div().id("sc-commits-retry").px(8).py(4).text_color(t.accent).cursor_pointer()
          .on_click((_, cx) => this.reviewSection(session, view, view.section, cx)).child("Retry")))
      .when(view.commits?.length === 0, el => el.child(note("No commits", t.muted)))
      .children(rows("commits", view.commits ?? [], ({ sha, message, author, date }) =>
        option("commit-" + sha, { kind: "commit", sha }, selected?.kind === "commit" && sha === selected.to,
          [message, author, date, sha].filter(Boolean).join("\n"))
          .child(div().truncate().font_medium().child(message?.split("\n", 1)[0] || sha.slice(0, 8)))
          .child(h_flex().gap(5).text_size(11.5)
            .child(div().flex_none().text_color(t.accent).child(sha.slice(0, 8)))
            .child(div().min_w(0).flex_1().truncate().text_color(t.muted).child(meta(author, date))))));
  }

  worktreeTabs(session, t) {
    return worktreeModes(session, !inWorktree(session), t, () => this.location(this.context), (review, cx) => {
      if (review) worktrees.delete(session);
      else worktrees.add(session);
      this.refresh(cx);
    });
  }

  reviewButtons(session, t) {
    const view = this.reviewView(session);
    if (view.busy) return div().flex_none().text_size(12).text_color(t.muted).child("Loading…");
    return h_flex().flex_none().items_center().gap(5)
      .child(action("review-files", "files-code/folder", "Open in Files", t, () => {
        if (this.currentReview(session, view))
          globalThis[Symbol.for("herdr.files-code.reviews")]?.open(session, true);
      }))
      .child(div().id("sc-open-review").text_color(t.accent).text_size(12).font_medium().cursor_pointer()
        .on_click((_e, cx) => this.reviewAction(session, view, cx, () => session.openReview())).child("Review…"))
      .child(action("review-refresh", "project-search/refresh", "Fetch connected origins, refresh reviews and fast-forward clean PR worktrees", t,
        cx => this.reviewAction(session, view, cx, () => session.refresh())));
  }

  reviewList(session, t, current) {
    const view = this.reviewView(session);
    const { files, title, base, head, context } = session;
    const repo = { root: context.cwd, on: context.on, review: session, reviewVersion: session.version,
      limits: view.limits, comments: session.comparison ? null : session.comments };
    const refs = head + " → " + base;
    const count = files.length + (files.length === 1 ? " file" : " files");
    const panel = v_flex().flex_1().min_h(0)
      .child(v_flex().flex_none().px(13).py(5).gap(3)
        .child(div().truncate().font_semibold().tooltip(title).child(title))
        .child(div().truncate().text_size(12).text_color(t.muted).tooltip(session.repo).child(session.repo))
        .child(div().truncate().text_size(12).text_color(t.muted).tooltip(refs).child(refs)))
      .when(!!session.compare, el => el.child(this.comparisonTabs(session, view, t)))
      .when(!!view.error, el => el.child(note(view.error, t.ansi1)));
    if (view.section === "commits" || view.section === "menu") return panel.child(this.reviewHistory(session, view, t));
    return panel.child(v_flex().id("sc-review-files-" + session.id + "-" + session.version).flex_1().min_h(0).px(5).overflow_y_scrollbar()
      .child(h_flex().h(27).flex_none().gap(5).px(8).items_center().text_size(11.5)
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(count))
        .child(div().flex_none().text_color(t.accent).tooltip("Updated " + new Date(session.updatedAt).toString())
          .child(reviewTime(session.updatedAt))))
      .when(!files.length, el => el.child(note(session.comparison ? "No changes" : "No changed files", t.dim)))
      .when(!files.length && !!session.comparison, el => el.child(div().id("sc-all-changes").px(10).py(4).text_size(12)
        .text_color(t.accent).cursor_pointer().on_click((_, cx) => this.compare(session, view, null, cx)).child("Show all changes")))
      .children(this.files(repo, "review", files, t, current, session.id)));
  }

  render(cx, current) {
    const here = this.location(this.context), api = reviews();
    const active = api?.current(here), session = active ?? api?.latest(here);
    followDocument(active, current);
    const reviewing = !!active && !inWorktree(active);
    if (!this.sameTarget()) this.refresh(cx);
    const t = theme();
    const panel = v_flex().id("source-control").size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(13)
      .rounded(10).bg(t.background).border_1().border_color(t.border).track_focus(this.handle)
      .on_size_change(({ width, height }, cx) => {
        const zoom = settings().zoom || 1;
        this.width = width / zoom; this.height = height / zoom; cx.notify();
      })
      .on_key_down((e, cx) => {
        if (e.key !== "escape") return;
        this.handle.focus();
        if (reviewing && this.reviewView(active).section === "menu") this.reviewView(active).section = "diff";
        for (const repo of this.repos) repo.confirm = repo.menu = null;
        cx.stop_propagation(); cx.notify();
      })
      .child(h_flex().h(40).flex_none().px(12).gap(4).items_center().border_b(1).border_color(t.border)
        .child(div().flex_1().min_w(0).truncate().font_semibold().child("Source Control"))
        .when(reviewing, el => el.child(this.reviewButtons(active, t)))
        .when(!session && !!api?.available(here), el => el.child(action("reviews", "gitverse/pull", "Git reviews…", t, () => {
          const now = this.location(this.context);
          if (reviews() === api && this.key(now) === this.key(here) && api.available(now)) api.openPicker();
        })))
        .when(!reviewing, el => el.child(action("refresh", "project-search/refresh", "Refresh Repositories", t, cx => this.refresh(cx, true)))))
      .when(!!session, el => el.child(prepared(active) ? this.worktreeTabs(active, t)
        : reviewModes(session, !!active, t, () => this.location(this.context))));
    if (reviewing) return panel.child(this.reviewList(active, t, current));
    return panel
      .child(h_flex().id("all-changes").h(30).flex_none().gap(5).px(9).items_center().cursor_pointer()
        .on_click((_e, cx) => { this.closed = !this.closed; cx.notify(); })
        .child(chevron(this.closed)).child(div().font_medium().child("Changes")))
      .child(v_flex().id("repositories").flex_1().min_h(0).px(5).overflow_y_scrollbar()
        .when(!this.repos.length || Boolean(this.error), el => el.child(note(this.error ||
          (this.context.loading ? "Loading changes…" : "No project folder"), t.dim)))
        .when(!this.closed && !this.error, el => el.children(this.repos.map(repo => this.repository(repo, t, current)))))
      .when(Boolean(this.active && !this.active.error && !this.error), el => el.child(this.graph(t, current)));
  }
}
