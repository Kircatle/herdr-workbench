import { div } from "gpui-kit";
import { h_flex, v_flex, InputState, Input } from "gpui-base";
import { appHome, closeOverlay, exec, home, notify, openOverlay, panes, readTextFile, run, spaces, theme } from "herdr";
import { setupWorktree } from "./setup.js";

function place(space) {
  if (!space) return null;
  const tabs = new Set((space.tabs ?? []).map(tab => tab.id));
  return panes().find(p => tabs.has(p.tab) && p.cwd)?.cwd || space.folder;
}

async function machineHome(on) {
  if (!on) return home().replace(/\\/g, "/");
  for (const [cmd, args] of [
    ["sh", ["-c", 'printf %s "$HOME"']],
    ["powershell.exe", ["-NoProfile", "-Command", "[Console]::Write($HOME)"]],
  ]) {
    try {
      const result = await exec(cmd, args, { on });
      if (result.code === 0 && result.stdout.trim()) return result.stdout.trim().replace(/\\/g, "/");
    } catch { /* Try the other shell. */ }
  }
  throw new Error("Could not find the remote home folder.");
}

async function directory(userHome) {
  const raw = await readTextFile(appHome() + "/settings.json");
  const value = (raw == null ? {} : JSON.parse(raw))?.worktrees?.directory ?? "~/.herdr/worktrees";
  if (typeof value !== "string" || !value.trim()) throw new Error("worktrees.directory must be a non-empty path.");
  let path = value.replace(/\\/g, "/");
  if (path === "~" || path.startsWith("~/")) path = userHome.replace(/\/$/, "") + path.slice(1);
  if (!path.startsWith("/") && !/^[A-Za-z]:\//.test(path))
    throw new Error("worktrees.directory must be an absolute path or start with ~/.");
  return path.replace(/\/+$/, "");
}

// Match the folder names used by Herdr's New worktree dialog.
function slug(branch) {
  const normalized = branch.normalize("NFC");
  const name = normalized.replace(/[^\p{L}\p{M}\p{N}._-]+/gu, "-").replace(/^-+|-+$/g, "");
  if (name && name !== "." && name !== "..") return name;
  let hash = 2166136261;
  for (const char of normalized) hash = Math.imul(hash ^ char.codePointAt(0), 16777619);
  return "branch-" + (hash >>> 0).toString(16).padStart(8, "0");
}

const failure = (result, fallback) => new Error(result.stderr?.trim() || fallback);
const output = result => result.stdout.replace(/\r?\n$/, "");

async function repository(cwd, on) {
  const [top, common] = await Promise.all([
    exec("git", ["rev-parse", "--show-toplevel"], { cwd, on }),
    exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, on }),
  ]);
  if (top.code !== 0) {
    if (/^fatal: not a git repository\b/i.test(top.stderr)) return null;
    throw failure(top, "Could not find the repository root.");
  }
  if (common.code !== 0) throw failure(common, "Could not find the Git directory.");
  const parts = output(common).replace(/\/\.git$/, "").split("/");
  const name = parts.at(-1) === ".bare" ? parts.at(-2) : parts.at(-1);
  if (!name || name === "." || name === "..") throw new Error("Could not determine the repository name.");
  return { top: output(top), name };
}

export class NewWorktree {
  constructor(options, cx) {
    this.options = options;
    const space = spaces().find(item => item.id === options.space);
    this.on = space ? space.machine : options.machine;
    this.folder = options.folder || place(space);
    this.handle = cx.focus_handle();
    this.handle.focus();
    this.input = InputState.new({ value: options.branch ?? "", placeholder: "branch name" });
    this.input.on("change", (_, cx) => { this.error = ""; cx.notify(); });
    this.input.on("submit", (_, cx) => this.submit(cx));
    this.input.on("focus", (_, cx) => { this.typing = true; cx.notify(); });
    this.input.on("blur", (_, cx) => { this.typing = false; cx.notify(); });
    cx.spawn(async cx => {
      try {
        this.userHome = await machineHome(this.on);
        this.root = await directory(this.userHome);
        this.folder ||= this.userHome;
        this.repo = await repository(this.folder, this.on);
      } catch (error) {
        this.repo = null;
        this.error = String(error.message ?? error);
      }
      if (this.closed) return;
      cx.notify();
      if (!this.repo) return;
      // The input only mounts when discovery finishes.
      cx.timer.after(100, () => { if (!this.closed) this.input.focus(); });
      if (options.branch) this.submit(cx);
    });
  }

  dispose() {
    this.closed = true;
    this.input?.release();
    this.input = null;
  }

  close() {
    if (this.closed || this.busy) return;
    this.closed = true;
    closeOverlay(this.options.overlay);
  }

  submit(cx) {
    if (this.closed || this.busy || !this.repo) return;
    const branch = this.input.value().trim();
    this.busy = true;
    this.error = "";
    cx.notify();
    cx.spawn(async cx => {
      try {
        const path = await this.create(branch);
        const { tab, argv } = this.options;
        run("space.new", { folder: path, machine: this.on ?? "", tab, argv });
      } catch (error) {
        this.error = String(error.message ?? error);
      }
      this.busy = false;
      if (!this.error) this.close();
      else cx.notify();
    });
  }

  async create(branch) {
    if (!branch) throw new Error("Type a branch name.");
    const { top, name } = this.repo;
    const options = { cwd: top, on: this.on };
    // check-ref-format --branch can expand @{-1}. Only accept literal names.
    if (branch.startsWith("-") || branch.includes("\0")) throw new Error("Invalid branch name.");
    const check = await exec("git", ["check-ref-format", "--branch", branch], options);
    if (check.code !== 0 || output(check) !== branch) throw new Error("Invalid branch name.");
    const ref = await exec("git", ["show-ref", "--verify", "--quiet", "refs/heads/" + branch], options);
    if (ref.code !== 0 && ref.code !== 1) throw failure(ref, "Could not check the local branch.");
    const path = this.root + "/" + name + "/" + slug(branch);
    const args = ref.code === 0 ? ["--", path, branch] : ["-b", branch, "--", path, "HEAD"];
    const add = await exec("git", ["worktree", "add", ...args], { ...options, timeout: 600_000 });
    if (add.code !== 0) throw failure(add, "git worktree add failed.");
    let warning;
    try { warning = await setupWorktree(top, path, this.on); }
    catch { warning = "Could not finish setup. Check Worktree settings."; }
    if (warning) notify({ title: "Worktree setup", body: warning, level: "warning" });
    return path;
  }

  render(cx) {
    const t = theme(), repo = this.repo;
    const short = path => path === this.userHome ? "~" :
      path.startsWith(this.userHome + "/") ? "~" + path.slice(this.userHome.length) : path;
    const detail = repo === undefined ? "…" : repo === null ? (this.folder ? short(this.folder) : "This folder") + " is not in a Git repository." :
      "Open a new space in " + short(this.root) + "/" + repo.name + "/. Choose a local branch or start one from the current commit.";
    return v_flex().id("worktree").track_focus(this.handle).size_full().p(16).gap(10).bg(t.popover).text_size(13)
      .on_key_down((e, cx) => {
        if (e.key === "escape") { cx.stop_propagation(); this.close(); }
      })
      .child(div().font_semibold().text_color(t.foreground).child("New worktree" + (repo ? " of " + repo.name : "")))
      .when(repo !== null || !this.error, el => el.child(div().text_color(t.muted).child(detail)))
      .when(!!repo, el => el.child(Input.new(this.input).h(32).px(10).items_center().rounded(6)
        .border(1).border_color(this.typing ? t.accent : t.input).bg(t.background).text_color(t.foreground)))
      .when(!!this.error, el => el.child(div().text_color(t.blocked).child(this.error)))
      .child(div().flex_1())
      .child(h_flex().items_center().gap(6).text_size(11).text_color(t.dim)
        .child(div().id("worktree-settings").text_size(12).text_color(this.busy ? t.dim : t.accent)
          .when(!this.busy, el => el.cursor_pointer().hover(s => s.text_color(t.foreground))
            .on_click(() => {
              if (!this.busy && !this.closed) openOverlay({ mod: "worktree-code", kind: "dialog",
                width: 520, height: 560, props: { settings: true } });
            })).child("Worktree settings…"))
        .child(div().flex_1())
        .when(!!this.busy, el => el.child(div().frames(["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"], 90)))
        .child(this.busy ? "working…" : repo ? "↵ create · esc cancel" : "esc close"));
  }
}
