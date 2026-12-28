import { focused, layout, notify, openOverlay, panes, run, shared, setShared, spaces } from "herdr";
import { prepareWorktree } from "./review-worktree.js";
import { reviewRecord, validRecord } from "./review-restore.js";

const bindings = "git-reviews.spaces";
const find = (node, id) => node?.id === id ? node : node?.children?.map(n => find(n, id)).find(Boolean);
const signal = () => setShared("git-reviews.changed", (shared("git-reviews.changed") ?? 0) + 1);
const normalized = path => path?.replace(/\\/g, "/").replace(/\/$/, "");

function capture() {
  const focus = focused(), root = layout(), panel = find(root, "panel");
  const before = new Set(spaces().find(s => s.id === focus?.space)?.tabs.map(t => t.id));
  return { before, pane: focus?.pane, tab: focus?.tab, hidden: panel?.hidden,
    panel: find(panel, "panel-body")?.active, center: find(root, "work-center")?.active };
}

function restore(space, saved, dismiss = false) {
  const target = spaces().find(s => s.id === space);
  if (!target) return;
  if (!target.active) run("space.select", { id: space });
  // A manual visit through Spaces may have selected a different local tab.
  if (!saved || (!dismiss && target.tabs.some(t => t.active && t.id !== saved.tab))) return;
  if (saved.pane && panes().some(p => p.pane === saved.pane && target.tabs.some(t => t.id === p.tab)))
    run("pane.focus", { pane: saved.pane });
  else if (saved.tab && target.tabs.some(t => t.id === saved.tab)) run("tab.select", { id: saved.tab });
  if (saved.center) run("layout.select", { stack: "work-center", child: saved.center });
  if (saved.panel) run("layout.select", { stack: "panel-body", child: saved.panel });
  if (saved.hidden != null) run(saved.hidden ? "layout.hide" : "layout.show", { id: "panel" });
  if (dismiss) globalThis[Symbol.for("herdr.files-code.reviews")]?.dismiss?.(target, saved.before);
}

function matches(space, folder, on) {
  return normalized(space?.folder) === normalized(folder) && (space?.machine || null) === (on ?? null);
}

function savedSpaces() {
  const rows = shared(bindings);
  return Array.isArray(rows) ? rows.filter(row => validRecord(row) && row.spaceId !== row.context.space) : [];
}

// Active keys are physical Herdr spaces. session.context always describes the
// source checkout, including when the review shell is on another machine.
export class ReviewMode {
  constructor(get, resume, wake) {
    this.get = get;
    this.wake = wake;
    this.resume = resume;
    this.active = new Map();
    this.opening = new Map();
    this.restoring = new Map();
    this.records = new Map(savedSpaces().map(row => [row.spaceId, row]));
    this.folders = new Map();
    for (const row of this.records.values()) this.track(row);
  }

  track({ worktree, context }) {
    const machine = context.on ?? null;
    if (!this.folders.has(machine)) this.folders.set(machine, new Set());
    this.folders.get(machine).add(normalized(worktree));
  }

  isReviewFolder(path, on) {
    if (!path) return false;
    const here = normalized(path);
    for (const folder of this.folders.get(on ?? null) ?? [])
      if (here === folder || here.startsWith(folder + "/")) return true;
    return false;
  }

  spaceInfo(space) {
    return this.records.get(space) ?? this.active.get(space)?.session;
  }

  mode(space) {
    shared("git-reviews.changed");
    const entry = this.active.get(space);
    const session = entry && this.get(entry.id);
    if (session) return session;
    const row = this.records.get(space);
    if (!row || !matches(spaces().find(s => s.id === space), row.worktree, row.context.on)) return;
    // Restoring must never expose a saved PR space as an editable checkout.
    if (!row.placeholder) {
      const unavailable = async () => { throw new Error(row.placeholder.worktreeError); };
      row.placeholder = { ...row, worktree: null, branch: null, title: row.head + " → " + row.base, files: [], fileAt() {}, resolveFile: unavailable, folder: unavailable,
        worktreeError: "Restoring review…", refresh: unavailable, openReview: () => run("mod.open", { name: "gitverse" }),
        exit: () => { if (focused()?.space === space) restore(row.context.space); } };
    }
    return row.placeholder;
  }

  save() {
    setShared(bindings, [...this.records.values()].slice(-128).map(({ placeholder, ...row }) => row));
  }

  // Use the same document identity when a saved review is reopened from
  // the picker before its space has been selected after app startup.
  savedId(session, state) {
    if (!this.records.size) return;
    const live = spaces();
    for (const row of this.records.values()) {
      if (row.context.space !== session.context.space || row.context.cwd !== session.context.cwd ||
          row.context.on !== (session.context.on ?? null) || row.number !== session.number ||
          !live.some(s => s.id === row.spaceId && matches(s, row.worktree, row.context.on))) continue;
      const next = reviewRecord({ ...session, id: row.id, worktree: row.worktree, headSha: state.pr.head.sha }, state, row.spaceId);
      if (next && row.identity === next.identity && row.revision === next.revision && row.accountsChanged === next.accountsChanged)
        return row.id;
    }
  }

  has(id) {
    return [...this.active.values(), ...this.opening.values()].some(entry => entry.id === id);
  }

  forget(id) {
    for (const map of [this.active, this.opening])
      for (const [space, entry] of map) if (entry.id === id) map.delete(space);
  }

  // Ignore records left by closed spaces. A folder alone never authorizes
  // changing a checkout. Match the current machine, path and space ID too.
  linked() {
    const result = [];
    for (const space of spaces()) {
      const session = this.active.get(space.id)?.session;
      const row = this.records.get(space.id);
      const target = session ?? row;
      if (target?.worktree && matches(space, target.worktree, target.context.on) &&
          (!session || this.get(session.id) === session))
        result.push({ spaceId: space.id, session, row, context: target.context, worktree: target.worktree });
    }
    return result;
  }

  async restoreSpace(row) {
    const here = row.spaceId;
    if (this.active.has(here)) return this.active.get(here).session;
    if (this.restoring.has(here)) return this.restoring.get(here);
    const valid = () => this.records.get(here) === row && !this.has(row.id) &&
      spaces().some(s => s.id === here && matches(s, row.worktree, row.context.on));
    if (!valid()) return;
    const task = this.resume(row, valid).then(restored => {
      if (!restored || !valid()) return;
      const { session, state, env } = restored;
      const entry = this.configure(session, state, restored.leave ?? (() => this.leave(session)));
      session.worktree = entry.folder = row.worktree;
      session.branch = restored.branch;
      session.env = env;
      entry.space = here;
      this.active.set(here, entry);
      return session;
    }).finally(() => { this.restoring.delete(here); signal(); });
    this.restoring.set(here, task);
    return task;
  }

  advanced(spaceId, session, state, record, old) {
    const entry = this.active.get(spaceId);
    if (entry?.session === session) entry.state = state;
    this.records.set(spaceId, record);
    this.save();
    signal();
    // Preserve manually renamed spaces and terminals.
    const space = spaces().find(s => s.id === spaceId && matches(s, session.worktree, session.context.on));
    if (!space) return;
    const title = s => [s.prefix + " #" + s.number, s.head, s.shortSha].filter(Boolean).join(" · ");
    if (space.name === title(old) && space.name !== title(session))
      run("space.rename", { id: spaceId, name: title(session) });
    for (const tab of space.tabs ?? [])
      if (tab.name === this.tabName(old) && tab.name !== this.tabName(session))
        run("tab.rename", { id: tab.id, name: this.tabName(session) });
  }

  // The persistent rail owns all asynchronous transitions. The picker closes
  // before Git finishes and Herdr cancels jobs belonging to a closed dialog.
  drain(cx) {
    const here = focused()?.space;
    const live = this.active.size ? spaces() : [];
    for (const [space, entry] of this.active) {
      if (!this.get(entry.id) || (entry.folder && !live.some(s => s.id === space &&
          matches(s, entry.folder, entry.session.context.on)))) this.active.delete(space);
    }
    const row = this.records.get(here);
    if (row && this.resume && !this.active.has(here) && !this.has(row.id) && this.mode(here) && !row.placeholder.attempted) {
      row.placeholder.attempted = true;
      cx.spawn(async () => {
        try { await this.restoreSpace(row); }
        catch (error) {
          row.placeholder.worktreeError = String(error?.message ?? error).slice(0, 300);
          signal();
        }
      });
    }
    for (const [source, entry] of this.opening) {
      if (!this.get(entry.id)) this.opening.delete(source);
      else if (entry.select) {
        entry.select = false;
        cx.spawn(cx => this.select(entry, cx));
      }
    }
    for (const entry of [...this.opening.values(), ...this.active.values()]) {
      const task = entry.pending;
      if (!task) continue;
      entry.pending = null;
      cx.spawn(task);
    }
  }

  enter(session, state, leave, open = () => {}) {
    const source = focused()?.space;
    const prior = this.active.get(source);
    const waiting = this.opening.get(source);
    if (waiting?.session === session) {
      waiting.open = open;
      return;
    }
    this.opening.delete(source);
    const saved = waiting?.saved ?? (prior ? prior.saved : source === session.context.space ? capture() : null);
    if (prior?.id === session.id) {
      prior.open = open;
      return open();
    }
    const existing = [...this.active.values()].find(item => item.folder && item.id === session.id);
    const entry = existing ?? this.configure(session, state, leave);
    entry.source = source;
    entry.saved = saved;
    entry.open = open;
    if (!state.repo.remote) {
      session.worktreeError = "Open the matching project to check out this review.";
      return this.fallback(entry);
    }
    this.opening.set(source, entry);
    if (existing) {
      entry.select = true;
      this.wake?.();
      signal();
    } else entry.prepare();
  }

  configure(session, state, leave) {
    const entry = { id: session.id, session, state };
    const saved = [...this.records.values()].find(row => row.id === session.id);
    session.headSha = state.pr.head?.sha;
    session.shortSha = session.headSha?.slice(0, 8);
    session.preparing = false;
    session.branch = session.worktree = session.worktreeError = session.env = null;
    const current = () => this.get(session.id) === session &&
      (this.opening.get(entry.source) === entry || this.active.get(entry.space) === entry);
    const visible = () => {
      const here = focused()?.space;
      return current() && (this.opening.get(here) ?? this.active.get(here)) === entry;
    };
    session.exit = () => { if (visible()) leave(); };
    session.openEnv = () => {
      if (!visible() || !session.worktree) return;
      openOverlay({ mod: "files-code", kind: "dialog", width: 740, height: 0.68, props: { reviewEnv: session.id } });
    };
    session.configureEnv = action => {
      if (!visible() || !session.worktree || session.preparing || session.advancing) return;
      if (action === "settings")
        return openOverlay({ mod: "worktree-code", kind: "dialog", width: 520, height: 560, props: { settings: true } });
      if (action === "retry") return entry.prepare();
      if (action === "once" && session.env === "available") entry.prepare(true);
    };
    entry.prepare = (copyOnce = false) => {
      if (session.preparing || session.advancing || !current()) return;
      session.preparing = true;
      entry.terminalOnly = !!entry.launch;
      session.worktreeError = null;
      entry.pending = async cx => {
        if (!current()) return;
        try {
          const { path, env, branch, warning } = await prepareWorktree(session.context, entry.state.repo, entry.state.pr,
            { copyEnv: copyOnce, existingPath: entry.folder ?? saved?.worktree });
          if (!current()) return;
          session.worktree = path;
          session.branch = branch;
          session.env = env;
          this.track(session);
          if (warning) {
            try {
              notify({ title: "Worktree setup · " + session.prefix + " #" + session.number, body: warning, level: "warning" });
            } catch { /* A notification failure must not cancel the checkout. */ }
          }
          if (!entry.folder) {
            if (!visible()) return;
            this.opening.set(entry.source, entry);
            await this.bind(entry, entry.state, cx);
          } else if (entry.launch && visible()) {
            run("tab.new", { space: entry.space, folder: path, name: this.tabName(session) });
          }
        } catch (error) {
          if (!current()) return;
          session.branch = session.worktree = session.env = null;
          session.worktreeError = String(error?.message ?? error).slice(0, 300);
          if (!entry.folder && visible()) this.fallback(entry);
        } finally {
          if (this.opening.get(entry.source) === entry && !entry.pending) this.opening.delete(entry.source);
          entry.launch = session.preparing = false;
          signal();
        }
      };
      this.wake?.();
      signal();
    };
    session.terminal = state.repo.remote ? () => {
      if (!visible()) return;
      entry.launch = true;
      entry.prepare();
    } : null;
    return entry;
  }

  tabName(session) {
    return session.prefix + " #" + session.number + " · " + session.shortSha;
  }

  async bind(entry, state, cx) {
    const { session, source } = entry;
    const { worktree: folder, context: { on } } = session;
    const before = spaces();
    let target = before.find(s => this.records.get(s.id)?.id === session.id && matches(s, folder, on));
    if (!target) {
      const ids = new Set(before.map(s => s.id));
      const tab = this.tabName(session);
      const name = [session.prefix + " #" + session.number, session.head, session.shortSha].filter(Boolean).join(" · ");
      run("space.new", { name, tab, machine: on ?? "", folder, focus: false });
      for (let i = 0; i < 100; i++) {
        target = spaces().find(s => !ids.has(s.id) && matches(s, folder, on));
        if (target) break;
        await cx.sleep(50);
      }
    }
    if (!target) throw new Error("Could not open a space for this worktree.");
    if (this.opening.get(source) !== entry || this.get(entry.id) !== session) return;
    if (this.active.get(source) === entry) this.active.delete(source);
    entry.space = target.id;
    entry.folder = folder;
    this.active.set(target.id, entry);
    const row = reviewRecord(session, state, target.id);
    if (row) {
      this.records.set(target.id, row);
      this.save();
    }
    await this.select(entry, cx);
  }

  async select(entry, cx) {
    const { source, space, session } = entry;
    const current = () => this.opening.get(source) === entry && this.get(entry.id) === session;
    if (!current()) return;
    try {
      if (focused()?.space !== source) return;
      const prior = this.active.get(source);
      if (prior && !prior.folder) this.active.delete(source);
      run("space.select", { id: space });
      // space.select is queued. Never let openDiff target the previous tab bar.
      for (let i = 0; i < 100 && current(); i++) {
        const here = focused()?.space;
        if (here === space) {
          if (this.mode(space) === session) entry.open();
          return;
        }
        if (here && here !== source) return;
        await cx.sleep(30);
      }
    } finally {
      if (current()) this.opening.delete(source);
      signal();
    }
  }

  fallback(entry) {
    const { space } = entry.session.context;
    entry.space = space;
    this.active.set(space, entry);
    if (space === entry.source) {
      this.opening.delete(entry.source);
      entry.open();
    } else {
      this.opening.set(entry.source, entry);
      entry.pending = async cx => {
        try { await this.select(entry, cx); }
        finally {
          if (focused()?.space !== space && this.active.get(space) === entry) this.active.delete(space);
          entry.source = space;
        }
      };
      this.wake?.();
      signal();
    }
  }

  leave(session) {
    const here = focused()?.space;
    if (this.opening.get(here)?.id === session.id) {
      this.opening.delete(here);
      signal();
      return;
    }
    const entry = this.active.get(here);
    if (entry?.id !== session.id) return;
    entry.launch = false;
    if (entry.pending && entry.terminalOnly) {
      entry.pending = null;
      session.preparing = false;
    }
    if (!entry.folder) this.active.delete(here);
    restore(session.context.space, entry.saved, !entry.folder);
    signal();
  }
}
