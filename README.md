# Herdr Workbench

Workbench adds a file tree, a code editor and Git change review to [Herdr](https://herdr.dev), with the terminal right below the code and your spaces and agents beside it. Install the whole workspace, or pick the mods you need.

## Install with a coding agent

Start Herdr Desktop once. Paste this line into your coding agent on the same computer.

```text
Read ~/.config/herdr-app/AGENTS.md, then add this layout: https://github.com/Kircatle/herdr-workbench/tree/main
```

The [recipe](RECIPE.md) covers all fifteen mods and the `code-files` layout. If your Herdr profile lives elsewhere, use its path in the prompt. The agent can install from a plain clone without fetching the optional GigaCode submodule.

**Access.** The mods read and edit projects, run local and remote commands, and read agent usage history. For eligible local Cursor sessions, the Agents panel uses macOS Keychain to query Cursor’s API. Spaces checks for Docker Compose and DDEV projects on connected machines. Skillshare checks for updates. In Git reviews, **Refresh** fetches known connected origins on each project machine, caches open requests and their diffs locally and can fast-forward clean review worktrees. Selecting an older GitVerse comparison can fetch missing commits from the matching origin. Git reviews uses locally saved API tokens to publish feedback, merge requests and change remote branches. GitVerse also supports a direct push after confirmation. The dashboard’s own online checks are opt-in. [Details](RECIPE.md#watch-out)

**New worktrees copy the untracked root `.env` and link existing `.venv` and `venv` directories by default.** This includes review spaces, which start a shell on the project machine. Code you run can read copied secrets and change the shared environment. Check [Worktree settings](packages/spaces/RECIPE.md#worktree-settings) before opening untrusted code.

![Herdr Workbench showing planner.py above three passing tests, with usage forecasts, spaces and agents on the right.](preview.png)

**Agent support.** The **+** menu starts the agent CLIs Herdr knows, such as Claude Code, Codex and Cursor. The Agents panel shows usage left for Codex and Cursor. Optional integrations add [Cursor CLI status](docs/cursor-status.md) and a [GigaCode launcher and status hooks](#gigacode-cli). The editor, tabs, spaces and status bar work with ordinary terminals too.

[Install from a clone](#install) · [Set up another Mac](#set-up-another-mac) · [Keys](#keys) · [Mod packages](#mod-packages)

*The screenshots use demo projects, agents and usage figures. The main preview shows Skillshare folded.*

## What's here

Each feature has a page with everything it does.

| Feature | In short | Mod IDs |
|---|---|---|
| [Editor](docs/editor.md) | A file tree, Markdown editor, project search and replace, language tools and inline Git change review | `files-code`, `markdown-editor`, `project-search`, `openspec-reader` |
| [Tab Bar](docs/tab-bar.md) | Files, terminals and agents in one row, closing in bulk, and the **+** menu | `code-tabs`, `new-menu-code` |
| [Spaces](docs/spaces.md) | Project folders, worktrees, agent counts and container controls | `spaces-sidebar`, `worktree-code` |
| [New Space and Remote Machines](docs/remote.md) | Open a folder on this computer or on an SSH machine | `space-new`, `remote` |
| [Agents and Limits](docs/agents.md) | Agents by urgency, with the usage left for Codex and Cursor | `agents-limits` |
| [Agent Usage](docs/agents.md#agent-usage) | Quota forecasts above Spaces and a dashboard by project, machine and model | `agent-usage` |
| [Git reviews](packages/gitverse/RECIPE.md) | Review pull and merge requests on GitHub, GitLab, Bitbucket and GitVerse, and manage remote branches | `gitverse` |
| [Skillshare](docs/skillshare.md) | Install and update skills, see which tools need a sync and manage your source repository | `skillshare` |
| [Status Bar](docs/status-bar.md) | Branch and agents, and pickers for the language server and Python environment | `code-status` |
| [Cursor CLI Status](docs/cursor-status.md) | Cursor CLI sessions in the Agents panel | hook in `integrations/cursor` |
| [GigaCode CLI](#gigacode-cli) | Launch GigaCode from **+** and follow its status in Agents | [`integrations/gigacode`](https://github.com/Kircatle/herdr-gigacode) submodule |

The `code-files` layout puts them together: the Files panel on the left, the tab bar on top, Spaces and Agents on the right, and the status bar along the bottom. The repository also includes key bindings, display settings and notes for coding agents.

## The tour

### Editor

**Read, fix and review code beside the terminal.** Click a file in the Files panel to preview it in a tab that the next click reuses, and double-click it or start typing to keep it. Files save automatically when the editor loses focus. Change **Auto Save** in **Settings → Look** under the active layout, or save immediately with <kbd>Cmd</kbd>+<kbd>S</kbd> or <kbd>Ctrl</kbd>+<kbd>S</kbd>.

![The files-code panel: a project tree with planner.py marked as modified, and the editor reviewing that change inline, with the committed line in red and the new lines in green.](docs/screenshots/mod-files-code.png)

- **[Image previews](docs/editor.md#image-previews).** Open PNG, JPEG, GIF, WebP and SVG files in a tab. Zoom in or switch backgrounds to inspect transparency. For SVG, switch between **Source** and **Preview** to see your edits.
- **[Markdown](docs/editor.md#markdown).** Markdown opens in the formatted view with syntax highlighting in code blocks. Click a line to edit its Markdown, tick a task or edit a table cell. Add rows and columns directly above the table.
- **[Mermaid](docs/editor.md#mermaid-diagrams).** Preview diagrams in Markdown and standalone `.mmd` or `.mermaid` files. Click to edit and press Esc to redraw. The bundled renderer runs locally with Node.js 20+ and needs no browser.
- **[Terminal links](docs/editor.md#terminal-links).** Cmd+click a path such as `src/main.py:42:7` in an agent reply to open an editor tab at line 42, column 7. Use Ctrl+click on Linux and Windows.
- **[Find and replace in a file](docs/editor.md#find-in-file)** searches the open buffer, including unsaved edits. Use the magnifier beside **Save**, **Cmd+F** or **Ctrl+F**. Expand the arrow to replace one match or all matches in a single undo step.
- **Project Search.** Click the magnifier in **Files** to search the project shown in the tree. Click a match to select it in the editor. Expand **Replace** to preview changes before writing them. Press **Esc** in Search or click **×** in its header to clear the query and return to Files.
- **Language tools:** completions as you type, documentation on hover and semantic colors, from the language server you choose.
- **Go to definition:** <kbd>F12</kbd> jumps to a symbol's definition, and <kbd>Ctrl</kbd>+<kbd>-</kbd> comes back.
- **[Find all references](docs/editor.md#find-all-references).** Press <kbd>Shift</kbd>+<kbd>F12</kbd> on a symbol or <kbd>Cmd</kbd>+click its definition (<kbd>Ctrl</kbd>+click on Linux and Windows). Click a result to preview the code inline or double-click to open it.
- **Review a change:** click a marker beside the line numbers, or press <kbd>Alt</kbd>+<kbd>F3</kbd>, to see the committed lines in red and yours in green, step through the changes and revert one.
- **[OpenSpec](docs/editor.md#openspec-reader).** Click **OpenSpec** or press **Cmd+Option+O** to read changes, tasks and specs in the center. Use **[Git diff](docs/editor.md#review-a-git-diff)** to compare the open document between a branch or commit and `HEAD` and comment on changed blocks. Choose **Implement…** on an active change to review the first message and start an agent, or link an existing session. **Open file** opens the document in the editor.
- **[Source Control](docs/editor.md#source-control).** Click **Changes** to review side-by-side diffs, stage individual changes, commit and browse recent history for the project and its submodules.
- **The Files panel.** Right-click a file for its Git diff, history, external apps or file operations. Search inside a folder, duplicate it, or copy the relative paths of several selected items.
- **Nothing lost:** a save never overwrites a file changed on disk, and unsaved text comes back when you reopen a closed tab.

[Everything about the editor](docs/editor.md)

### Tab Bar

**Files, terminals and agents in one row.** Editor tabs carry the file's icon, and agent tabs the program's icon, with a spinner while the agent works.

<img src="docs/screenshots/mod-code-tabs.png" alt="Three tabs: the Tests terminal, the planner.py editor with a Python icon, and a Codex agent named after its task with a working spinner." width="480">

- **Close in bulk:** right-click a tab for Close Others, Close to the Right or Left, Close All Files and Close All. It asks first when programs would end.
- **Drag and drop:** reorder tabs, or drop a file from the tree to open it at that spot.
- **The + menu:** a terminal, any installed agent by its number key, a new space or a Git worktree.
- **Left icon bar.** Open Files, Changes, OpenSpec or Skillshare at the top. The Git reviews button appears below Skillshare for a supported `origin`. The bottom two icons find a tab, space or agent and hide or show the right sidebar.
- **Per space.** Herdr remembers which panel you left open in each space, including Files, Search and Changes. A closed panel stays closed.

From the editor, <kbd>Cmd</kbd>+<kbd>T</kbd> opens a terminal in the space's last terminal folder. In [PR mode](docs/tab-bar.md#review-tabs), it opens in the review worktree. You can [choose a shell for each machine](docs/tab-bar.md#default-shell), such as fish on one and zsh on another.

[Everything about the tab bar](docs/tab-bar.md)

### Git reviews

**Review a pull or merge request in Herdr.** Workbench recognizes GitHub, GitLab, Bitbucket Cloud, Bitbucket Data Center and GitVerse. It picks the account from the active project’s `origin`, including in SSH spaces.

1. Open **Settings → Look → Git accounts** to show the account editor, or choose **Git accounts** in the Workbench command palette. Save a token for each server you use. Accounts apply to all spaces in this Herdr profile.
2. For a company server, enter its HTTPS site URL, including any installation path. Supply the API root or SSH alias if it differs from the default.
3. Click the review button below Skillshare or press **Cmd+Option+G**. The shortcut also works outside a recognized project. Use **Accounts…** in the dialog to edit a connection.

Git reviews opens the last saved **Open** or branch list for the repository and account, even after a restart. **Saved list** shows the date and age of the data. Opening this page makes no provider request. The first visit to an uncached repository loads a page from the provider.

Select a request to see its summary immediately. On a freshly loaded page, the discussion and any missing details load in the background. After **Refresh**, saved accounts can reopen open requests with their descriptions, published discussions and full diffs from disk. If the discussion is missing, choose **Load discussion**. You can also open the diff directly.

**Compare commits and updates.** Open **Diff** to see the whole request, or choose a commit from **All changes**. **Commits** lists the incoming commits with author, short ID, message and date. Click a row to inspect that commit. In **Discussion**, use **View changes** on GitVerse or **View diff** on other providers to compare the two versions of an update. GitVerse also offers **Changes since review** on reviews of earlier revisions. A squash that preserves every file shows no changes. The same choices are available in the PR section of **Changes**. Browsing comparisons leaves the worktree untouched.

**Review in context.** Choose **Open in Files** to browse the reviewed revision. The tree marks changes, includes deleted files and highlights the selected file. Open a changed file to see additions and deletions among the unchanged lines. **Open in Changes** lists just the changed files and opens a side-by-side diff.

**Read inline comments.** After a refresh, Files and Changes show a speech bubble and published comment count beside each file with comments. Click the count in the comparison header to jump to the next comment. Click a comment or reply to collapse or expand it. Some GitVerse servers omit inline discussions. Herdr keeps confirmed comments you posted from the app for the current session.

**Comment on a line.** In **File**, click any line, even in an unchanged file. In **Split**, select a line on either side of the diff. Use **F7** and **Shift+F7** to navigate changes. **Send comment** verifies the revision and asks the provider to attach your text to that line.

If the provider rejects the line with HTTP 400 or 422, Herdr keeps your draft. Choose **Post in discussion** to send it with the file, line, side and short commit ID. Herdr never reposts automatically. If a network error leaves delivery uncertain, check the discussion before retrying.

**[Collect comments before publishing](packages/gitverse/RECIPE.md#collect-comments-before-publishing).** Choose **Start review** in the comparison or request dialog, then **Add to review** for more comments. **Finish review (N)** opens a preview. **Submit review (N)** publishes comments only. Approve or request changes separately. Unsent comments are lost on restart.

**Edit a local copy.** Herdr creates a separate worktree and local branch on the project machine. Click **Edit** in the diff to open the working file when available. Click **PR #42** (**MR #42** on GitLab) in the editor to return to the full comparison. It stays on the reviewed revision even after your edits.

In both Files and Changes, switch between **PR #42** and **Worktree**. Use **Files → Worktree** for normal file operations and **Changes → Worktree** to stage and commit locally. Project Search finds and replaces text in the worktree from either view. Herdr leaves your original checkout untouched and does not push the review branch.

**Run the app from the PR.** Each new review space starts with a terminal in the worktree. Hover over the request number in the tab bar for details. Use **+ → Terminal** or **Cmd+T** for another shell. Review the project’s setup instructions, install dependencies and start the app or tests yourself.

If Herdr cannot prepare the worktree, you can read the available diff in the original space. No review terminal starts. Choose **Local** in Files to leave this read-only view. For a missing commit, use **Refresh**. Choose **+ → Terminal** or press **Cmd+T** to try preparing the worktree again.

**[Review .env](packages/gitverse/RECIPE.md#use-a-development-env-file).** In **Files**, **Edit .env** changes only the private worktree copy. If the root file is available but was not copied, choose **Copy… → Copy once** to add it to this review. Search and staging in the review exclude this file. Check the index before committing from a terminal.

**Return and resume.** Select your original project in **Spaces**. The review space keeps its tabs, running processes and worktree. Select it in **Spaces** or open the same revision again to resume. The sidebar groups review spaces under the checkout when both are on the same machine. [Worktree location, requirements and troubleshooting](packages/gitverse/RECIPE.md#run-the-app-from-a-review)

For any supported project remote, Herdr uses the saved commit IDs on the project machine. With the required commits available, the diff opens without an API call. Otherwise Herdr can request the diff from the provider. Full text in the review diff uses Git objects already on the project machine, with no automatic fetch. If a commit is missing, try **Refresh** or use **Split**.

**Review…** opens the discussion, where you can reply, approve, request changes or confirm a merge. Standalone Git reviews shows diffs under **Diff** in the dialog. **Branches** lets you create a branch from a specific commit, open a request or delete a remote branch.

**Update all connected projects.** Click **Refresh** in **Git reviews** or the refresh icon beside **Review…** in **Changes**. Both run the same update, including for projects on SSH machines.

1. Herdr checks the current project and known `origin` remotes that match configured accounts. It runs `git fetch` using Git credentials on each project machine.
2. It updates all known repositories from saved lists, active reviews and connected origins. It loads open requests and their discussions, including inline comments. Click **Closed** or **Merged** to load that list and select a row to load its discussion.
3. When the new commit follows the reviewed commit, Herdr can fast-forward the existing review branch in the same space and directory. Local edits, drafts, local commits or rewritten history can block the update. Check the warning and [review the worktree](packages/gitverse/RECIPE.md#refresh-all-connected-projects) before retrying.

**Offline review cache.** Refresh preloads full diffs in the background for open requests in repositories with a space. An unchanged revision reuses its patch. Closing the last space for a repository, including its PR worktrees, clears this cache. The [local cache](packages/gitverse/RECIPE.md#refresh-all-connected-projects) holds up to 256 MiB per repository and 1 GiB in total after compression. It is unencrypted. Unsent review drafts stay in memory.

Before posting a comment or reply, submitting a review or merging, Herdr checks the source and target revisions with the provider.

After a restart, select the review in **Spaces**. Herdr restores the link to the request from local data without contacting the provider. If the saved revision is unavailable, reopen the request in **Git reviews**.

[Account setup, credentials and provider limits](packages/gitverse/RECIPE.md)

### Spaces

**Group projects by machine and folder.** Right-click a space and choose **New folder…**. Drag related spaces into it. Worktrees follow their checkout, and keyboard navigation follows the new order.

**Create a worktree.** Choose **New worktree** from the tab bar’s **+** menu or a space’s context menu. Type an existing local branch or a new name to branch from the current commit.

**Configure new worktrees.** Turn on **Settings → Look → Worktree settings** or open **Worktree settings…** from the command palette or the creation dialog. Enter one project-relative path per line under **Copy** or **Symbolic links**. Clear either list to disable it and click **Save**. These rules apply across all projects in this profile, including SSH projects and PRs. Existing worktrees stay unchanged.

<img src="packages/spaces/preview.png" alt="Trailhead with a nested worktree and agent counts, plus a folded Field notes folder with two spaces and an attention dot." width="360">

- Click **+** beside a machine to choose a directory. A folder’s **+** starts a space in that machine’s home directory and files it in the group.
- Badges count agents. Folded folders still flag waiting agents and unread replies.
- Hover over a container button to see which stacks a click will start or stop. Right-click a space for individual stack actions or **Color & Icon…**.

[Everything about spaces](docs/spaces.md)

### New Space and Remote Machines

**Open a project here or on another machine.** <kbd>Cmd</kbd>+<kbd>N</kbd> opens a space in your home folder, an existing folder or a new one. <kbd>Cmd</kbd>+<kbd>Shift</kbd>+<kbd>N</kbd> opens one on a machine you reach over SSH.

<img src="docs/screenshots/mod-remote.png" alt="Work on a machine dialog: machine build-box, folder Home (/root), run on This computer, and a Start list with Terminal, Claude Code, Codex, and Cursor." width="470">

- **Agents here, files there:** with **This computer**, agents run locally in a stand-in folder whose `AGENTS.md` tells them to work through `hc`, and the Files panel shows the machine's folder.
- **Or everything there:** choose the machine, and terminals and agents start on it.
- **Any machine `hc` reaches:** add one with **Add…** or `hc machine add my-server`.

[Everything about new spaces and remote machines](docs/remote.md)

### Agents and Limits

**Who needs you, and how much usage is left.** Agents are grouped by urgency, with Needs you first, or by space. Hover over a Codex or Cursor entry to see what is left of each limit and when it resets.

<img src="docs/screenshots/mod-agents-limits.png" alt="Trailhead agents with one waiting, one marked unread and one working through a three-step checklist." width="390">

- **Sub-agents** sit under the agent that started them, and pinned agents stay on top.
- **Mark an answer unread** by clicking an idle agent’s ring. Press **Cmd+Option+P** to visit waiting agents and unread replies, or **Cmd+Option+1–9** to jump by position.
- **Follow tasks** under Claude Code, Codex, GigaCode and Cursor CLI on macOS and Linux. Click the count to expand the list. See [Agent tasks](docs/agents.md#agent-tasks) for Codex setup and the OMP extension.
- **Close** an unpinned, read idle agent on hover or from its menu. Right-click a group for bulk actions.
- **Fold** the sidebar into a rail with **»**.

The heading and some menu items are in Russian. Usage tooltips are in English. [Everything about agents and limits](docs/agents.md)

Click a quota above Spaces or press <kbd>Cmd</kbd>+<kbd>Shift</kbd>+<kbd>U</kbd> to open [Agent Usage](docs/agents.md#agent-usage). The dashboard separates Cursor plan usage from paid requests and shows when each allowance may run out.

[GigaCode activity](docs/agents.md#gigacode-activity-and-estimates) appears in the **Agent usage** widget for a period you choose. Set the period and model prices in **Settings → Subscriptions → Set up GigaCode**. The dashboard breaks down tokens, requests, tool performance and estimated ruble costs by period and project.

### Status Bar

**The focused file at a glance.** The machine, the branch, how many agents need you, the language server and the Python environment.

<img src="docs/screenshots/mod-code-status.png" alt="Select Python environment dialog listing Automatic and the project's .venv, above the status bar showing This computer, branch main, 3 agents with 1 needing you, LSP BasedPyright, and Python 3.13.0 (.venv)." width="680">

- **LSP:** click the server's name to pick another for this project. Missing servers are marked **Not installed**.
- **Python:** pick a virtual environment from the project, browse to one, or enter a path. The choice is kept per project and machine.

[Everything about the status bar](docs/status-bar.md)

### Cursor CLI Status

**Cursor sessions in the Agents panel.** Cursor CLI doesn't tell Herdr what it's doing, so a hook does it instead: idle when a session starts, working after a prompt, done when it finishes.

<img src="docs/screenshots/integration-cursor.png" alt="A Cursor session listed under Done in the Agents panel, and Herdr's notification that Cursor finished in elevation-profile." width="360">

Herdr then spins the session's tab and tells you when it's done. On macOS, `python3 install.py --cursor` installs the hook. [Everything about Cursor CLI status](docs/cursor-status.md)

### GigaCode CLI

The [herdr-gigacode](https://github.com/Kircatle/herdr-gigacode) submodule adds **GigaCode** to the **+** menu. The Agents panel shows when the CLI is working, needs approval or has finished. The same hooks work when you type `gigacode` in a Herdr terminal.

To add GigaCode to an existing Herdr setup, you can [paste one line into your coding agent](https://github.com/Kircatle/herdr-gigacode#install-with-a-coding-agent). This keeps your current layout and shortcuts.

![GigaCode in the Atlas demo workspace with a sample prompt to test a route calculation.](https://raw.githubusercontent.com/Kircatle/herdr-gigacode/main/docs/screenshots/workspace.png)

The launcher works with any version of `gigacode` on the machine's PATH. Run `command -v gigacode` in Herdr to see which command your shell finds. The submodule pins the integration code only. Updating GigaCode itself needs no reinstall if its settings directory stays the same.

To show the GigaCode name and icon while Node.js loads, make sure `~/.local/bin` is on PATH before installing. On macOS and Linux the installer adds `~/.local/bin/herdr-gigacode` when it finds `gigacode` and the launcher name is free. **+ → GigaCode** uses this command to identify the tab before the first hook runs. You can also type `herdr-gigacode` in a terminal. A direct `gigacode` launch can show Node until the first hook.

The GigaCode integration uses JavaScript. Its installer and hooks use the Node.js runtime bundled with GigaCode or look for `node` on PATH. No npm packages are needed. Live status depends on the events your CLI supports.

**Already using Workbench?** To add just GigaCode on macOS or Linux, run these commands from the Workbench checkout. Add `--desktop-only` to the last command for a CLI without hooks.

```sh
git submodule update --init integrations/gigacode
cd integrations/gigacode/mods/herdr-gigacode
sh run-node install.js
```

**Installing Workbench and GigaCode together?** Start Herdr Desktop once, then run these commands from the Workbench root. The Workbench installer itself uses Python 3.

```sh
git submodule update --init integrations/gigacode
python3 install.py --gigacode
herdr-app do layout.switch --name code-files
```

A fresh `git clone --recurse-submodules` includes the submodule. GitHub ZIP downloads omit it, so ZIP users can follow the [standalone setup](https://github.com/Kircatle/herdr-gigacode#installation).

The integration adds a launcher to `programs.json` in Herdr's profile and merges command hooks into `~/.gigacode/settings.json`. It prints backup paths for files it replaces. Start a new session from **+ → GigaCode** and check for its entry in **Agents**. If the menu doesn't list it, check `command -v gigacode` in that space and reopen the menu after a minute. Usage limits are available for Codex and Cursor only.

**Running GigaCode over SSH?** Install the Desktop menu locally and the hooks on the remote machine.

| Machine | Working directory | Command |
| --- | --- | --- |
| Local | `integrations/gigacode/mods/herdr-gigacode` in Workbench | `sh run-node install.js --desktop-only` |
| Remote | `mods/herdr-gigacode` in a [standalone checkout](https://github.com/Kircatle/herdr-gigacode) | `sh run-node install.js --hooks-only` |

The remote installation includes the launcher. If the local menu uses `herdr-gigacode`, check `command -v herdr-gigacode` on the remote machine too. After updating Workbench, update the local submodule and remote checkout, then repeat the installation on both machines.

## The same everywhere

- **Other machines.** In a space on an SSH machine, the Files panel, the editor, Git marks, language servers and the Python picker work on that machine through `hc`. Install language servers where the project is.
- **Nothing is overwritten quietly.** A save is refused when the file changed on disk, a delete in the Files panel asks first, and the installer keeps a copy of every file it replaces.
- **Quiet in the background.** The status bar and Spaces check Git while the window is visible, and catch up when you come back.

## Keys

The [root keymap](keys.json) contains all Workbench shortcuts. The bindings use Mac keys. Each package with shortcuts also includes its own subset.

| For | Key | Copy |
|---|---|---|
| New space | <kbd>Cmd</kbd>+<kbd>N</kbd> | `"cmd-n": "mod.open:space-new"` in `global` |
| Work on a machine | <kbd>Cmd</kbd>+<kbd>Shift</kbd>+<kbd>N</kbd> | `"cmd-shift-n": "mod.open:remote"` in `global` |
| Agent Usage | <kbd>Cmd</kbd>+<kbd>Shift</kbd>+<kbd>U</kbd> | `"cmd-shift-u": "mod.open:agent-usage"` in `global` |
| Open Git reviews | <kbd>Cmd</kbd>+<kbd>Option</kbd>+<kbd>G</kbd> | `"cmd-alt-g": "mod.open:gitverse"` in `global` |
| Toggle OpenSpec in the center | <kbd>Cmd</kbd>+<kbd>Option</kbd>+<kbd>O</kbd> | `"cmd-alt-o": "code-tabs.openspec"` in `layout:code-files` |
| Next agent needing attention | <kbd>Cmd</kbd>+<kbd>Option</kbd>+<kbd>P</kbd> | `"cmd-alt-p": "agents-limits.next-attention"` in `layout:code-files` |
| Agent by position | <kbd>Cmd</kbd>+<kbd>Option</kbd>+<kbd>1–9</kbd> | `"cmd-alt-1": "agent.select:1"` through `"cmd-alt-9": "agent.select:9"` in `layout:code-files` |
| New terminal tab | <kbd>Cmd</kbd>+<kbd>T</kbd> | `cmd-t` in `layout:code-files` |
| Close the other tabs | <kbd>Cmd</kbd>+<kbd>Alt</kbd>+<kbd>T</kbd> | `cmd-alt-t` in `layout:code-files` |
| Close every tab in the space | <kbd>Cmd</kbd>+<kbd>K</kbd>, <kbd>Cmd</kbd>+<kbd>W</kbd> | `cmd-k cmd-w` in `layout:code-files` |
| Save | <kbd>Cmd</kbd>+<kbd>S</kbd>, <kbd>Ctrl</kbd>+<kbd>S</kbd> | `cmd-s` and `ctrl-s` in `mod:files-code` |
| Find in file | <kbd>Cmd</kbd>+<kbd>F</kbd>, <kbd>Ctrl</kbd>+<kbd>F</kbd> | `cmd-f` and `ctrl-f` in `mod:files-code` and `mod:files-code > Input` |
| Replace in file | <kbd>Cmd</kbd>+<kbd>Option</kbd>+<kbd>F</kbd>, <kbd>Ctrl</kbd>+<kbd>H</kbd> | `cmd-alt-f` and `ctrl-h` in `mod:files-code` and `mod:files-code > Input` |
| Toggle Search and Files | <kbd>Cmd</kbd>+<kbd>Shift</kbd>+<kbd>F</kbd> | `cmd-shift-f` in `global`, `mod:files-code` and both `> Input` sections |
| Next and previous match | <kbd>F4</kbd>, <kbd>Shift</kbd>+<kbd>F4</kbd> | `f4` and `shift-f4` in `global` |
| Older and newer queries | <kbd>Alt</kbd>+<kbd>↑</kbd>, <kbd>Alt</kbd>+<kbd>↓</kbd> | `alt-up` and `alt-down` in `mod:project-search` |
| Move to results or between fields | <kbd>↓</kbd>, <kbd>Tab</kbd>, <kbd>Shift</kbd>+<kbd>Tab</kbd> | `down`, `tab` and `shift-tab` in `mod:project-search > Input` |
| Back from a definition or reference | <kbd>Ctrl</kbd>+<kbd>-</kbd> | `ctrl--` in `mod:files-code` |
| Next and previous change | <kbd>Alt</kbd>+<kbd>F3</kbd>, <kbd>Shift</kbd>+<kbd>Alt</kbd>+<kbd>F3</kbd> | `alt-f3` and `alt-shift-f3` in `mod:files-code` |
| Next and previous change in a split diff | <kbd>F7</kbd>, <kbd>Shift</kbd>+<kbd>F7</kbd> | Handled by the comparison tab |

The editor handles <kbd>F12</kbd>, <kbd>Shift</kbd>+<kbd>F12</kbd>, <kbd>Alt</kbd>+<kbd>Left</kbd> and <kbd>Ctrl</kbd>+<kbd>Space</kbd> itself. On Linux and Windows you can use, for example, `"ctrl-shift-n": "mod.open:space-new"` under `global` and `"ctrl-shift-t": "code-tabs.new_terminal"` under `layout:code-files`. These reuse Herdr's familiar new-space and new-tab keys, and the **+** menus offer both actions too. Herdr splits a pane with <kbd>Cmd</kbd>+<kbd>D</kbd> and <kbd>Cmd</kbd>+<kbd>Shift</kbd>+<kbd>D</kbd> on macOS, and with <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>O</kbd> and <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>E</kbd> on Linux and Windows ([default keys](https://github.com/herdrdev/herdr-app/blob/v0.1.21/defaults/keys.json)).

Commands without a key are in the command palette, <kbd>Cmd</kbd>+<kbd>Shift</kbd>+<kbd>P</kbd>, and listed on each feature's page.

## Install

### Herdr Desktop

Start with **Herdr Desktop**. If you already have the app, go straight to [Download Workbench](#download-workbench).

**macOS** (Apple Silicon) and **Linux** (x86-64 or ARM64) use the upstream shell installer. macOS users can also install the Homebrew cask with `brew install --cask herdr-app`. Linux needs a graphical session and a working Vulkan driver.

```sh
curl -fsSL https://releases.herdr.dev/app/install.sh | sh
```

**Windows** (x64) uses the upstream PowerShell installer. Open a new PowerShell window afterwards to pick up the updated PATH.

```powershell
irm https://releases.herdr.dev/app/install.ps1 | iex
```

Launch Herdr once to create the profile. Keep the window open for the layout-switch command below. You can verify the two CLI commands with `herdr-app --version` and `hc --version`. [Official Herdr installation guide](https://github.com/herdrdev/herdr-app#install)

### Set up another Mac

For the full setup, open Herdr Desktop once and leave it running. Install Git, ripgrep, Python 3, Node.js 18+ and the agent CLIs you use. To get the GigaCode launcher, install `gigacode` first and put `~/.local/bin` on PATH.

```sh
git clone --recurse-submodules https://github.com/Kircatle/herdr-workbench.git
cd herdr-workbench
python3 install.py --settings --cursor --gigacode --codex-tasks --usage-online
herdr-app do layout.switch --name code-files
herdr-app status
```

This installs fifteen Workbench mods, the GigaCode mod, display and sound preferences, shortcuts and both sets of CLI hooks. The layout opens Skillshare beside the editor. Click **Skillshare** to hide it on a smaller screen.

- `--codex-tasks` enables `update_plan` for new Codex sessions launched from Herdr. It keeps custom launch commands and leaves the global Codex configuration unchanged.
- Omit `--usage-online` to leave periodic online checks off in a new Agent Usage profile. The flag enables Codex checks on this computer and connected machines, and Cursor checks on this Mac. Existing choices in **Agent Usage → Settings → Subscriptions** take priority.
- Sign in to your CLIs on the new machine. Reconnect SSH machines and verify [subscription links](docs/agents.md#agent-usage) there. Install language servers in the projects that need them and set up [your Skillshare library](docs/skillshare.md#move-a-library-to-another-computer) separately.
- Credentials, terminal sessions, project paths, account links and usage history stay on their original machine.

### Download Workbench

Run these commands in Terminal or PowerShell. Alternatively, use GitHub’s **Code → Download ZIP**, extract it, and open a shell in the folder containing this README.

```sh
git clone https://github.com/Kircatle/herdr-workbench.git
cd herdr-workbench
```

For a first install, use `python3 install.py --add` (Windows `py -3 install.py --add`) and follow [steps 3 and 4](#manual-installation) below. This copies all five packages and the layout, merges free shortcuts and lists any shortcuts it kept. It stops before writing if a mod or layout name is taken. See the [Python installer](#python-installer) for updates and optional integrations.

### Manual installation

For a first install without Python, use the file-copy tools that come with your OS. Start from the repository root. If a name is taken, give the incoming copy a new name and update its references as described in [AGENTS.md](AGENTS.md).

**1. Copy the mods and layout.** The icons and Python environment helper travel with `files-code`.

**macOS or Linux** · Terminal

`sh -c` runs the installation commands in a POSIX shell even when your terminal uses fish.

```sh
sh -c '
  set -e
  appDir="${HERDR_APP_HOME:-${XDG_CONFIG_HOME:-$HOME/.config}/herdr-app}"
  if [ ! -f "$appDir/keys.json" ]; then
    echo "Open Herdr once and check the profile path: $appDir" >&2
    exit 1
  fi
  for source in layouts/code-files.json packages/*/mods/*; do
    target="$appDir/${source#packages/*/}"
    if [ -e "$target" ] || [ -L "$target" ]; then
      echo "Name already in use: $target" >&2
      exit 1
    fi
  done
  cp -p "$appDir/keys.json" "$appDir/keys.backup-$(date +%Y%m%d-%H%M%S).json"
  cp -R packages/*/mods/* "$appDir/mods/"
  cp layouts/code-files.json "$appDir/layouts/"
  echo "Merge the Workbench shortcuts into $appDir/keys.json"
'
```

**Windows** · PowerShell

```powershell
$appDir = if ($env:HERDR_APP_HOME) {
    $env:HERDR_APP_HOME
} elseif ($env:XDG_CONFIG_HOME) {
    Join-Path $env:XDG_CONFIG_HOME 'herdr-app'
} else {
    Join-Path $env:USERPROFILE '.config\herdr-app'
}

$keys = Join-Path $appDir 'keys.json'
if (!(Test-Path -LiteralPath $keys -PathType Leaf)) { throw "Open Herdr once and check the profile path: $appDir" }
$mods = Get-ChildItem -Path '.\packages\*\mods\*' -Directory
$layout = Join-Path $appDir 'layouts\code-files.json'
if (Test-Path -LiteralPath $layout) { throw "Name already in use: $layout" }
foreach ($mod in $mods) {
    $dest = Join-Path $appDir "mods\$($mod.Name)"
    if (Test-Path -LiteralPath $dest) { throw "Name already in use: $dest" }
}
Copy-Item -LiteralPath $keys -Destination (Join-Path $appDir "keys.backup-$(Get-Date -Format yyyyMMdd-HHmmss).json") -ErrorAction Stop
foreach ($mod in $mods) {
    Copy-Item -LiteralPath $mod.FullName -Destination (Join-Path $appDir 'mods') -Recurse -ErrorAction Stop
}
Copy-Item -LiteralPath '.\layouts\code-files.json' -Destination $layout -ErrorAction Stop
Write-Output "Merge the Workbench shortcuts into $keys"
```

The default profile is `~/.config/herdr-app` on macOS and Linux, and `%USERPROFILE%\.config\herdr-app` on Windows. When using Herdr Desktop with a WSL distro, run the **Windows** instructions in PowerShell. The desktop app still loads its layout and mods from the Windows profile. [Herdr profile locations](https://github.com/herdrdev/herdr-app/blob/v0.1.21/docs/security.md#what-stays-on-disk) · [Herdr WSL settings](https://github.com/herdrdev/herdr-app/blob/v0.1.21/defaults/AGENTS.md#the-person-settingsjson)

**2. Merge the shortcuts.** Open your profile’s `keys.json` alongside the [Workbench key bindings](keys.json). Copy the individual bindings into the matching sections, including both `> Input` sections for Project Search. Add any missing section once. Keep existing assignments unless you want to replace them. [Keys](#keys) lists what each binding does.

**3. Check all fifteen installed mods.** Run `herdr-app check` on each folder you copied. For example, on macOS or Linux from the checkout, run

```sh
sh -c '
  set -e
  appDir="${HERDR_APP_HOME:-${XDG_CONFIG_HOME:-$HOME/.config}/herdr-app}"
  for mod in packages/*/mods/*; do
    herdr-app check "$appDir/mods/${mod##*/}"
  done
'
```

**4. Activate Workbench.** With Herdr running, use these commands on any platform. The file tree should appear on the left and **Spaces** on the right. Click **Skillshare** to collapse its panel.

```sh
herdr-app do layout.switch --name code-files
herdr-app status
```

**Optional settings and hooks.** Merge the [example notes](AGENTS.local.md) and [display settings](settings.json) into the matching profile files if you want them. For Cursor CLI status on macOS, follow [Cursor CLI Status](docs/cursor-status.md#install). For GigaCode, follow [GigaCode CLI](#gigacode-cli).

### Python installer

For a new gallery install, use `--add` as described [above](#download-workbench). For an existing Workbench installation or the full setup, the commands below **replace matching files and shortcuts**. They back up changed originals beside the profile and print the backup path. Check for name conflicts with other packages first, especially Agent Usage and Skillshare.

| Platform | Command |
| --- | --- |
| macOS or Linux | `python3 install.py` |
| Windows PowerShell | `py -3 install.py` (or `python install.py` with Python 3 on PATH) |

The installer uses `HERDR_APP_HOME` when set, then `$XDG_CONFIG_HOME/herdr-app`, then `~/.config/herdr-app`. Add `--settings` for display and sound preferences and `--usage-online` for the [optional online quota checks](#set-up-another-mac). On macOS, add `--cursor` for Cursor CLI status hooks. On macOS or Linux, initialize the [GigaCode submodule](#gigacode-cli) and add `--gigacode` for its launcher and status hooks. Then run `herdr-app do layout.switch --name code-files`.

### Update or switch back

After `git pull --ff-only`, run `git submodule update --init integrations/gigacode` if you use GigaCode. For a full install, repeat your installer command. For a gallery install, `--add` will stop at the existing names. Review the changes, update only your Workbench copies and merge any new shortcuts. Keep any local renames. Run the mod checks again.

Upgrading from `spaces-code`? Copy `packages/spaces/mods/spaces-sidebar` into your profile’s `mods/` and set the `spaces` block’s `content.mod` to `spaces-sidebar` if you maintain a custom layout. The full installer makes this change in `code-files` and leaves the old mod available for other layouts.

To switch back to Herdr’s default layout, run `herdr-app do layout.switch --name main`. The global key bindings apply across layouts. Restore entries from your saved `keys.json` if you want the previous shortcuts back.

### Dependencies and layout placement

- Workbench was built against Herdr Desktop 0.1.21 and herdr-core 0.1.23 and tested on macOS. Linux desktop and native Windows installations still need end-to-end testing.
- **Git and Python.** Install Git for the change marks. Several file operations and navigation helpers run `python3` by name. On Windows, check that `python3 --version` prints a version in a new terminal, even if you used `py -3` for the installer. The native Windows file tree also uses Windows PowerShell (`powershell.exe`).
- **Spaces.** [Container discovery](docs/spaces.md#what-spaces-accesses) uses a Unix shell, `find`, Docker Compose and DDEV on the project machine. Starting a stack may pull images and run project code. You can use folders and Git without container tools.
- **Worktree setup.** Automatic copies and links use Python 3 on the Linux or macOS project machine. Herdr skips tracked paths and unsafe links, preserves existing destinations and gives each copied `.env` owner-only access (`0600`).
- **Project Search.** Install ripgrep (`rg`) on each machine that holds projects you search. Search runs Git and shell commands there and reads saved files. Replace writes directly to disk. Remote searches and edits use Herdr’s connection to that machine. Search makes no calls to an online search service.
- **[OpenSpec Reader](docs/editor.md#openspec-reader).** The reader scans saved Markdown using a shell, Git, `find` and `awk` on the project machine through Herdr. Documents and Git diffs share the editor’s syntax colors, image loader and offline Mermaid renderer (local Python 3 and Node.js 20+). Web images load on request. **Ask** reads the clipboard. Sending comments uses `hc send`. **Start agent** opens a new tab with your message. The agent can edit files and share project content with its provider. **Link agent** sends no message.
- **Highlighting and language servers.** TextMate highlighting needs Node.js and a local VS Code or Cursor. Completions, hover, definitions and references use the [language tools](docs/editor.md#language-servers) on the machine that holds the project.
- **[Git reviews](packages/gitverse/RECIPE.md).** Git reads remote URLs and compares existing commits on the project machine. **Refresh** needs Git credentials there for noninteractive fetches, including in SSH spaces. The local app calls the providers’ HTTPS APIs for all known repositories. Saved accounts require local Python 3 and POSIX permissions. The profile holds server settings in `git-hosts.json` and unencrypted tokens, saved lists and compressed review data in `git-hosts-private/`. Keep these files out of shared layouts. For GitVerse, you can push a merge commit to an unprotected target with local Git 2.38+ and Git credentials. This can leave the request open on GitVerse.
- **Review worktrees.** The project machine needs Python 3, Git with `--no-lazy-fetch` support and space for the reviewed files. Preparation uses the existing Git objects without fetching or running project code. Herdr keeps the worktrees and local branches after you exit PR mode.
- **Skillshare.** Install and configure the Skillshare CLI on each machine where you use the [Skillshare panel](docs/skillshare.md). **Sync** applies changes to your tools. To publish changes to Git, open the source repository at the bottom of the panel.
- **Usage limits.** `agents-limits` runs `python3`. Codex limits come from the active session on macOS or Linux, and Cursor limits from the macOS Keychain and Cursor's API.
- **Agent Usage.** Install Node.js 18+ on each machine you want to include in the dashboard. If the macOS app cannot find Node on PATH, the local collector checks the nvm default, managed installations under `/Applications/Node.js/ARM`, `/opt/homebrew/bin` and `/usr/local/bin`.
- **Remote folders.** The remote folder picker expects a Unix shell on the machine.

### Mod packages

Choose a package to add its features to another layout. Each recipe describes the blocks, companions and permissions it needs.

| Package | Included mods |
|---|---|
| [Editor](packages/editor/RECIPE.md) | `files-code`, `markdown-editor`, `project-search`, `openspec-reader`, `code-tabs`, `new-menu-code`, `code-status` |
| [Spaces](packages/spaces/RECIPE.md) | `spaces-sidebar`, `space-new`, `remote`, `worktree-code` |
| [Agent Usage](packages/agent-usage/RECIPE.md) | `agent-usage`, `agents-limits` |
| [Git reviews](packages/gitverse/RECIPE.md) | `gitverse` |
| [Skillshare](packages/skillshare/RECIPE.md) | `skillshare` |

Copy the package’s individual mod folders into the profile’s `mods/` directory. Merge its `keys.json` if present, then check each new mod. Clone a shipped layout before editing it. For example, to install the two space dialogs when both names are free, run

```sh
sh -c '
  set -e
  appDir="${HERDR_APP_HOME:-${XDG_CONFIG_HOME:-$HOME/.config}/herdr-app}"
  cp -R packages/spaces/mods/space-new packages/spaces/mods/remote "$appDir/mods/"
  herdr-app check "$appDir/mods/space-new"
  herdr-app check "$appDir/mods/remote"
  herdr-app do layout.clone --name main --as my-layout
'
```

| Mod | Copy with it | Place it | Keys |
|---|---|---|---|
| `files-code` | `space-new` for the local home icon, `project-search` for the magnifier | the `files` block | the `mod:files-code` section |
| `markdown-editor` | `files-code` for the document buffer | the `markdown` block in the zero-height `search-commands` row | |
| `project-search` | `files-code` for opening matches and file icons | `search` in `panel-body` and the [`search-commands` row](packages/editor/RECIPE.md#built-from) | the search bindings in [Editor’s keymap](packages/editor/keys.json) |
| `openspec-reader` | `code-tabs` for switching views, `files-code` and `markdown-editor` for Markdown and navigation | `openspec-reader` beside `main` in `work-center` with `{"center":true}` | `cmd-alt-o` in `layout:code-files`, `cmd-w` in `mod:openspec-reader` |
| `code-tabs` | `new-menu-code`, `files-code` for icons | `tabs` and the left `activity-bar` column | the `layout:code-files` section, under your layout's name |
| `new-menu-code` | `code-tabs`, `space-new`, `worktree-code` | the tab bar’s **+** opens it | |
| `spaces-sidebar` | `space-new`, `remote`, `worktree-code` | the `spaces` block | |
| `worktree-code` | keep its `setup.py` helper | the hidden `worktree-settings` block or a dialog from the palette | |
| `space-new` | `remote` | none: a dialog | `cmd-n` in `global` |
| `remote` | `space-new` | none: a dialog | `cmd-shift-n` in `global` |
| `agents-limits` | | the `agents` block | `layout:code-files` in the [Agent Usage keymap](packages/agent-usage/keys.json), under your layout’s name |
| `agent-usage` | `agents-limits` for Cursor | `usage-side` above `spaces`, with `"props": {"role": "side"}` | `cmd-shift-u` in `global` |
| `gitverse` | `worktree-code` for review worktrees | open from the palette or add the 40 px `git-reviews` block below Skillshare and the hidden `git-accounts` block beside Files, as in the [recipe](packages/gitverse/RECIPE.md#built-from) | `cmd-alt-g` in `global` |
| `skillshare` | | `skillshare-toggle` in the left icon bar and `skillshare-panel` before the sidebar | |
| `code-status` | `files-code` | a new block along the bottom | |

Set a block’s content to the mod, as in `{ "mod": "files-code" }`. For the status bar, add a block such as `{ "id": "status", "type": "block", "content": { "mod": "code-status" }, "size": { "px": 28 } }`. `code-tabs` shows and hides the nodes `panel` and `panel-body`, and `spaces-sidebar` and `agents-limits` read the width of `sidebar`, so keep those ids. [code-files.json](layouts/code-files.json) shows the whole arrangement.

The layout and six of the mods started as copies of Herdr's `main`, `files`, `tabs`, `new-menu`, `spaces`, `agents` and `workspace-status`. The **New worktree** dialog adapts Herdr’s `worktree` mod. These copies don’t pick up changes Herdr makes later.

## How the repository works

The root [recipe](RECIPE.md) and [preview](preview.png) describe one layout in [layouts/](layouts). Each [package](packages) has a recipe, a preview and one or more mods under `packages/<feature>/mods/<id>/`. Herdr runs copies under `mods/<id>/` in its own profile. The editor, Search, tabs and status bar share resources under `mods/files-code/assets/`. Earlier installs can leave the previous copies under `assets/` in place.

The [installer](install.py) writes each file atomically and keeps changed originals under `herdr-workbench-backups/` next to the profile. Outside `--add` mode it also supplies missing agent notes and an empty language-server list when you have neither a current nor a legacy server configuration. The GigaCode installer keeps its own backups beside the original files.

`integrations/` holds the Cursor hook and the optional GigaCode submodule, `docs/` the feature pages and their pictures, and `third-party/` the licenses of the parts taken from others.

### Publishing to the Herdr gallery

Run `python3 -m unittest discover -s tests` to check the recipes, previews, shortcuts and installer. Push the layout and packages together to the public repository’s default branch. In GitHub’s **About → Topics**, add `herdr-layout`. The [Herdr gallery](https://herdr.dev/gallery/) lists community layouts automatically, usually within an hour. Add `herdr-mod` only if you also want the individual packages listed as mods.

For a fork, update the GitHub URL in the install prompt to point at your own default branch.

## License and credits

The Files menu adapts [Stefano Ginella’s File Explorer](https://github.com/stefanoginella/herdr-powertools/tree/1453adf04e4aeb2508a10035209891725ee2da5e/packages/file-explorer). [Apache 2.0 license](packages/editor/mods/files-code/LICENSE.txt) · [Changes and credits](packages/editor/mods/files-code/NOTICE.txt)

Workbench adapts [Stefano Ginella’s Project Search](https://github.com/stefanoginella/herdr-powertools/tree/304c7c7d6f9b4fb9772396ab18140cfa9ca62032/packages/project-search) for its file tree and editor. [Apache 2.0 license](packages/editor/mods/project-search/LICENSE.txt) · [Changes and credits](packages/editor/mods/project-search/NOTICE.txt)

Workbench adapts [sergigp’s OpenSpec Reader](https://github.com/sergigp/openspec-reader/tree/7755c354a69c2c6b285002cde878bb86e298956f) for the editor and remote workspaces. [MIT license](packages/editor/mods/openspec-reader/LICENSE.txt) · [Changes and credits](packages/editor/mods/openspec-reader/NOTICE.txt)

The Spaces panel adapts [Stefano Ginella’s Spaces Sidebar](https://github.com/stefanoginella/herdr-powertools/tree/1453adf04e4aeb2508a10035209891725ee2da5e/packages/spaces-sidebar). [Apache 2.0 license](packages/spaces/mods/spaces-sidebar/LICENSE.txt) · [Changes and credits](packages/spaces/mods/spaces-sidebar/NOTICE.txt)

The Agents list adapts [Stefano Ginella’s Agents Sidebar](https://github.com/stefanoginella/herdr-powertools/tree/1453adf04e4aeb2508a10035209891725ee2da5e/packages/mark-agents-unread). [Apache 2.0 license](packages/agent-usage/mods/agents-limits/LICENSE.txt) · [Changes and credits](packages/agent-usage/mods/agents-limits/NOTICE.txt)

Agent Usage builds on [Herdr Power Tools](https://github.com/stefanoginella/herdr-powertools/tree/fa24e0063a10eaad9db0af7bad263479c0edd4d4/packages/agent-usage) by Stefano Ginella. [Apache 2.0 license](packages/agent-usage/mods/agent-usage/LICENSE.txt) · [Changes and credits](packages/agent-usage/mods/agent-usage/NOTICE.txt)

Workbench includes the [Skillshare panel and its gallery preview](https://github.com/runkids/skillshare/tree/41be242745a2a1005016de427991a5e517f3ea0d/herdr/skillshare-mod) from runkids/skillshare under its [MIT license](packages/skillshare/mods/skillshare/LICENSE.txt). The upstream preview shows an earlier CLI version.

Several mods are adapted from Herdr. File icons come from vscode-icons, and symbol icons from VS Code's Codicons. [Herdr license](third-party/Herdr-LICENSE.txt) · [Lucide notices](third-party/LICENSE-Lucide.txt) · [vscode-icons attribution](packages/editor/mods/files-code/assets/vscode-icons/NOTICE.txt) · [Codicons attribution](packages/editor/mods/files-code/assets/codicons/NOTICE.txt)
