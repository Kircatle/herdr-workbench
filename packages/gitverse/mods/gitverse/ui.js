import { div, svg } from "gpui-kit";
import { h_flex, v_flex, v_virtual_list, Input, Popover, Scrollbar, Textarea } from "gpui-base";
import { closeOverlay, run, settings } from "herdr";
import { defaultApi, services, webUrl } from "./hosts.js";
import { openAccounts } from "./rail.js";
import { formatTimestamp } from "./origins.js";
import { diffRows } from "./review.js";
import { prepareMedia, reviewBody } from "./review-markdown.js";
import { DiffScroll } from "./diff-scroll.js";
import { highlightDiff } from "./diff-syntax.js";
import { sourceColors } from "./syntax.js";
import { sinceReview } from "./gitverse-timeline.js";
import { canDeleteBranch } from "./branches.js";

const row = (gap = 8) => h_flex().items_center().flex_none().min_w(0).gap(gap);
const column = () => v_flex().min_w(0).min_h(0).flex_1();
const fill = () => div().flex_1();
const line = text => div().flex_1().min_w(0).truncate().child(String(text ?? ""));
const text = (value, color, size = 13) => div().text_size(size).text_color(color).child(String(value ?? ""));
const date = value => String(value ?? "").slice(0, 10);
const short = value => String(value ?? "").slice(0, 8);
const range = update => short(update.from) + " → " + short(update.to);
const timestamp = iso => iso ? formatTimestamp(Date.parse(iso)) : "";
const updateSpec = ({ from, to }) => ({ kind: "update", from, to });
const countLabel = (n, word) => n + " " + word + (n === 1 ? "" : "s");
const author = item => item.user?.login ?? item.user?.name ?? "Unknown";
const status = pr => pr.merged ? "Merged" : pr.state === "closed" ? "Closed" : pr.draft ? "Draft" : "Open";
const label = pr => (pr.head?.label || pr.head?.ref || "…") + "  →  " + (pr.base?.ref || "…");
const scroll = id => column().id(id).overflow_y_scrollbar();
const icon = (name, size) => svg("mods/workspace-chrome/" + name + ".svg").size(size).flex_none();
const perPage = 150;

const numberWidth = 43, markerWidth = 18, signWidth = 14;
const gutterWidth = 6 + 2 * numberWidth + markerWidth + signWidth;

function patchText(cell, r, colors) {
  cell.whitespace_nowrap().text_size(12.5).pr(20);
  if (!r.line) return cell.child(r.text);
  if (!r.runs) return cell.child(r.text.slice(1).replace(/\t/g, "    "));
  return cell.children(r.runs.map(([value, kind]) =>
    div().flex_none().text_color(colors[kind] ?? colors.foreground).child(value)));
}

// Group only the paths in the comparison. Keep the original file indices
// when siblings are interleaved, filtered, renamed or collapsed.
function fileGroups(items, query) {
  const folders = new Map();
  items.forEach((file, index) => {
    const path = file.filename;
    if (query && !path.toLowerCase().includes(query) && !file.previous_filename?.toLowerCase().includes(query)) return;
    const split = path.lastIndexOf("/"), dir = path.slice(0, split + 1);
    if (!folders.has(dir)) folders.set(dir, { key: "folder-" + index, dir, files: [], open: true });
    folders.get(dir).files.push({ key: "file-" + index, index, file, dir, name: path.slice(split + 1) });
  });
  return { items, query, folders: [...folders.values()] };
}

export class Panel {
  constructor(model, theme, cx) {
    this.m = model;
    this.t = theme;
    this.cx = cx;
  }

  button(id, title, click, style = "", disabled = false) {
    const { t, m } = this;
    const active = style === "selected", primary = style === "primary", danger = style === "danger";
    const off = disabled || m.busy;
    return row(5).id("gv-" + id).rounded(6).h(29).px(10).justify_center().text_size(12.5).font_medium()
      .text_color(primary ? t.solid_foreground : danger ? t.ansi1 : active ? t.accent : t.foreground)
      .when(active || primary || style === "normal", el => el.bg(primary ? t.solid : active ? t.selected : t.raised))
      .when(!!off, el => el.opacity(0.5))
      .when(!off, el => el.cursor_pointer().hover(s => primary ? s.opacity(0.82) : s.bg(t.hover))
        .on_click((_, cx) => { if (m.busy) return; click(cx); cx.notify(); }))
      .child(title);
  }

  input(state) {
    const t = this.t;
    return Input.new(state).min_w(0).flex_1().h(33).px(10).rounded(6).bg(t.background)
      .border_1().border_color(t.input).text_color(t.foreground).text_size(13);
  }

  selectable(id, active, click) {
    const { t, m } = this;
    return v_flex().flex_none().min_w(0).id(id).rounded(7).px(11).py(10).gap(5)
      .when(active, el => el.bg(t.selected))
      .when(!m.busy, el => el.cursor_pointer().hover(s => s.bg(t.hover))
        .on_click((_, cx) => { if (!m.busy) { click(cx); cx.notify(); } }));
  }

  note(message) {
    return column().justify_center().items_center().p(16).child(text(message, this.t.muted));
  }

  page(id, page, hasMore, go) {
    return row(5).justify_center().when(page > 1 || hasMore, el => el.py(6)
      .child(this.button(id + "-back", "‹", cx => go(cx, page - 1), "normal", page < 2))
      .child(text("Page " + page, this.t.muted, 12))
      .child(this.button(id + "-next", "›", cx => go(cx, page + 1), "normal", !hasMore)));
  }

  header() {
    const { m, t } = this;
    const pulls = m.mode === "pulls", accounts = m.mode === "accounts";
    const service = m.info && services[m.repo.profile.kind];
    return row(6).flex_wrap().px(14).py(11).bg(t.chrome).border_b_1().border_color(t.border)
      .child(svg("mods/gitverse/pull.svg").size(21).text_color(t.accent))
      .child(text(accounts ? "Git accounts" : service?.name ?? "Git reviews", t.foreground, 16).font_semibold())
      .when(!!m.info && !m.outdated, el => el
        .child(line(m.info.full_name).text_color(t.muted).ml(6).tooltip(m.profile.site + " · " + m.info.full_name))
        .child(this.button("switch", "Change…", () => m.disconnect()))
        .child(this.button("pulls", m.profile.kind === "gitlab" ? "Merge requests" : "Pull requests",
          cx => { if (!pulls) m.task(cx, "Loading requests…", () => m.loadPulls()); }, pulls ? "selected" : ""))
        .child(this.button("branches", "Branches", cx => m.task(cx, "Loading branches…", () => m.loadBranches()),
          pulls ? "" : "selected")))
      .when(!m.info || !!m.outdated, el => el.child(fill()))
      .when(!accounts && !m.outdated, el => el.child(this.button("accounts", "Accounts…",
        () => m.info ? openAccounts() : m.accounts(m.profile))))
      .when(accounts && !m.accountsOnly, el => el.child(this.button("back", "‹  Repositories", () => m.disconnect())))
      .when(!!m.sidebar, el => el.child(this.button("settings", "Settings ↗", () => run("app.settings", { section: "look" }))))
      .when(!!m.overlay, el => el.child(this.button("close", "×", () => closeOverlay(m.overlay))));
  }

  syncBar() {
    const { m, t } = this;
    const age = Math.max(0, Math.floor((Date.now() - m.updatedAt) / 60000));
    const elapsed = age < 1 ? "just now" : age < 60 ? age + " min ago" :
      age < 1440 ? Math.floor(age / 60) + " h ago" : Math.floor(age / 1440) + " d ago";
    return row(8).px(16).py(4).flex_wrap().border_b_1().border_color(t.border)
      .when(!!m.context?.cwd, el => el
        .child(text(m.fetchedAt ? "Last fetch" : "Origin checked", t.muted, 12).tooltip(m.context.cwd))
        .child(text(formatTimestamp(m.fetchedAt ?? m.originAt), t.accent, 12).font_medium()))
      .child(fill())
      .when(!!m.info, el => el
        .child(text(m.restored ? "Saved list" : m.mode === "branches" ? "Branches updated" : "Requests updated", t.muted, 12))
        .child(text(formatTimestamp(m.updatedAt) + (m.restored ? " · " + elapsed : ""),
          m.restored && age >= 60 ? t.ansi3 : t.accent, 12).font_medium()))
      .when(!!m.info || !!m.context?.cwd, el => el
        .child(this.button("refresh", "Refresh", cx => m.refresh(cx), "normal", !!m.syncStatus || !!m.refreshing)
          .tooltip("Fetch connected origins, refresh open requests and fast-forward clean PR worktrees")));
  }

  connection() {
    const { m, t } = this;
    const origin = m.rawRemotes?.find(r => r.remote === "origin");
    return scroll("connect").items_center().p(28)
      .child(v_flex().flex_none().w_full().max_w(580).gap(12).py(16)
        .child(text("Open a repository", t.foreground, 21).font_semibold())
        .when(!m.remotes.some(r => r.remote === "origin") && !m.busy, el => el
          .child(text(origin?.host ? "Add " + origin.host + " in Git accounts to recognize this origin." :
            "No supported origin found. Choose a server and enter the repository path.", t.muted)))
        .when(m.remotes.length > 0, el => el.child(row().flex_wrap().children(m.remotes.map((r, i) =>
          this.button("remote-" + i, r.remote + " · " + r.owner + "/" + r.repo, () => m.choose(r), "normal")))))
        .child(text("Server", t.foreground).font_medium().mt(9))
        .child(row().flex_wrap().children(m.profiles.map((p, i) => this.button("host-" + i, p.site.slice(8),
          () => { m.profile = p; }, p.site === m.profile.site ? "selected" : "normal"))))
        .child(text("Repository", t.foreground).font_medium().mt(9))
        .child(row().child(this.input(m.path)))
        .child(row().mt(10).child(this.button("connect", "Open on " + services[m.profile.kind].name,
          cx => m.connect(cx), "primary", !m.path.value().trim() || !m.config))
          .child(this.button("add-host", "Add server…", () => m.accounts({ kind: "server" })))));
  }

  accounts() {
    const { m, t } = this, saved = m.config?.saved ?? [];
    const field = (title, state) => v_flex().flex_none().gap(5)
      .child(text(title, t.foreground, 12.5).font_medium()).child(row().child(this.input(state)));
    const service = services[m.kind];
    const site = m.site.value().trim().replace(/\/+$/, "");
    const api = site ? defaultApi(m.kind, site) : "";
    const cloud = m.kind === "bitbucket", dc = m.kind === "server";
    const kinds = Object.keys(services);
    return scroll("git-accounts").items_center().p(m.sidebar ? 14 : 22)
      .child(v_flex().flex_none().w_full().max_w(580).gap(12)
        .child(text("All workspaces", t.foreground, 17).font_semibold())
        .child(text("Herdr matches each project’s origin to a server. Tokens stay in private, unencrypted files in this local profile.", t.muted))
        .when(saved.length > 0, el => el
          .children(saved.map((p, i) => this.selectable("saved-" + i, p.slot === m.editing?.slot, () => m.edit(p))
            .child(row().child(text(services[p.kind].mark, t.accent, 12).font_semibold())
              .child(line(p.site.slice(8)).font_medium()).child(text("Edit", t.muted, 12)))))
          .child(row().child(this.button("add", "+ Add server", () => m.edit({ kind: "server" }), "normal"))))
        .child(row().pt(10).border_t_1().border_color(t.border)
          .child(text(m.editing ? "Edit server" : "Add server", t.foreground, 15).font_semibold()))
        .child(row(5).flex_wrap().children(kinds.map(kind =>
          this.button("kind-" + kind, services[kind].name, () => {
            if (m.kind !== kind) m.edit({ kind, site: services[kind].site });
          }, kind === m.kind ? "selected" : "normal"))))
        .when(!cloud, el => el.child(field("Server URL", m.site)))
        .when(cloud, el => el.child(text(service.site, t.muted)))
        .child(field("API root · optional", m.api))
        .when(!m.api.value().trim() && !!api, el => el.child(text("Default   " + api, t.muted, 12)))
        .child(field("SSH host or alias · optional", m.ssh))
        .when(dc || cloud, el => el.child(field(dc ? "User slug for approvals" :
          "Atlassian email for API tokens · blank for access tokens", m.username)))
        .child(field(m.editing ? "Access token · leave blank to keep" : "Access token", m.token))
        .when(!m.removing, el => el.child(row().flex_wrap()
          .child(this.button("save-account", "Save account", cx => m.save(cx), "primary",
            !site || !m.config || (!m.editing && !m.token.value().trim())))
          .when(!!m.editing, el => el.child(this.button("remove-account", "Remove…", () => m.removing = true, "danger")))))
        .when(m.removing, el => el.child(text("Remove this account and its saved token from Herdr?", t.ansi1))
          .child(row().child(this.button("confirm-remove", "Remove account", cx => m.save(cx, true), "danger"))
            .child(this.button("cancel-remove", "Cancel", () => m.removing = false)))));
  }

  pullList() {
    const { t, m } = this;
    const load = (cx, state, page) => m.browsePage(cx, state, page);
    const items = m.list?.items ?? [];
    return column().bg(t.chrome).p(8).gap(6)
      .child(row(5).px(3).py(3).children((m.profile.kind === "gitlab" ? ["open", "closed", "merged"] : ["open", "closed"]).map(state =>
        this.button(state, state[0].toUpperCase() + state.slice(1), cx => load(cx, state, 1), state === m.filter ? "selected" : ""))))
      .when(!!m.wantedPage, el => el.child(text("Loading " + m.wantedPage.split("/")[0] + " requests…", t.muted, 12)))
      .child(scroll("pulls-" + m.filter + m.page).gap(3).children(items.map(pr => {
        const count = m.commentCount(pr);
        const color = pr.merged ? t.ansi5 : pr.state === "closed" ? t.muted : pr.draft ? t.dim : t.ansi2;
        return this.selectable("pr-" + pr.number, m.pr?.number === pr.number, () => m.selectPull(pr))
          .child(row().child(text("#" + pr.number, color, 12).font_semibold())
            .child(line(author(pr)).text_size(12).text_color(t.muted))
            .child(text(date(pr.updated_at), t.dim, 11)))
          .child(row().child(line(pr.title).font_medium()))
          .child(row().child(line(label(pr)).text_color(t.muted).text_size(12))
            .when(count > 0, el => el.child(text(count + (count === 1 ? " comment" : " comments"), t.accent, 11)
              .tooltip("Published comments and replies on lines of code"))));
      })))
      .child(this.page("prs", m.page ?? 1, m.list?.hasMore, (cx, page) => load(cx, m.filter, page)));
  }

  stats(item) {
    if (item.additions == null && item.deletions == null) return div();
    return row(6).text_size(12)
      .child(div().text_color(this.t.ansi2).child("+" + (item.additions ?? 0)))
      .child(div().text_color(this.t.ansi1).child("−" + (item.deletions ?? 0)));
  }

  commits(compact = false) {
    const { m, t } = this, log = m.commitLog;
    if (!log?.rows?.length) {
      const message = log?.error || (log?.rows ? "No commits to display." : "Reading commits…");
      return row().flex_wrap().p(14).child(text(message, t.muted))
        .when(!!log?.error, el => el.child(this.button("retry-commits", "Retry", cx => m.readCommits(cx), "normal")));
    }
    const pageSize = 60, start = (log.page - 1) * pageSize, count = log.rows.length;
    const font = settings().font_family;
    const header = row(12).px(11).h(32).text_color(t.muted).text_size(12).font_medium()
      .child(div().w(154).child("Author")).child(div().w(80).child("Commit"))
      .child(line("Message")).child(div().w(132).child("Date"));
    return column()
      .when(!compact, el => el.child(header))
      .child(scroll("commits-" + m.pr.number + "-" + log.page).gap(1)
        .children(log.rows.slice(start, start + pageSize).map(commit => {
          const { sha, author, date: at, message } = commit;
          const active = m.diffSpec?.sha === sha;
          const subject = message?.split("\n", 1)[0] || "(no message)";
          const code = text(short(sha), t.accent, 12).font_family(font).w(80).flex_none();
          const item = this.selectable("commit-" + sha, active, cx => m.openDiff(cx, { kind: "commit", sha }))
            .tooltip([sha, message].filter(Boolean).join("\n"));
          if (compact) return item.child(row().child(code).child(line(subject))
            .child(text(date(at), t.muted, 12)));
          return item.child(row(12)
            .child(div().w(154).flex_none().truncate().child(author || "Unknown"))
            .child(code).child(line(subject)).child(text(timestamp(at), t.muted, 12).w(132).flex_none()));
        })))
      .child(this.page("commits", log.page, count > start + pageSize, (_, page) => { log.page = page; }));
  }

  comparisonPicker() {
    const { m, t } = this;
    const trigger = row().id("compare-trigger").h(48).w_full().px(10).rounded(6).bg(t.surface)
      .border_1().border_color(t.input).cursor_pointer().hover(s => s.bg(t.hover))
      .child(column().gap(3).child(row().child(line(m.comparison?.label ?? "All changes").font_medium()))
        .child(row().child(line(m.historical ? "Read-only comparison" : label(m.pr)).text_color(t.muted).text_size(12))))
      .child(icon("chevron-down", 13).text_color(t.muted));
    const open = !!m.compareMenu;
    const picker = Popover.new("gv-compare").anchor("top_left").open(open)
      .on_open_change((value, cx) => {
        if (m.busy) return;
        m.compareMenu = value;
        if (value) {
          m.menuUpdates = false;
          m.readCommits(cx);
        }
        cx.notify();
      }).trigger(trigger);
    if (!open) return picker;
    const updates = m.updates;
    const showUpdates = m.menuUpdates && updates.length > 0;
    const rows = m.commitLog?.rows;
    return picker.content(v_flex().w(460).h(374).p(6).gap(4).rounded(8).bg(t.popover).text_size(13)
      .text_color(t.foreground).border_1().border_color(t.border)
      .child(this.selectable("compare-all", !m.historical, cx => m.openDiff(cx))
        .child(row().child(text("All changes", t.foreground).font_medium()).child(line(label(m.pr)).text_color(t.muted))))
      .child(row().pb(5).border_b_1().border_color(t.border)
        .child(this.button("compare-commits", "Commits" + (rows ? "  " + rows.length : ""),
          () => { m.menuUpdates = false; }, showUpdates ? "" : "selected"))
        .when(!!updates.length, el => el.child(this.button("compare-updates", "Updates  " + updates.length,
          () => { m.menuUpdates = true; }, showUpdates ? "selected" : ""))))
      .child(showUpdates ? scroll("compare-updates").children(updates.map((update, i) =>
        this.selectable("compare-update-" + i, m.diffSpec?.from === update.from && m.diffSpec?.to === update.to,
          cx => m.openDiff(cx, updateSpec(update)))
          .child(row().child(text(range(update), t.accent, 12).font_family(settings().font_family))
            .child(line(update.author)).child(text(timestamp(update.at), t.muted, 12))))) : this.commits(true)));
  }

  fileTree() {
    const { t, m } = this, { items } = m.fileList;
    const query = m.fileFilter.value().trim().toLowerCase();
    if (m.fileTree?.items !== items || m.fileTree.query !== query) m.fileTree = fileGroups(items, query);
    const tree = m.fileTree, rows = [];
    for (const folder of tree.folders) {
      if (folder.dir) rows.push(folder);
      if (folder.open) rows.push(...folder.files);
    }
    if (!rows.length) return this.note("No matching files.");
    const id = "files-" + m.pr.number + "-" + m.filePage + (m.comparison?.label ?? "");
    const render = item => {
      const { dir, file, index, name, open } = item;
      const entry = row(6).h(28).w_full().rounded(5).pr(9).cursor_pointer().hover(s => s.bg(t.hover));
      if (!file) return entry.pl(4).tooltip(dir)
        .child(icon(open ? "chevron-down" : "chevron-right", 12).text_color(t.muted))
        .child(icon("folder", 14).text_color(t.muted)).child(line(dir).text_size(12).font_medium())
        .child(text(item.files.length, t.dim, 11));
      const removed = file.status === "removed" || file.status === "deleted", added = file.status === "added";
      const mark = removed ? "D" : file.status?.[0]?.toUpperCase() ?? "M";
      return entry.pl(dir ? 22 : 5).tooltip(file.filename)
        .when(m.fileIndex === index, el => el.bg(t.selected))
        .child(text(mark, removed ? t.ansi1 : added ? t.ansi2 : t.accent, 11).font_semibold().w(14))
        .child(line(name).when(removed, el => el.line_through())).child(this.stats(file));
    };
    return div().relative().flex_1().min_h(0)
      .child(v_virtual_list(id, rows.length, 28, i => rows[i].key,
        range => rows.slice(range.start, range.end).map(render)).size_full()
        .on_item_click((key, cx) => {
          if (m.busy || m.fileTree !== tree) return;
          const item = rows.find(row => row.key === key);
          if (!item) return;
          if (item.file) { m.fileIndex = item.index; m.linePage = 0; }
          else item.open = !item.open;
          cx.notify();
        }))
      .child(Scrollbar.vertical(id).viewport_from_layout().absolute().inset_0());
  }

  fileList() {
    const { t, m } = this;
    return column().bg(t.chrome).p(8).gap(5)
      .child(row().py(3).child(this.button("back", "‹  Pull requests", () => m.selectSection("discussion"))))
      .child(this.comparisonPicker())
      .when(!!m.fileList.items.length, el => el
        .child(row(4).child(this.input(m.fileFilter)).when(!!m.fileFilter.value(), box => box
          .child(this.button("clear-file-filter", "×", () => m.fileFilter.set_value("")))))
        .when(m.filePage > 1 || m.fileList.hasMore, box => box.child(text("Filtering this page", t.muted, 12)))
        .child(this.fileTree()))
      .child(this.page("files", m.filePage, m.fileList.hasMore,
        (cx, page) => m.openDiff(cx, null, page)));
  }

  discussion() {
    const { t, m } = this, d = m.discussion, updates = m.updates;
    const gitverse = m.repo.profile.kind === "gitverse";
    const reviews = d?.reviews.items ?? [];
    const items = [...reviews, ...(d?.comments ?? [])].sort((a, b) =>
      String(a.submitted_at ?? a.created_at).localeCompare(String(b.submitted_at ?? b.created_at)));
    const describe = state => ({ APPROVED: "Approved", CHANGES_REQUESTED: "Changes requested",
      REQUEST_CHANGES: "Changes requested", PENDING: "Pending", COMMENT: "Reviewed", COMMENTED: "Reviewed" })[state] ?? state;
    const id = "discussion-" + m.pr.number;
    const media = prepareMedia(m, m, [m.pr, ...items], this.cx);
    const card = () => v_flex().flex_none().min_w(0).rounded(8).overflow_hidden()
      .border_1().border_color(t.border).bg(t.surface);
    const header = body => row().flex_wrap().px(13).min_h(36).py(4).bg(t.chrome)
      .when(!!body, el => el.border_b_1().border_color(t.border));
    return scroll(id).px(18).py(14).gap(12)
      .when(!!m.pr.body, el => el.child(card()
        .child(header(true).bg(t.selected)
          .child(text("Description", t.accent).font_semibold()).child(fill())
          .when(!!m.pr.user, bar => bar.child(text(author(m.pr), t.muted, 12))))
        .child(reviewBody(id + "-description", m.pr, t, media).px(14).py(12))))
      .children(updates.map((update, i) => row().py(5).flex_wrap().border_b_1().border_color(t.border)
        .when(!!update.author, el => el.child(text(update.author, t.foreground).font_semibold()))
        .child(text(update.force ? "FORCE PUSH" : "UPDATED", t.ansi5, 11).font_semibold().bg(t.raised).rounded(4).px(6).py(3))
        .when(!!update.added, el => el.child(text(countLabel(update.added, "commit") + " added", t.ansi2, 12)))
        .when(!!update.removed, el => el.child(text(countLabel(update.removed, "commit") + " removed", t.ansi1, 12)))
        .child(text(range(update), t.foreground, 12).font_family(settings().font_family)
          .tooltip(update.from + " → " + update.to))
        .child(fill()).child(text(timestamp(update.at), t.muted, 12))
        .child(this.button("update-" + i, gitverse ? "View changes" : "View diff",
          cx => m.openDiff(cx, updateSpec(update)), "normal"))))
      .when(!!d?.historyError, el => el.child(text(d.historyError, t.muted, 12)))
      .when(!!m.loadError, el => el.child(row().child(line(m.loadError).text_color(t.ansi1).tooltip(m.loadError))
        .child(this.button("retry", "Retry", () => m.readCard(), "normal"))))
      .when(!m.loadError && m.reading && (!d || !m.card.ready), el => el.child(
        text(m.card.ready ? "Loading discussion…" : "Loading request details…", t.muted, 12)))
      .when(!m.loadError && !m.reading && (!d || !m.card.ready), el => el.child(v_flex().gap(10).py(6)
        .child(row().child(text(author(m.pr), t.foreground).font_semibold())
          .child(text(date(m.pr.updated_at), t.muted, 12)))
        .child(row().child(this.button("read-discussion", "Load discussion", () => m.readCard(), "normal"))
          .child(text("Read comments, reply or review this request.", t.muted, 12)))))
      .when(!items.length && !!d && !updates.length, el => el.child(text(m.commentCount(m.pr)
        ? (m.inEditor ? "Open in Files or Changes to read comments on the code." : "No general comments or reviews yet.")
        : "No comments or reviews yet.", t.muted).py(12)))
      .when(items.length > 0, el => el.child(row(12).pt(4)
        .child(text("Comments and reviews", t.foreground, 14).font_semibold())
        .child(fill().h(1).bg(t.border))))
      .children(items.map((entry, i) => {
        const stale = entry.stale || entry.dismissed;
        const since = gitverse && entry.state && sinceReview(m.pr, entry);
        const color = stale ? t.dim : entry.state === "APPROVED" ? t.ansi2 : t.ansi3;
        return card()
          .child(header(entry.body || entry.path || entry.comments_count > 0)
            .child(text(author(entry), t.foreground).font_semibold())
            .when(!!entry.state, el => el.child(text(describe(entry.state) + (stale ? " · Outdated" : ""), color, 12)))
            .child(text(date(entry.submitted_at ?? entry.created_at), t.muted, 12)).child(fill())
            .when(!!since, el => el.child(this.button("since-" + i, "Changes since review",
              cx => m.openDiff(cx, since), "normal").tooltip(range(since))))
            .when(m.card.ready && !entry.state && !!entry.id, el => el.child(this.button("reply-" + i, "Reply",
              () => m.anchor({ reply: entry.id, author: author(entry), path: entry.path })))))
          .when(!!entry.path, el => el.child(text(entry.path + (entry.line ? " · " + entry.line : ""), t.accent, 12)
            .px(14).pt(10).when(!entry.body, path => path.pb(10))))
          .when(!!entry.body, el => el.child(reviewBody(id + "-entry-" + i, entry, t, media).px(14).py(12)))
          .when(entry.comments_count > 0, el => el.child(row().px(4).py(4).child(this.button("comments-" + i,
            entry.comments_count + " code comments ↗", cx => cx.open_url(webUrl(m.repo, m.pr))))));
      }))
      .when(!!d, el => el.child(this.page("reviews", d.page, d.reviews.hasMore, (cx, page) =>
        m.task(cx, "Loading reviews…", async () => { m.card.discussion = await m.request.thread(m.pr, page); }))));
  }

  diff() {
    const { t, m } = this, file = m.fileList.items[m.fileIndex];
    if (!file && m.historical) return this.note("No changes to display.").gap(10)
      .child(this.button("all-changes", "Show all changes", cx => m.openDiff(cx), "normal"));
    if (!file) return this.note("No changed files on this page.");
    if (m.diffFile !== file) {
      m.diffFile = file;
      m.lineStarts = [null];
      m.parsedPage = -1;
    }
    if (m.parsedPage !== m.linePage) {
      const cursor = m.lineStarts[m.linePage];
      const { rows, next } = diffRows(file.patch, { limit: perPage, cursor });
      const syntax = highlightDiff(file, rows, cursor?.syntax);
      if (next) next.syntax = syntax;
      m.rows = rows;
      m.diffScroll = new DiffScroll();
      m.lineStarts[m.linePage + 1] = next;
      m.parsedPage = m.linePage;
    }
    const rows = m.rows;
    const fileId = "patch-" + m.pr.number + "-" + m.filePage + "-" + m.fileIndex + "-" + m.linePage +
      (m.comparison?.label ?? "");
    const font = settings(), colors = sourceColors(t.background);
    return column()
      .child(row().px(16).py(8).bg(t.chrome)
        .child(line((file.previous_filename ? file.previous_filename + "  →  " : "") + file.filename).font_medium())
        .child(text(file.status, t.muted, 12)).child(this.stats(file)))
      .child(rows.length ? this.patch(file, fileId, rows, font, colors) :
        this.note("No text diff available. Open the request in your browser to inspect this file."))
      .child(this.page("lines", m.linePage + 1, !!m.lineStarts[m.linePage + 1], (_, page) => { m.linePage = page - 1; }));
  }

  patch(file, fileId, rows, font, colors) {
    const { m, t } = this;
    const horizontal = fileId + "-x", pan = m.diffScroll, zoom = font.zoom || 1;
    const gutter = v_flex().flex_none().w(gutterWidth);
    const code = v_flex().flex_none().min_w_full();
    const number = n => div().w(numberWidth).flex_none().pr(7).text_right().text_size(11.5).text_color(t.dim).child(String(n ?? ""));
    rows.forEach((r, i) => {
      const sign = r.line ? r.text[0] : "";
      const active = !m.historical && r.line && m.target?.path === file.filename &&
        m.target.line === r.line && m.target.side === r.side;
      const bg = font.dark ? (sign === "+" ? "#46ce821a" : "#ff66551c") : (sign === "+" ? "#e2f7e9" : "#ffebe9");
      const cell = id => h_flex().id(id).flex_none().h(23).items_center()
        .when(!r.line, el => el.bg(t.chrome).text_color(t.muted))
        .when(!active && (sign === "+" || sign === "-"), el => el.bg(bg))
        .when(!!active, el => el.bg(t.selected))
        .when(!!r.line && !m.historical && !m.busy, el => el.cursor_pointer().hover(s => s.bg(t.hover))
          .tooltip("Comment on " + (r.side === "LEFT" ? "old" : "new") + " line " + r.line)
          .on_click((_, cx) => {
            if (m.busy) return;
            m.anchor({ path: file.filename, side: r.side, line: r.line,
              old: r.old, next: r.next, previousPath: file.previous_filename });
            cx.notify();
          }));
      const id = fileId + "-" + i;
      gutter.child(cell(id + "-gutter").pl(6)
        .child(number(r.old)).child(number(r.next))
        .child(div().w(markerWidth).flex_none().text_color(t.accent).child(active ? "●" : ""))
        .child(div().w(signWidth).flex_none().text_color(sign === "+" ? t.ansi2 : t.ansi1).child(sign)));
      code.child(patchText(cell(id), r, colors));
    });
    // One vertical viewport keeps line numbers and code aligned. The bar
    // sits outside it so long files can scroll sideways from any row.
    return column().relative().overflow_hidden().pb(14)
      .child(scroll(fileId).py(6).font_family(font.font_family)
        .child(h_flex().w_full().flex_none().items_start().child(gutter)
          .child(pan.viewport(horizontal, code, zoom))))
      .when(pan.limit > 0, el => el.child(pan.bar(horizontal, gutterWidth, zoom, t)));
  }

  merge() {
    const { t, m } = this, pr = m.pr, reason = m.mergeReason;
    if (m.profile.kind !== "gitverse") {
      const name = services[m.profile.kind].name;
      return scroll("merge").p(20).gap(12)
        .child(text("Merge #" + pr.number + " into " + pr.base?.ref, t.foreground, 16).font_semibold())
        .child(text(m.profile.site + " · " + m.info.full_name, t.muted))
        .child(text(pr.head.ref + "  " + short(pr.head.sha) + "   →   " + pr.base.ref + "  " + short(pr.base.sha), t.foreground))
        .when(!!reason, el => el.child(text(reason, t.muted)))
        .child(row().flex_wrap()
          .when(!reason && m.action !== "merge", el => el.child(this.button("merge-api", "Merge on " + name + "…",
            () => m.action = "merge", "primary")))
          .when(!reason && m.action === "merge", el => el
            .child(this.button("push", "Confirm merge", cx => m.pushMerge(cx), "primary"))
            .child(this.button("cancel-merge", "Cancel", () => m.action = null)))
          .child(this.button("web-merge", "Open in browser ↗", cx => cx.open_url(webUrl(m.repo, pr)))));
    }
    return scroll("merge").p(20).gap(12)
      .child(text("Merge #" + pr.number + " into " + pr.base?.ref, t.foreground, 16).font_semibold())
      .child(text("GitVerse checks branch rules and offers the merge methods configured for this repository.", t.muted))
      .child(row().child(this.button("web-merge", "Merge on GitVerse ↗", cx => cx.open_url(webUrl(m.repo, pr)), "primary")))
      .child(text("Merge via Git", t.foreground, 15).mt(14).font_semibold())
      .when(!!reason, el => el.child(text(reason, t.muted)))
      .when(!reason, el => el
        .child(text("Creates a merge commit in a temporary local repository and pushes directly to the unprotected target branch using your Git credentials. This skips the web review flow. GitVerse may leave the request open.", t.muted))
        .child(text(pr.head.ref + "  " + short(pr.head.sha) + "   →   " + pr.base.ref + "  " + short(pr.base.sha), t.foreground))
        .child(row().child(text("Local Git", t.muted, 12))
          .children(["ssh", "https"].map(kind => this.button(kind, kind.toUpperCase(),
            () => { m.transport = kind; m.action = null; }, m.transport === kind ? "selected" : ""))))
        .when(m.action !== "merge", el => el.child(row().child(this.button("git-merge", "Merge via Git…", () => m.action = "merge", "normal"))))
        .when(m.action === "merge", el => el.child(row().flex_wrap()
          .child(this.button("push", "Confirm merge and push", cx => m.pushMerge(cx), "primary"))
          .child(this.button("cancel-merge", "Cancel", () => m.action = null)))));
  }

  composer() {
    const { t, m } = this, target = m.target, batch = m.batch, choice = batch ? null : m.action;
    const approve = choice === "APPROVED", confirming = approve || choice === "REQUEST_CHANGES";
    const empty = !m.message.value().trim();
    const subject = target?.reply ? "Reply to " + target.author : target?.path ?
      target.path + "  ·  " + (target.side === "LEFT" ? "Old" : "New") + " line " + target.line : null;
    return v_flex().flex_none().p(12).gap(7).border_t_1().border_color(t.border)
      .when(!!subject, el => el.child(row().child(line(subject).text_size(12).text_color(t.accent))
        .child(this.button("clear-target", "×", () => m.anchor(null)))))
      .child(Textarea.new(m.message).w_full().bg(t.background).rounded(7).p(9).border_1()
        .border_color(t.input).text_size(13).text_color(t.foreground))
      .when(confirming, el => el.child(row().flex_wrap()
        .child(text("#" + m.pr.number + " · " + short(m.pr.head?.sha), t.muted, 12))
        .child(fill()).child(this.button("cancel-review", "Cancel", () => m.action = null))
        .child(this.button("submit-review", approve ? "Confirm approval" : "Confirm request for changes",
          cx => m.send(cx, choice), "primary", !approve && empty))))
      .when(!confirming, el => el.child(row().flex_wrap()
        .when(!batch && !target && m.pr.state === "open" && !m.pr.merged, el => el
          .child(this.button("approve", "Approve…", () => m.action = "APPROVED", "normal"))
          .child(this.button("changes", "Request changes…", () => { m.action = "REQUEST_CHANGES"; m.message.focus(); })))
        .child(fill())
        .when(m.section === "files" && !target, el => el.child(text("Click a line to comment", t.muted, 12)))
        .child(batch ? this.button("add-review", "Add to review", () => m.queueComment(batch, target),
          "primary", empty || batch.sending) :
          this.button("comment", target?.reply ? "Send reply" : target ? "Send line comment" : "Send comment",
            cx => m.send(cx), "primary", empty))));
  }

  commentPreview() {
    const { t, m } = this, scope = m.commentPreview;
    if (!scope) return this.note("This comment is no longer available. Press Esc to return.");
    const { path, comment } = scope;
    const media = prepareMedia(m, scope, [comment], this.cx);
    return v_flex().size_full().min_h(0).bg(t.surface).text_color(t.foreground)
      .child(row().px(16).py(10).bg(t.chrome).border_b_1().border_color(t.border)
        .child(text(comment.author, t.foreground).font_semibold())
        .child(line(path + " · " + (comment.side === "LEFT" ? "Old" : "New") + " line " + comment.line)
          .text_size(12).text_color(t.muted).tooltip(path))
        .child(this.button("close-comment", "×", () => closeOverlay(m.overlay))))
      .child(scroll("published-comment").p(16).child(reviewBody("published", comment, t, media)));
  }

  finishReview() {
    const { t, m } = this, batch = m.preview;
    const close = () => closeOverlay(m.overlay);
    if (!batch) return this.note("This review is no longer available. Press Esc to return.");
    const { repo, pr, active, items, sending, total, error, summary: heading, version } = batch;
    const count = items.length, editing = m.editingComment;
    const rows = heading ? [heading, ...items] : items;
    const media = prepareMedia(m, batch, rows.filter(item => item !== editing), this.cx);
    const locked = !!(editing || m.discard || sending);
    const title = (repo.profile.kind === "gitlab" ? "MR" : "PR") + " #" + pr.number;
    const source = repo.profile.site + " · " + repo.owner + "/" + repo.repo;
    const action = fn => cx => m.reviewAction(() => {
      if (batch.version !== version) throw new Error("The review changed. Check the remaining comments.");
      fn(cx);
    });
    const summary = count + (count === 1 ? " comment" : " comments");
    const subject = target => target?.reply ? "Reply to " + target.author : !target ? "Discussion" :
      target.path + "  ·  " + (target.side === "LEFT" ? "Old" : "New") + " line " + target.line;
    return v_flex().size_full().min_h(0).bg(t.surface).text_color(t.foreground).text_size(13)
      .child(v_flex().flex_none().p(16).gap(6).bg(t.chrome).border_b_1().border_color(t.border)
        .child(row().child(svg("mods/gitverse/pull.svg").size(18).text_color(t.accent))
          .child(line((active ? "Finish review" : "Review submitted") + "  ·  " + title).font_semibold().text_size(16))
          .child(text(short(pr.head.sha), t.muted, 12))
          .child(this.button("close-review", "×", close)))
        .child(line(source).text_color(t.muted).tooltip(source)))
      .when(!active, el => el.child(this.note("Published " + total + (total === 1 ? " comment." : " comments."))))
      .when(active, el => el
        .child(row().px(16).py(10).child(text(summary, t.accent).font_medium())
          .child(line(media ? "Drafts stay in memory. Media previews use temporary files." :
            "Drafts stay in memory until you quit Herdr.").text_size(12).text_color(t.muted)))
        .when(!count && !sending, el => el.child(this.note("Click a line and choose Add to review.")))
        .when(!!count || !!sending, el => el.child(scroll("review-drafts").px(16).gap(8).pb(12)
          .children(rows.map(item => v_flex().flex_none().min_w(0).gap(6).p(10).rounded(7)
            .border_1().border_color(batch.rejected.has(item.id) ? t.ansi1 : t.border)
            .child(row(4).child(line(item === heading ? "GitHub review summary" : subject(item.target))
              .text_color(t.accent).when(!!item.target, el => el.tooltip(subject(item.target))))
              .when(!locked, el => el
                .child(this.button("edit-" + item.id, "Edit", () => {
                  m.editingComment = item;
                  m.message.set_value(item.body);
                  m.message.focus();
                }))
                .when(item !== heading, el => el.child(this.button("remove-" + item.id, "Remove",
                  action(() => batch.remove(item)), "danger")))))
            .when(editing !== item, el => el.child(reviewBody("draft-" + item.id, item, t, media)))
            .when(editing === item, el => el
              .child(Textarea.new(m.message).w_full().bg(t.background).rounded(6).p(8).border_1().border_color(t.input))
              .child(row().child(fill())
                .child(this.button("cancel-edit", "Cancel", () => m.editingComment = null))
                .child(this.button("save-edit", "Save", action(() => {
                  batch.update(item, m.message.value());
                  m.editingComment = null;
                }), "primary", !m.message.value().trim()))))
            .when(!locked && !!item.target && batch.rejected.has(item.id), el => el.child(row()
              .child(this.button("discuss-" + item.id, "Move to discussion", action(() => batch.discuss(item)), "normal"))
              .child(text("Include file and line on submit", t.muted, 12))))))))
        .when(!!(error || m.error), el => el.child(v_flex().flex_none().px(16).py(9).gap(4).bg(t.raised)
          .child(text(m.error || error, t.ansi1))
          .when(!!error, el => el.child(text(batch.confirmed + " sent. Check the server before retrying unconfirmed comments.", t.muted, 12)))))
        .when(!m.discard, el => el.child(v_flex().flex_none().px(16).py(9)
          .child(text(repo.profile.kind === "github" ? "Inline comments post as one GitHub review. Other comments post separately." :
            "Comments post one at a time. Sending stops on the first error.", t.muted, 12)))))
      .child(row(6).p(12).border_t_1().border_color(t.border).bg(t.chrome)
        .when(!active, el => el.child(fill()).child(this.button("done-review", "Done", close, "primary")))
        .when(active && m.discard, el => el
          .child(line("Discard " + summary + "?"))
          .child(this.button("cancel-discard", "Cancel", () => m.discard = false))
          .child(this.button("confirm-discard", "Discard review", action(() => { batch.discard(); close(); }), "danger")))
        .when(active && !m.discard, el => el
          .child(this.button("discard-review", "Discard review", action(() => {
            if (count) m.discard = true;
            else { batch.discard(); close(); }
          }), "danger", locked))
          .child(fill())
          .child(this.button("continue-review", "Continue review", close, "", locked))
          .child(this.button("submit-batch", sending ? "Sending " + batch.confirmed + " / " + total + "…" :
            "Submit review (" + count + ")", action(cx => batch.submit(cx)), "primary", locked || !count))));
  }

  review() {
    const { t, m } = this, pr = m.pr, batch = m.batch;
    if (!pr) return this.note(m.busy || (m.list?.items.length ? "Choose a pull request." : "No " + m.filter + " pull requests."));
    const diff = m.section === "files", commits = m.section === "commits";
    const changed = m.historical ? m.fileList.items.length : pr.changed_files;
    const comment = !m.historical && (m.section === "discussion" || diff);
    return column().child(v_flex().flex_none().gap(8).px(18).py(12).border_b_1().border_color(t.border)
      .child(row().child(text("#" + pr.number, t.muted, 16)).child(line(pr.title).text_size(17).font_semibold())
        .child(this.button("web", "Open in browser ↗", cx => cx.open_url(webUrl(m.repo, pr)))))
      .child(row().child(text(status(pr), pr.merged ? t.ansi5 : pr.state === "open" ? t.ansi2 : t.muted).font_medium())
        .child(line(label(pr)).text_color(t.muted))
        .when(!!m.loadingDiff, el => el.child(text("Loading diff…", t.accent, 12)))
        .child(text(m.historical ? m.comparison.label : short(pr.head?.sha), t.muted, 12))
        .child(this.stats(m.historical ? m.comparison : pr)))
      .child(row(4).flex_wrap()
        .child(this.button("conversation", "Discussion", () => m.selectSection("discussion"),
          m.section === "discussion" ? "selected" : ""))
        .child(this.button(m.inEditor ? "diff" : "files", "Diff", cx => { if (!diff) m.openDiff(cx); },
          diff ? "selected" : "", !m.canOpenFiles))
        .child(this.button("commits", "Commits", cx => { m.selectSection("commits"); m.readCommits(cx); },
          commits ? "selected" : "", !m.canOpenFiles))
        .when(!batch && pr.state === "open" && !pr.merged, el => el.child(this.button("merge", "Merge",
          cx => m.showMerge(cx), m.section === "merge" ? "selected" : "", !m.card.ready && m.reading)))
        .child(fill())
        .when(m.inEditor && (!m.historical || changed > 0), el => el
          .child(this.button("files", "Open in Changes" + (changed == null ? "" : "  " + changed),
            cx => m.openFiles(cx), "normal", !m.canOpenFiles || !!m.loadingDiff)
            .tooltip(m.historical ? "Open this read-only comparison in Changes" :
              "Review the original diff and switch to Worktree for your changes"))
          .child(this.button("open-in-files", "Open in Files", cx => m.openFiles(cx, true), "normal", !m.canOpenFiles || !!m.loadingDiff)
            .tooltip(m.historical ? "Open this read-only comparison in Files" :
              "See changes in the full file, comment on lines or choose Edit to make a local change")))
        .when(!!batch && !m.historical, el => el.child(this.button("finish-review", "Finish review (" + batch.items.length + ")",
          () => m.reviewAction(() => batch.open(m.card)), "primary", !!m.message.value().trim())
          .tooltip("Add or clear any unfinished comment before submitting")))
        .when(!batch && !m.historical && !commits && pr.state === "open" && !pr.merged, el => el
          .child(this.button("start-review", "Start review", cx => m.beginReview(cx, pr), "normal",
            !m.canOpenFiles || !!m.action).tooltip("Collect comments locally, including any text in the box below")))))
      .child(diff ? this.diff() : commits ? this.commits() : m.section === "merge" ? this.merge() : this.discussion())
      .when(comment && (m.card.ready || !!batch || (diff && m.canCompare)),
        el => el.child(this.composer()));
  }

  branchList() {
    const { t, m } = this;
    return column().bg(t.chrome).p(9).gap(8)
      .child(row(4).child(this.input(m.search)).child(this.button("search", "Find", cx => m.searchBranches(cx), "normal")))
      .child(scroll("branches-" + m.query + m.branchPage).gap(2).children(m.branches.items.map((b, i) =>
        this.selectable("branch-" + i, m.branch === b, () => m.selectBranch(b)).tooltip(b.name)
          .child(row().child(icon("git-branch", 14)).child(line(b.name).font_medium()))
          .child(row().child(text(short(b.commit.sha), t.muted, 12))
            .when(b.name === m.info.default_branch, el => el.child(text("Default", t.accent, 12)))
            .when(!!b.protected, el => el.child(text("Protected", t.muted, 12)))))))
      .child(this.page("branches", m.branchPage, m.branches.hasMore, (cx, page) =>
        m.task(cx, "Loading branches…", () => m.loadBranches(page, m.query))));
  }

  branch() {
    const { m, t } = this, b = m.branch;
    if (!b) return this.note("No branches found. Try a different search.");
    const mayDelete = canDeleteBranch(b, m.info.default_branch);
    const action = m.action, remove = action === "delete", create = action === "create";
    const tab = (id, title) => this.button("branch-" + id, title, () => {
      m.action = id;
      m.confirm.set_value("");
    }, id === action ? "selected" : id === "delete" ? "danger" : "normal");
    return scroll("branch-info").p(20).gap(12)
      .child(text("Remote branch", t.muted, 12))
      .child(text(b.name, t.foreground, 18).font_semibold())
      .child(text(b.commit.sha, t.muted, 12).font_family(settings().font_family))
      .child(row().flex_wrap().child(tab("create", "Create branch…")).child(tab("pull", "New pull request…"))
        .when(mayDelete, el => el.child(tab("delete", "Delete…"))))
      .when(!mayDelete, el => el.child(text("Default and protected branches cannot be deleted here.", t.muted)))
      .when(!!action, el => el.child(v_flex().flex_none().gap(12).mt(8).p(16).rounded(8).border_1().border_color(t.border)
        .when(create, el => el
          .child(text("Create a remote branch from " + b.name + " at " + short(b.commit.sha), t.foreground))
          .child(row().child(this.input(m.name))))
        .when(remove, el => el
          .child(text("Delete " + m.info.full_name + " → " + b.name + " on " + m.profile.site + "?", t.ansi1).font_medium())
          .child(text("The remote branch will be removed for everyone. Your local checkout will stay as it is.", t.muted))
          .child(row().child(this.input(m.confirm))))
        .when(action === "pull", el => el
          .child(text("Open a pull request from " + b.name, t.foreground))
          .child(row().child(this.input(m.title)))
          .child(row().child(text("Into", t.muted)).child(this.input(m.base))))
        .child(row()
          .child(this.button("submit-branch", remove ? "Delete remote branch" : create ? "Create branch" : "Open pull request",
            cx => m.changeBranch(cx, action), remove ? "danger" : "primary",
            remove ? !mayDelete || m.confirm.value() !== b.name : create ? !m.name.value() : !m.title.value() || !m.base.value()))
          .child(this.button("cancel-branch", "Cancel", () => m.action = null)))));
  }

  render() {
    const { m, t } = this;
    const branches = m.mode === "branches";
    return v_flex().size_full().bg(t.surface).text_color(t.foreground).text_size(13)
      .child(this.header())
      .when(!m.accountsOnly && m.mode !== "accounts" && !m.outdated && !!m.config, el => el.child(this.syncBar()))
      .when(!!(m.error || m.notice || m.busy || m.syncStatus), el => el.child(row().px(18).py(8).bg(t.raised)
        .child(text([m.notice, m.error, m.syncStatus || m.busy].filter(Boolean).join("  "), m.error ? t.ansi1 : m.busy ? t.muted : t.ansi2))))
      .when(!!m.outdated, el => el.child(row().flex_wrap().p(12)
        .child(text("Git accounts changed in another window.", t.muted))
        .child(this.button("reload-accounts", "Reload", cx => { m.disconnect(); m.start(cx); }, "normal"))))
      .when(!m.outdated && !m.info, el => el.child(m.opening ? this.note(m.path.value() || "Git reviews") :
        m.mode === "accounts" ? this.accounts() : this.connection()))
      .when(!m.outdated && !!m.info, el => el.child(h_flex().flex_1().min_h(0).items_stretch()
        .child(v_flex().w(284).min_w(186).border_r_1().border_color(t.border)
          .child(branches ? this.branchList() : m.pr && m.section === "files" ? this.fileList() : this.pullList()))
        .child(branches ? this.branch() : this.review())));
  }
}
