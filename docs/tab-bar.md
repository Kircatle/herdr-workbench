# Tab Bar

Each space has its own row of [files](editor.md), terminals and agents. Use the **+** at the right to [open a shell or launch an agent](#new-tab-menu). The [activity bar](#activity-bar) on the left controls the side panels and OpenSpec Reader.

<img src="screenshots/mod-code-tabs.png" alt="Three tabs: the Tests terminal, the planner.py editor with a Python icon, and a Codex agent named after its task with a working spinner." width="480">

## Working with tabs

- **What a tab shows.** An editor tab shows the file's icon and name. An agent's tab shows the program's icon and the agent's own title, with a spinner while it works and a dot when it is done or needs you. A tab you named keeps its name.
- **Previews.** A file previewed from the tree has its tab in italics until you keep it. Double-click the tab to keep it. Double-clicking any other tab renames it.
- **Switch and move.** Click a tab, or scroll over the bar, one tab per notch. Drag a tab to reorder it. Drop a file from the tree onto the bar to open it at that spot.
- **Close.** The **×** on the active tab or a middle click closes a tab.
- **The tab menu.** Right-click a tab to rename it, open another terminal or close tabs. **Close Others** keeps the selected tab. You can also close tabs to its right, to its left or all at once. A bulk close asks first when it would end running programs or close the space.
- **Close All Files** appears when the space has both file tabs and other tabs. It keeps tabs with a terminal split, even when they contain a file.
- **New terminals.** **Cmd+T**, **Terminal** in the **+** menu and **New tab** in the tab menu open a terminal. From an editor in Local mode, it starts in the last terminal folder of that space. Without a remembered folder, it tries the editor’s project if it’s on the same machine. In a review space, all three open another shell in the review worktree.
- **Window buttons.** On Windows and Linux, where the system draws none, the bar has minimize, maximize and close.

## Activity bar

Hover over any icon on the left to see its name.

| Control | What it opens |
| --- | --- |
| [Files](editor.md#files-panel) | The project tree. Use the magnifier **in the Files header** for [Project Search](editor.md#project-search). |
| [Changes](editor.md#source-control) | Source Control with staged and working changes, split comparisons and commit history. |
| [OpenSpec](editor.md#openspec-reader) | The reader in the center, leaving the side panels in place. Press **Cmd+Option+O** to toggle it or click a tab to return. |
| [Skillshare](skillshare.md) | The skills library beside the active tab. |
| [Git reviews](../packages/gitverse/RECIPE.md) | Requests and branches for a recognized GitHub, GitLab, Bitbucket or GitVerse `origin`. Right-click for account settings. **Cmd+Option+G** opens the dialog even when the button is hidden. |
| Magnifier at the bottom | The picker for tabs, spaces and agents. |
| Right sidebar | Toggle Agent usage, Spaces and Agents together. The sidebar remembers its width. |

Click the active **Files** or **Changes** button again to hide the panel. Each space remembers its panel choice. For a company Git server, add its URL in **Settings → Look → Git accounts**.

## Review tabs

**Check [Worktree settings](../packages/spaces/RECIPE.md#worktree-settings) before opening an untrusted request.** New worktrees get a private [copy of the untracked root `.env`](../packages/gitverse/RECIPE.md#use-a-development-env-file) and links to existing `.venv` and `venv` folders by default. Code you run can read the copy and change the shared environments. In **Settings → Look → Worktree settings**, clear **Copy** or **Symbolic links** and click **Save** to disable either rule for future worktrees across the profile.

Select a request in **Git reviews**. Choose **Open in Files** for the reviewed tree or **Open in Changes** for changed files only. Herdr opens a separate space for that request. The tab bar shows **PR #42** or **MR #42** as you switch tabs. Hover over the number for the source branch, commit ID and worktree path.

**Comment on a change.** Files highlights the selection and marks changed and deleted paths. Select a changed file for the full text with inline additions and deletions. Use **Split** to compare both sides. Press **F7** or **Shift+F7** to move between changes. Click a line to send a comment or [queue comments for review](../packages/gitverse/RECIPE.md#collect-comments-before-publishing). Unsent review comments are lost on restart. **Review…** brings back the discussion and decisions.

**Edit a working file.** Click **Edit** in the diff when available. Click **PR #42** or **MR #42** in the editor to return to the full comparison. Both Files and Changes have a **Worktree** view for local edits. Project Search opens editable matches in this copy. Use **Changes → Worktree** to stage and commit locally.

**Try the app.** A new review space opens with a terminal in a [separate worktree](../packages/gitverse/RECIPE.md#run-the-app-from-a-review) at the reviewed commit. The shell runs on the machine that holds the project, locally or over SSH. Use **+ → Terminal** or **Cmd+T** for another shell. Install dependencies and start the app yourself.

If preparation fails, the available diff stays open for reading in the original space. No review terminal starts. Hover over the request number for details. If a commit is missing, use **Refresh**. Choose **+ → Terminal** or press **Cmd+T** to retry preparation.

**Set up the environment.** In **Files**, use **Edit .env** to change only the private worktree copy, or **Copy… → Copy once** to add a missing copy manually.

**Return to your project.** Select your original space in **Spaces**. The review space keeps its tabs, running processes and worktree. If the review opened in the original space without a worktree, choose **Local** in Files.

**Resume a review.** Select the review in **Spaces** or open the same revision again in **Git reviews**. After a restart, Herdr restores the link between the space and the request from local data without contacting the provider.

**Refresh all projects.** Choose **Refresh** in Git reviews or the refresh icon beside **Review…** in Changes. Herdr fetches connected origins and updates requests and comments across known repositories. A clean review branch can fast-forward in the same space, keeping its tabs and worktree. Local edits, drafts, local commits or rewritten history can block the update. [How Refresh works](../packages/gitverse/RECIPE.md#refresh-all-connected-projects)

## New tab menu

<img src="screenshots/mod-new-menu-code.png" alt="The + menu: Terminal, the installed agents Claude Code, Codex, and Cursor with number keys, two agents that are not installed, then New space, New worktree, and Open worktree." width="260">

- **Terminal** opens a shell. The menu shows the shortcut you have bound.
- **Start an agent.** The agent CLIs installed on the space's machine, started in a new tab of the space. **1** to **9** start the first nine. Up to two agents that are not installed appear dimmed below them.
- **New space…** opens the [New space dialog](remote.md#new-space).
- **New worktree…** creates a checkout for the focused folder. Click **Worktree settings…** to edit the copy and link rules. **Open worktree…** opens an existing checkout without applying the rules.

The menu remembers each machine's agents and shows them at once while it checks again.

## Default shell

On macOS and Linux, new terminals use the [default shell of the machine running them](https://github.com/herdrdev/herdr-core/blob/v0.1.23/README.md#default-shell). If herdr-core already sees fish in `$SHELL`, no setup is needed. In [Work on a machine](remote.md#remote-machines), choose the machine's name under **Run on** to use its shell. **This computer** keeps the terminal local.

To choose fish just for Herdr, create or edit `~/.config/herdr-core/config.toml` on that machine. If `XDG_CONFIG_HOME` is set, use `$XDG_CONFIG_HOME/herdr-core/config.toml`. Set `shell` once at the top of the file, before any section headers.

```toml
shell = ["fish"]
```

If Herdr can't find fish, replace `fish` with the full path from `command -v fish`. For another shell, use its name or path and list each argument separately, for example `shell = ["/bin/bash", "-l"]`.

Open **+ → Terminal** and run [`status fish-path`](https://fishshell.com/docs/current/cmds/status.html) to verify fish is running. Existing tabs keep their shells. No restart is needed. Remove the `shell` line to follow the machine's default again.

## Keys and commands

The [Editor keymap](../packages/editor/keys.json) puts tab commands under `layout:code-files`. **Cmd+T** opens a terminal, **Cmd+Option+T** closes the other tabs, and **Cmd+K Cmd+W** closes every tab in the space. Copy the bindings into your own layout’s section to use them there. Search for **Tabs** in the command palette to find all bulk close actions.

In a GigaCode prompt, **Cmd+Z** undoes the last edit and **Cmd+Shift+Z** redoes it. The tab bar sends GigaCode its Control shortcuts. Other terminals receive the original Command shortcuts.

For the tab bar (`code-tabs`), its **+** menu (`new-menu-code`) and the activity bar, see the [Editor recipe](../packages/editor/RECIPE.md#built-from).

---

[Back to the README](../README.md)
