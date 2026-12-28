import { View } from "gpui-kit";
import { InputState, TextareaState } from "gpui-base";
import { checking, closeOverlay, props, shared, theme } from "herdr";
import { credential, readAccounts, removeAccount, saveAccount } from "./accounts.js";
import { account, defaultApi, hosts, manualRepo, resolveRemote } from "./hosts.js";
import { cachedOrigin, originSnapshot } from "./origins.js";
import { savedPage, savePage } from "./snapshots.js";
import { canOpenEditor, comparisonFiles, mountReviews, pendingReview, publishedCount, refreshAll, refreshStatus, remember, remembered, restorePicker, reviewById, reviewCommits, reviewContext, reviewProvider, reviewState, reviewUpdates, showInChanges, startReview, takeComment } from "./workspace.js";
import { completeSummary, revision } from "./review.js";
import { Rail } from "./rail.js";
import { Panel } from "./ui.js";

const format = error => String(error?.message ?? error).slice(0, 350);
const pageKey = (filter, page) => filter + "/" + page;
const selectedAt = state => Math.max(state.updatedAt, state.viewedAt ?? 0);
function originKey(remotes) {
  const r = remotes?.find(r => r.remote === "origin");
  return r && JSON.stringify([r.scheme, r.host, r.parts]);
}

// A detail request may finish after the editor has opened the list revision.
// Never attach a different revision to that diff or its review actions.
function checkDetails(pr, detail) {
  if (pr.base?.sha && pr.head?.sha && revision(pr) !== revision(detail))
    throw new Error("The request changed. Refresh and review the latest diff.");
}

export default class GitReviews extends View {
  init(_props, cx) {
    const options = props() ?? {};
    if (options.rail) {
      this.rail = new Rail(cx);
      if (!checking()) this.unmount = mountReviews(this.rail);
      return;
    }
    this.overlay = options.overlay;
    if (options.commentKey) {
      this.commentKey = options.commentKey;
      this.commentPreview = takeComment(options.reviewId, options.commentKey);
      return;
    }
    this.message = TextareaState.new({ placeholder: "Write a comment or review…", rows: 2 });
    this.message.set_auto_grow(2, 5);
    this.message.on("change", (_, cx) => cx.notify());
    if (options.batchId) {
      this.batchId = options.batchId;
      this.preview = reviewById(this.batchId);
      return;
    }
    this.cx = cx;
    this.cards = new Map();
    this.resetPages();
    this.loads = new WeakMap();
    this.writeVersion = 0;
    this.sidebar = options.sidebar;
    this.accountsOnly = options.accounts;
    this.remotes = [];
    this.profiles = hosts([]);
    this.profile = this.profiles[0];
    this.pending = new Map();
    this.drafts = new Map();
    this.transport = "ssh";
    this.mode = this.accountsOnly ? "accounts" : "connect";
    this.fields = [];
    const input = placeholder => {
      const state = InputState.new({ placeholder });
      this.fields.push(state);
      state.on("change", (_, cx) => cx.notify());
      return state;
    };
    this.path = input("owner/repository or clone URL");
    this.path.on("submit", (_, cx) => this.connect(cx));
    this.site = input("https://git.example.com");
    this.api = input("Use the default API address");
    this.ssh = input("git.example.com or alias:7999");
    this.username = input("Account login");
    this.token = input("Access token");
    this.token.set_masked(true);
    this.token.on("submit", (_, cx) => this.save(cx));
    this.search = input("Search remote branches");
    this.search.on("submit", (_, cx) => this.searchBranches(cx));
    this.fileFilter = input("Filter files by name or path");
    this.name = input("New branch name");
    this.title = input("Pull request title");
    this.base = input("Target branch");
    this.confirm = input("Type the branch name to confirm");
    this.fields.push(this.message);
    this.edit(this.profile);
    if (!checking()) this.start(cx, options.reviewId);
  }

  start(cx, reviewId) {
    this.context = !this.accountsOnly && reviewContext();
    this.opening = !this.accountsOnly;
    this.task(cx, this.accountsOnly ? "Loading accounts…" : "Opening reviews…", async () => {
      const config = await readAccounts();
      this.configure(config);
      if (this.accountsOnly) return this.accounts(this.profiles[0]);
      const origin = await this.readOrigin();
      if (reviewId) {
        const state = reviewState(this.context, reviewId);
        if (!state) throw new Error("This review is no longer available. Reopen it from the request list.");
        return this.openRepo(state.repo, state, true);
      }
      if (origin) await this.openRepo(origin);
    });
  }

  async readOrigin() {
    return this.setOrigin(await originSnapshot(this.context));
  }

  setOrigin({ remotes, updatedAt, fetchedAt }) {
    this.rawRemotes = remotes;
    this.originAt = updatedAt;
    this.fetchedAt = fetchedAt;
    this.remotes = remotes.map(r => resolveRemote(r, this.config.saved)).filter(Boolean);
    return this.remotes.find(r => r.remote === "origin");
  }

  configure(config) {
    this.config = config;
    this.change = shared("git-accounts.changed");
    this.profiles = hosts(config.saved);
    this.profile = this.profiles.find(a => a.site === this.profile.site) ?? this.profiles[0];
    this.remotes = (this.rawRemotes ?? []).map(r => resolveRemote(r, config.saved)).filter(Boolean);
  }

  edit(profile) {
    this.kind = profile.kind;
    this.editing = profile.slot ? profile : null;
    this.removing = false;
    this.error = this.notice = null;
    this.site.set_value(profile.site ?? "");
    this.api.set_value(profile.api && profile.api !== defaultApi(profile.kind, profile.site) ? profile.api : "");
    this.ssh.set_value(profile.ssh ?? "");
    this.username.set_value(profile.username ?? "");
    this.token.set_value("");
  }

  accounts(profile) {
    this.edit(profile);
    this.mode = "accounts";
  }

  save(cx, remove = false) {
    if (this.mode !== "accounts" || this.outdated || !this.config || (remove && !this.removing)) return;
    const next = { kind: this.kind, site: this.site.value(), api: this.api.value(),
      ssh: this.ssh.value(), username: this.username.value() };
    const token = this.token.value().trim();
    this.task(cx, remove ? "Removing account…" : "Saving account…", async () => {
      const site = !remove && account(next).site;
      const config = remove ? await removeAccount(this.config, this.editing) :
        await saveAccount(this.config, this.editing, next, token);
      this.configure(config);
      this.profile = remove ? this.profiles[0] : config.saved.find(a => a.site === site);
      this.edit(this.profile);
      this.notice = remove ? "Account removed." : "Account saved for all workspaces.";
      if (config.warning) this.error = config.warning;
      if (!this.accountsOnly && !remove) {
        this.mode = "connect";
        const origin = this.remotes.find(r => r.remote === "origin" && r.profile.site === this.profile.site);
        if (origin) this.choose(origin);
      }
    });
  }

  close() {
    this.unmount?.();
    this.closed = true;
    const release = this.media?.close();
    if (this.commentKey) return release;
    if (this.batchId) {
      this.preview?.interrupt?.();
      this.message.release();
      return release;
    }
    const saving = !this.busy && this.keepPage();
    this.request = null;
    this.fields?.forEach(f => f.release());
    return release ? Promise.all([release, saving]) : saving || undefined;
  }

  keepPage() {
    if (this.restoredOnly || !this.info || !this.updatedAt || this.change !== shared("git-accounts.changed")) return;
    const state = this.snapshot();
    remember(this.context, state);
    if (!this.repo.profile.slot || (state.mode === "pulls" && state.filter !== "open")) return;
    return savePage(this.repo, state).catch(() => {
      if (this.closed || this.repo !== state.repo) return;
      this.notice = "Could not save this list for the next launch.";
      this.cx.notify();
    });
  }

  // Serialize actions. Each task owns its inputs until the result or error
  // arrives. A confirmed write stays successful if a subsequent reload fails.
  task(cx, label, work) {
    if (this.busy) return;
    this.loadingDiff = null;
    this.wantedPage = null;
    const previous = this.updatedAt;
    this.busy = label;
    this.error = this.notice = null;
    cx.notify();
    cx.spawn(async cx => {
      try { await work(cx); }
      catch (error) {
        this.error = (this.notice ? "Refresh failed. " : "") + format(error);
      } finally {
        this.opening = false;
        this.busy = null;
        if (!this.closed) {
          const pending = this.pendingPage;
          this.pendingPage = null;
          pending?.(cx);
          cx.notify();
          if (this.updatedAt !== previous && !this.restored) await this.keepPage();
        }
      }
    });
  }

  choose(repo) {
    this.profile = repo.profile;
    this.path.set_value(repo.owner + "/" + repo.repo);
  }

  connect(cx) {
    if (this.mode !== "connect" || this.outdated || !this.config) return;
    const repo = manualRepo(this.path.value(), this.profile, this.config.saved);
    if (!repo) { this.error = "Enter owner/repository or add the server in Git accounts."; cx.notify(); return; }
    const match = this.remotes.find(r => r.profile.site === repo.profile.site &&
      r.owner === repo.owner && r.repo === repo.repo);
    this.task(cx, "Connecting…", () => this.openRepo(match ?? repo));
  }

  snapshot() {
    this.saveDraft();
    const { repo, info, list, pr, discussion, page, filter, mode, updatedAt, branches, branch, branchPage, query } = this;
    return { repo, info, list, pr, discussion, page, filter, mode, updatedAt, branches, branch, branchPage, query,
      viewedAt: this.viewedAt, pullPages: new Map(this.pullPages),
      restoredOnly: this.restoredOnly, needsInfo: this.needsInfo, cards: this.cards, drafts: new Map(this.drafts), pending: new Map(this.pending) };
  }

  async openRepo(repo, cached = remembered(this.context, repo), fromEditor = false) {
    this.choose(repo);
    if (this.opening) this.cx.notify();
    const token = await credential(repo.profile);
    if (this.closed) return;
    if (!token) {
      this.accounts(repo.profile);
      this.notice = "Add a token for " + this.path.value() + " to start reviewing.";
      return;
    }
    const request = reviewProvider(this.context, repo, token);
    const { drafts, pending } = cached ?? {};
    if (!fromEditor && cached?.mode === "pulls" && cached.filter !== "open") {
      const pages = new Map(cached.pullPages);
      const open = pages.get("open/1") ?? [...pages.values()].find(page => page.filter === "open");
      if (open) pages.delete(pageKey("open", open.page));
      cached = open && { ...cached, ...open, pullPages: pages, discussion: null,
        pr: open.list.items.find(item => item.number === open.number) ?? open.list.items[0] };
    }
    if (!fromEditor && repo.profile.slot) {
      const saved = await savedPage(repo);
      if (this.closed) return;
      if (saved && (saved.mode === "branches" || saved.filter === "open") && (!cached || selectedAt(saved) > selectedAt(cached)))
        cached = { ...saved, needsInfo: true, cards: new Map() };
      if (!cached || (cached.needsInfo && !cached.cards.size)) cached = await restorePicker(repo, cached);
      if (this.closed) return;
    }
    if (cached) {
      const { pr, discussion, ...state } = cached;
      Object.assign(this, state, { request, repo, restored: true, section: "discussion",
        pullPages: new Map(state.pullPages),
        drafts: new Map(drafts), pending: new Map(pending) });
      if (this.mode === "branches") {
        this.search.set_value(this.query);
        this.selectBranch(this.branch);
      } else if (pr) {
        if (!this.cards.has(pr.number))
          this.cards.set(pr.number, { pr, discussion, ready: !this.needsInfo });
        this.selectDetails(this.cards.get(pr.number));
        // Opening the picker never refetches missing comments. An explicit
        // Review… from the editor is a request to read the discussion.
        if (fromEditor && !this.discussion) this.readCard();
      }
      return;
    }
    const opening = Promise.all([request.info(), request.pulls("open", 1)]);
    const [info, list] = await opening;
    if (this.closed) return;
    this.checkInfo(info, repo);
    this.repo = repo;
    this.request = request;
    this.drafts = new Map(drafts);
    this.pending = new Map(pending);
    this.setList(list, "open", 1);
  }

  checkInfo(info, repo = this.repo) {
    if (!info?.full_name || info.full_name.toLowerCase() !== (repo.owner + "/" + repo.repo).toLowerCase())
      throw new Error("The server returned a different repository. Check the owner and name.");
    this.info = info;
    this.needsInfo = false;
  }

  disconnect() {
    this.resetPages();
    this.restoredOnly = this.restored = this.needsInfo = false;
    this.updatedAt = null;
    this.request = this.repo = this.info = this.list = this.card = null;
    this.cards = new Map();
    this.clearDiff();
    this.branches = this.branch = this.target = this.action = null;
    this.pending.clear();
    this.drafts.clear();
    for (const f of this.fields.slice(1)) f.set_value("");
    this.error = this.notice = null;
    this.mode = this.accountsOnly ? "accounts" : "connect";
  }

  saveDraft() {
    if (!this.pr) return;
    const text = this.message.value(), key = revision(this.pr);
    if (text) this.drafts.set(key, { text, target: this.target });
    else this.drafts.delete(key);
  }

  async loadPulls(state = "open", page = 1, number) {
    this.setList(await this.request.pulls(state, page), state, page, number);
  }

  resetPages() {
    this.pullPages = new Map();
    this.pageLoads = new Set();
    this.wantedPage = this.viewedAt = null;
  }

  cachePage(key, data) {
    this.pullPages.delete(key);
    this.pullPages.set(key, data);
    if (this.pullPages.size > 8) this.pullPages.delete(this.pullPages.keys().next().value);
  }

  // A page owns its selection and cards. A discussion that is still loading
  // can finish in the background without changing the visible request.
  visitPage(key, data) {
    this.wantedPage = null;
    this.pullPages.delete(key);
    const { list, filter, page, cards, updatedAt, restored } = this;
    this.cachePage(pageKey(filter, page), { list, filter, page, cards, updatedAt, restored, number: this.pr?.number });
    this.viewedAt = Date.now();
    this.error = this.notice = null;
    this.displayPage(data);
    if (!this.restoredOnly) remember(this.context, this.snapshot());
  }

  // Keep the current list usable during the first read. Repeated clicks
  // share a request and only the most recent navigation may change tabs.
  browsePage(cx, filter, page) {
    const key = pageKey(filter, page);
    const { request, pageLoads } = this;
    this.wantedPage = this.loadingDiff = null;
    if (this.filter === filter && this.page === page) return;
    const cached = this.pullPages.get(key);
    if (cached) return this.visitPage(key, cached);
    this.error = this.notice = null;
    this.wantedPage = key;
    if (pageLoads.has(key)) return;
    pageLoads.add(key);
    const valid = () => !this.closed && this.request === request && this.pageLoads === pageLoads &&
      this.change === shared("git-accounts.changed");
    cx.spawn(async cx => {
      try {
        const list = await request.pulls(filter, page);
        if (!valid()) return;
        const data = { list, filter, page, updatedAt: Date.now(), cards: new Map() };
        if (this.wantedPage === key && this.mode === "pulls" && !this.busy) {
          this.visitPage(key, data);
          cx.notify();
          await this.keepPage();
        } else this.cachePage(key, data);
      } catch (error) {
        if (valid() && this.wantedPage === key) {
          this.wantedPage = null;
          this.error = format(error);
          cx.notify();
        }
      } finally {
        pageLoads.delete(key);
      }
    });
  }

  setList(result, state, page, number) {
    if (this.closed) return;
    this.resetPages();
    this.displayPage({ list: result, filter: state, page, number, cards: new Map(), updatedAt: Date.now() });
  }

  displayPage({ list, filter, page, number, cards, updatedAt, restored = false }) {
    this.saveDraft();
    Object.assign(this, { list, filter, page, cards, updatedAt, restored });
    this.mode = "pulls";
    this.restoredOnly = false;
    this.card = this.action = this.fileList = null;
    // Closed and Merged are archives. A tab click requests just the list.
    const item = number ? list.items.find(p => p.number === number) ?? { number } :
      filter === "open" ? list.items[0] : null;
    if (item) this.selectPull(item);
    else {
      this.clearDiff();
      this.message.set_value("");
      this.target = null;
    }
  }

  get pr() { return this.card?.pr; }
  get discussion() { return this.card?.discussion; }
  get canCompare() {
    return !!(this.repo?.remote && this.context?.cwd && this.pr?.base?.sha && this.pr?.head?.sha);
  }
  get canOpenFiles() { return !!this.card && (this.canCompare || this.card.ready || !this.reading); }
  get reading() { return !!this.loads.get(this.card)?.pending; }
  get loadError() {
    const job = this.loads.get(this.card);
    return !job?.pending && job?.error;
  }

  selectPull(item) {
    const { number } = item;
    if (this.pr?.number === number) return;
    this.error = null;
    if (!this.busy) this.notice = null;
    if (!this.cards.has(number))
      this.cards.set(number, { pr: item, ready: completeSummary(this.profile.kind, item) });
    this.selectDetails(this.cards.get(number));
    // Restored rows with both commit IDs can go straight to the editor.
    // Discussion is a separate, explicit read on these saved pages.
    if (!this.restored || !this.canCompare) this.readCard();
    this.prepareDiff();
  }

  selectDetails(card) {
    this.saveDraft();
    this.card = card;
    this.clearDiff();
    this.selectSection("discussion");
    this.restoreDraft(card.pr);
  }

  clearDiff() {
    this.loadingDiff = this.previewJob = null;
    this.fileList = this.fileTree = this.fullDiff = this.diffFile = this.rows = null;
    this.comparison = this.diffSpec = this.commitLog = null;
  }

  selectSection(section) {
    this.loadingDiff = null;
    this.action = null;
    this.compareMenu = false;
    this.section = section;
    if (section !== "files") this.fileFilter.blur();
    if (section === "commits" || section === "merge" || this.historical) this.message.blur();
  }

  // A read belongs to its own card, never to whichever row happens to
  // be selected when the response arrives. Keep tasks out of snapshots.
  readCard() {
    const { request, card, cards, pageLoads } = this;
    if (!card || (card.ready && card.discussion) || this.loads.get(card)?.pending) return;
    const job = { pending: true };
    this.loads.set(card, job);
    const valid = () => !this.closed && this.request === request && this.pageLoads === pageLoads &&
      cards.get(card.pr.number) === card && this.loads.get(card) === job && this.change === shared("git-accounts.changed");
    this.cx.spawn(async cx => {
      const { pr } = card;
      const read = async (load, apply) => {
        try {
          const result = await load();
          if (valid()) apply(result);
        } catch (error) {
          if (valid()) job.error = format(error);
        }
        if (valid() && this.card === card) cx.notify();
      };
      await Promise.all([
        !card.ready && read(() => request.pull(pr.number), detail => {
          checkDetails(pr, detail);
          const changed = revision(pr) !== revision(detail);
          const active = this.card === card;
          if (active && changed) this.saveDraft();
          card.pr = detail;
          card.ready = true;
          if (active && changed) this.restoreDraft(detail);
        }),
        !card.discussion && read(() => request.thread(pr, 1), discussion => { card.discussion = discussion; }),
      ]);
      job.pending = false;
      if (valid() && this.card === card) {
        // Details can supply missing head IDs, and a discussion can include
        // updates from before this picker first saw the request.
        if (!this.restoredOnly) remember(this.context, this.snapshot());
        this.prepareDiff();
        cx.notify();
      }
    });
  }

  restoreDraft(pr) {
    const draft = this.drafts.get(revision(pr));
    this.message.set_value(draft?.text ?? "");
    this.target = draft?.target ?? null;
  }

  async loadDetails() {
    if (this.card.ready) return;
    const pr = await this.request.pull(this.pr.number);
    checkDetails(this.pr, pr);
    const card = { pr, ready: true };
    this.cards.set(pr.number, card);
    this.selectDetails(card);
  }

  openFiles(cx, full = false) {
    if (!this.canOpenFiles) return;
    const spec = this.section === "files" ? this.diffSpec : null;
    if (!canOpenEditor(this.context)) return this.openDiff(cx, spec);
    this.task(cx, "Loading diff…", async () => {
      if (!spec && !this.canCompare) await this.loadDetails();
      const state = this.snapshot();
      const path = this.section === "files" ? this.fileList?.items[this.fileIndex]?.filename : undefined;
      await showInChanges(this.context, state, this.request, full, spec, { path, firstPage: this.fullDiff });
      state.discussion = this.discussion;
      await this.keepPage();
      if (this.overlay) closeOverlay(this.overlay);
    });
  }

  get updates() {
    return reviewUpdates(this.context, this.repo, this.pr, this.discussion);
  }

  // The tab and the dropdown share one lazy read. A late result
  // belongs to the old log and cannot replace another request's commits.
  readCommits(cx) {
    if (this.commitLog && !this.commitLog.error) return;
    const log = this.commitLog = { page: 1 };
    const { context, repo, pr } = this;
    cx.spawn(async cx => {
      try { log.rows = await reviewCommits(context, repo, pr); }
      catch (error) { log.error = format(error); }
      if (!this.closed && this.commitLog === log) cx.notify();
    });
  }

  // Let rapid navigation settle before doing local work. No remote calls
  // or worktree changes are allowed on this path.
  prepareDiff() {
    const { card, request } = this;
    if (!request?.prepareDiff || !card || !this.canCompare || this.section !== "discussion") return;
    const job = this.previewJob = {};
    this.cx.spawn(async cx => {
      await cx.sleep(120);
      if (this.closed || this.previewJob !== job || this.card !== card || this.request !== request ||
          this.section !== "discussion" || this.loadingDiff || this.change !== shared("git-accounts.changed")) return;
      try { await request.prepareDiff(card.pr, card.discussion); }
      catch { /* A click can retry with the provider and report errors. */ }
    });
  }

  openDiff(cx, spec = null, page = 1) {
    this.compareMenu = false;
    if (!spec && !this.canCompare && !this.card.ready) {
      this.task(cx, "Loading request…", async () => {
        await this.loadDetails();
        await this.showFiles(page, spec);
      });
      return;
    }
    const { request } = this, key = revision(this.pr);
    const job = this.loadingDiff = {};
    this.error = this.notice = null;
    const current = () => !this.closed && this.request === request && this.loadingDiff === job &&
      this.change === shared("git-accounts.changed") && this.pr && revision(this.pr) === key;
    cx.spawn(async cx => {
      try { if (current()) await this.showFiles(page, spec, current); }
      catch (error) { if (current()) this.error = format(error); }
      finally {
        if (this.loadingDiff === job) this.loadingDiff = null;
        if (!this.closed) cx.notify();
      }
    });
  }

  async showFiles(page = 1, spec = null, current = () => !this.closed) {
    if (spec) {
      const { files, comparison } = await comparisonFiles(this.context, this.repo, this.pr, spec, this.discussion);
      if (!current()) return;
      this.fileList = { items: files, hasMore: false };
      this.comparison = { ...comparison,
        additions: files.reduce((total, file) => total + (file.additions ?? 0), 0),
        deletions: files.reduce((total, file) => total + (file.deletions ?? 0), 0) };
    } else {
      // Reuse the first page when switching back from a commit or update.
      const list = (page === 1 && this.fullDiff) || await this.request.files(this.pr, page, this.context);
      if (!current()) return;
      this.fileList = list;
      if (page === 1) this.fullDiff = this.fileList;
      this.comparison = null;
    }
    this.diffSpec = spec;
    this.fileFilter.set_value("");
    this.fileTree = null;
    this.filePage = page;
    this.fileIndex = this.linePage = 0;
    this.selectSection("files");
  }

  get historical() { return this.section === "files" && !!this.diffSpec; }

  anchor(target) {
    if (this.historical) return;
    if (target && this.batch && this.message.value().trim()) {
      this.error = "Add or clear your draft before choosing another line or reply.";
      this.message.focus();
      return;
    }
    this.target = target;
    this.action = null;
    this.message.focus();
  }

  get batch() {
    return this.pr && pendingReview(this.context, this.repo, this.pr);
  }

  reviewAction(action) {
    this.error = this.notice = null;
    try { action(); } catch (error) { this.error = format(error); }
  }

  beginReview(cx, pr) {
    if (this.busy || this.pr !== pr || this.batch || this.outdated || this.historical) return;
    const begin = () => {
      if (this.closed || this.change !== shared("git-accounts.changed")) return;
      const batch = startReview(this.context, this.repo, this.pr);
      this.action = null;
      if (this.section === "merge") this.section = "discussion";
      if (this.message.value().trim()) this.queueComment(batch, this.target);
    };
    if (this.canCompare || this.card.ready) return this.reviewAction(begin);
    this.task(cx, "Loading request…", async () => { await this.loadDetails(); begin(); });
  }

  queueComment(batch, target) {
    if (!batch || this.batch !== batch || this.target !== target || this.outdated || this.historical) return;
    this.reviewAction(() => {
      batch.add(this.message.value(), target);
      this.drafts.delete(revision(this.pr));
      this.message.set_value("");
      this.target = this.action = null;
    });
  }

  send(cx, event) {
    if (this.batch || this.historical) return;
    if (!this.card?.ready && !(this.section === "files" && this.canCompare)) return;
    const { pr, target, request } = this, body = this.message.value();
    if (event && (target || event !== this.action)) return;
    this.writeVersion++;
    this.task(cx, event ? "Submitting review…" : "Posting comment…", async () => {
      const result = event ? await request.submitReview(pr, event, body, this.pending) :
        await request.comment(pr, body, target);
      this.notice = event ? (event === "APPROVED" ? "Approved" : "Changes requested") : "Comment posted";
      this.notice += " on #" + pr.number + (target?.line ? " · " + target.path + " · " + target.line : "");
      if (event && result?.message) this.notice = result.message;
      this.drafts.delete(revision(pr));
      this.target = this.action = null;
      if (this.message.value() === body) this.message.set_value("");
      this.loads.delete(this.card);
      this.card.discussion = null;
      try { this.card.discussion = await request.thread(pr, 1); }
      catch (error) {
        this.loads.set(this.card, { error: format(error) });
        throw error;
      }
    });
  }

  showMerge(cx) {
    if (!this.card || (!this.card.ready && this.reading)) return;
    this.task(cx, "Checking the target branch…", async () => {
      const [, info] = await Promise.all([this.loadDetails(), this.needsInfo && this.request.info()]);
      if (this.needsInfo) this.checkInfo(info);
      this.selectSection("merge");
      this.mergeReason = null;
      try {
        this.mergeReason = await this.request.mergeReason(this.pr, this.info);
      }
      catch (error) { this.mergeReason = format(error); }
    });
  }

  pushMerge(cx) {
    if (this.action !== "merge" || this.mergeReason) return;
    const { request, pr, transport } = this;
    this.writeVersion++;
    this.task(cx, "Merging into " + pr.base.ref + "…", async () => {
      const result = await request.merge(pr, transport);
      this.resetPages();
      this.action = null;
      this.notice = result.message || (result.merged ? "Merged #" + pr.number + " into " + pr.base.ref + "." :
        "Check the merge status on the server before retrying.");
      const [latest, discussion] = await Promise.all([request.pull(pr.number), request.thread(pr, 1)]);
      this.cards.set(pr.number, { pr: latest, discussion, ready: true });
      this.selectDetails(this.cards.get(pr.number));
    });
  }

  async loadBranches(page = 1, query = "", selected = null) {
    const result = await this.request.listBranches(page, query);
    this.saveDraft();
    this.card = this.action = null;
    this.mode = "branches";
    this.restoredOnly = this.restored = false;
    this.branches = result;
    this.query = query;
    this.branchPage = page;
    this.updatedAt = Date.now();
    this.search.set_value(query);
    this.selectBranch(result.items.find(b => b.name === selected) ?? result.items[0]);
  }

  selectBranch(branch) {
    this.branch = branch;
    this.action = null;
    this.name.set_value("");
    this.confirm.set_value("");
    this.title.set_value("");
    this.base.set_value(this.info.default_branch ?? "");
  }

  searchBranches(cx) {
    const query = this.search.value().trim();
    this.task(cx, "Finding branches…", () => this.loadBranches(1, query));
  }

  changeBranch(cx, action) {
    if (this.action !== action || !this.branch) return;
    const { branch, request } = this;
    const name = this.name.value(), base = this.base.value().trim(), title = this.title.value().trim();
    this.writeVersion++;
    this.task(cx, "Updating remote…", async () => {
      if (this.needsInfo && action !== "delete") {
        const current = await request.getBranch(branch.name);
        if (current?.name !== branch.name || !branch.commit?.sha || current.commit?.sha !== branch.commit.sha)
          throw new Error("The branch changed. Refresh the list before continuing.");
      }
      if (action === "delete") {
        if (this.confirm.value() !== branch.name) throw new Error("Enter the exact branch name.");
        await request.deleteBranch(branch);
        this.resetPages();
        this.notice = "Deleted " + branch.name + " on the server.";
        this.branch = this.action = null;
        await this.loadBranches(1, this.query);
      } else if (action === "create") {
        await request.createBranch(name, branch);
        this.resetPages();
        this.notice = "Created " + name + " from " + branch.commit.sha.slice(0, 8) + ".";
        this.action = null;
        await this.loadBranches(1, name, name);
      } else if (action === "pull") {
        if (!title || !base || base === branch.name) throw new Error("Enter a title and a different target branch.");
        const created = await request.createPull(branch.name, base, title);
        this.resetPages();
        this.notice = "Request created.";
        this.action = null;
        await this.loadPulls("open", 1, created?.number);
      }
    });
  }

  commentCount(item) {
    return publishedCount(this.repo, this.cards.get(item.number)?.pr ?? item);
  }

  // Refresh runs on the rail. Keep the picker interactive while other
  // repositories are still queued, including after our page is ready.
  refresh(clickCx) {
    if (this.busy || this.refreshing || refreshStatus()) return;
    if (this.change !== shared("git-accounts.changed")) {
      this.error = "Git accounts changed. Reopen Git reviews.";
      return;
    }
    const { request, change, writeVersion, mode, list, branches, context, drafts, pending } = this;
    const state = this.info ? this.snapshot() : null;
    if (state && !state.restoredOnly) remember(context, state);
    const before = originKey(this.rawRemotes);
    const current = () => !this.closed && this.request === request && this.mode === mode &&
      this.writeVersion === writeVersion && this.change === change && change === shared("git-accounts.changed");
    const typing = key => drafts.get(key)?.text || pending.has(key) ||
      (!this.closed && request === this.request && this.pr && revision(this.pr) === key &&
        (this.message.value() || (this.busy && this.writeVersion !== writeVersion)));
    let applied = false;
    // A click context expires when its handler returns. Use the context
    // of the task delivering the page, including deferred delivery.
    const receive = (cx, data) => {
      if (applied || !current() || this.branches !== branches) return;
      // A foreground operation (for example, opening the diff) owns the
      // current card until it finishes. Recheck its identity afterwards.
      if (this.busy) {
        this.pendingPage = taskCx => receive(taskCx, data);
        return;
      }
      const snapshot = cachedOrigin(context);
      const origin = snapshot && this.setOrigin(snapshot);
      if (!state || (snapshot && state.repo.remote === "origin" && before !== originKey(this.rawRemotes))) {
        if (state) { this.disconnect(); this.path.set_value(""); }
        if (!data) return;
        if (origin) this.task(cx, "Connecting…", () => this.openRepo(origin));
        else this.notice = "No supported origin found.";
        return;
      }
      if (!data) return;
      if (this.list !== list || (this.mode === "pulls" && this.filter !== "open")) {
        // Keep an explicitly opened archive on screen. Keep the newly refreshed page for the return trip.
        if (this.mode === "pulls" && (this.filter !== data.filter || this.page !== data.page)) {
          for (const [key, page] of data.pullPages) this.cachePage(key, page);
          const key = pageKey(data.filter, data.page);
          const number = this.pullPages.get(key)?.number;
          this.cachePage(key, { list: data.list, filter: data.filter, page: data.page,
            cards: new Map(data.cards), updatedAt: data.updatedAt,
            number: data.list.items.find(item => item.number === number)?.number });
        }
        applied = true;
        return;
      }
      this.acceptPage(cx, data);
      applied = true;
      cx.notify();
    };
    this.error = this.notice = null;
    this.refreshing = true;
    clickCx.notify();
    clickCx.spawn(async cx => {
      try {
        const data = await refreshAll(state, request, context, typing, page => receive(cx, page));
        if (!current()) return;
        receive(cx, data);
        if (data.warning) this.error ??= data.warning;
        else if (applied && !this.notice) this.notice = data.total === 1 ? "Updated 1 repository." :
          "Updated " + data.total + " repositories.";
        if (data.advanced) this.notice = [this.notice, "Fast-forwarded " + data.advanced +
          (data.advanced === 1 ? " worktree." : " worktrees.")].filter(Boolean).join(" ");
      } catch (error) {
        if (current()) {
          // Git discovery can succeed even when reading the old API page
          // fails. Never leave its actions connected to a changed origin.
          receive(cx, null);
          this.error ??= format(error);
        }
      } finally {
        this.refreshing = false;
        if (!this.closed) cx.notify();
      }
    });
  }

  acceptPage(cx, data) {
    const { info, list, page, filter, updatedAt, cards } = data;
    const { pr, section, wantedPage } = this;
    // A Closed click issued during Refresh has its own in-flight request.
    // Keep that read alive across delivery of the new Open list.
    this.viewedAt = null;
    this.pullPages = new Map(data.pullPages);
    Object.assign(this, { info, list, page, filter, updatedAt, cards: new Map(cards) });
    this.restoredOnly = this.restored = this.needsInfo = false;
    if (this.mode === "branches") {
      this.branches = data.branches;
      const selected = this.branches.items.find(b => b.name === this.branch?.name);
      if (selected && selected.commit?.sha === this.branch.commit?.sha) this.branch = selected;
      else this.selectBranch(selected ?? data.branch);
      return;
    }
    if (wantedPage) {
      const [kind, index] = wantedPage.split("/");
      this.browsePage(cx, kind, Number(index));
      if (this.list !== list) return;
    }
    // Use the selection at delivery time. An unchanged revision can keep
    // the open diff, scroll position, comment target and composer intact.
    if (pr && !this.cards.has(pr.number) && !list.items.some(item => item.number === pr.number)) {
      // The selected request left Open. Preserve its draft, but never fetch
      // it by number or carry its comparison into another request.
      this.saveDraft();
      this.card = null;
      this.clearDiff();
      this.message.set_value("");
      this.target = null;
      this.selectSection("discussion");
      if (data.pr) this.selectDetails(this.cards.get(data.pr.number) ?? { pr: data.pr, ready: false });
      return;
    }
    const selected = pr ?? data.pr;
    if (!selected) return;
    const card = this.cards.get(selected.number);
    if (pr && !card) {
      this.cards.set(pr.number, this.card);
      return;
    }
    if (pr && revision(pr) === revision(card.pr)) {
      this.card = card;
      this.prepareDiff();
      if (section === "merge" || pr.state !== card.pr.state) this.selectSection("discussion");
      if (section === "commits" && this.commitLog?.error) this.readCommits(cx);
      return;
    }
    this.selectDetails(card ?? { pr: selected, ready: false });
    if (section === "discussion") this.prepareDiff();
    if (section === "files") this.openDiff(cx);
    else if (section === "commits") {
      this.selectSection("commits");
      this.readCommits(cx);
    }
  }

  render(cx) {
    if (this.rail) return this.rail.render(cx);
    const panel = new Panel(this, theme(), cx);
    if (this.commentKey) return panel.commentPreview();
    if (this.batchId) return panel.finishReview();
    this.inEditor = canOpenEditor(this.context);
    this.syncStatus = refreshStatus();
    this.outdated = this.config && this.change !== shared("git-accounts.changed");
    return panel.render();
  }
}
