# Herdr Workbench

Follow a change from an OpenSpec task to an agent’s edits, a test run and a pull request in one Herdr window. Open local or SSH projects from Spaces, search saved files and review diffs beside your terminals. The right sidebar keeps agent replies and usage forecasts in view.

![Herdr Workbench with the activity bar and project files on the left, a split workspace in the center and the agent sidebar on the right](preview.png)

## What you see

Use Herdr’s theme and fonts. In the dark theme, charcoal panes sit on a darker canvas. Give the focused pane a 1 px accent border and the others a muted border. Use 10 px corners, 8 px gaps and 30 px pane headers, even with a single pane.

| Region | Size | Contents |
|---|---|---|
| Tab bar | 44 px high | The Herdr mark and name, then file, terminal and agent tabs with icons, then **+**. Tabs are 29 px high with 12.8 px labels. During review, **PR #42** or **MR #42** appears before the tabs. Hover for the branch, revision and worktree. |
| Activity bar | 40 px wide | **Files**, **Changes**, **OpenSpec**, **Skillshare** and, for a recognized origin, **Git reviews**. Active panels have an accent line. Hover for names. At the bottom, find a tab, space or agent and toggle the right sidebar. |
| Project panel | 295 px, resizable from 160 to 600 | **Files** shows the project, branch and a 13 px tree with icons and Git marks. **Search** groups matches by file here. **Changes** shows a commit field and file groups for each repository above a collapsible history graph. |
| Settings panels | 380 px each, minimum 340 | **Git accounts** and **Worktree settings** appear beside the project only when enabled in **Settings → Look**. |
| Center | Remaining width | The active tab holds editor and terminal panes. Editors have a toolbar, line numbers, a change gutter and the configured monospace font. **OpenSpec** fills the center when selected. |
| Skillshare | 400 px, resizable from 380 to 720 | A separate library panel between the center and the sidebar. It starts open. Click **Skillshare** to make room for code. |
| Right sidebar | 391 px, resizable from 44 to 480 | **Agent usage** starts at 62 px and adapts to its rows. **Spaces** and **Agents** divide the remaining list area about 59/41 above a 69 px footer. Give each list at least 90 px. |
| Status bar | 28 px high | Machine, branch or review revision, agent and blocked counts, language server, Python environment when relevant and the command palette shortcut. |

## How it behaves

### Move between projects and tabs

- **Cmd+N** opens the folder chooser. **Cmd+Shift+N** lets you run a terminal or agent here or on an SSH machine while Files shows the remote project. A folder’s **+** starts a space in that machine’s home directory and files it in the group.
- Drag spaces into folders or reorder them on their machine. Nest worktrees under their checkout. Show agent counts, unusual branches, ahead/behind counts and container controls. A folded folder flags waiting agents and unread replies. Below 160 px, show space icons and numbered agents on a rail. Hiding and restoring the sidebar preserves its width.
- The tab bar’s **+** offers terminals, installed agents by number, spaces and worktrees. From an editor, **Cmd+T** opens a shell in the space’s last terminal directory, falling back to the file’s project folder on the same machine. In a review, it opens a shell in the review worktree.
- Scroll over tabs to switch, drag to reorder, middle-click to close and right-click for bulk actions. **Cmd+Option+T** closes the other tabs. **Cmd+K**, then **Cmd+W**, closes all. Confirm before ending programs in bulk or closing the last tab in bulk. Remember Files, Search, Changes or a closed panel per space.
- Right-click a terminal or editor for clipboard actions, Select All and Find. Keep pane controls in the terminal menu. The editor also offers Cut, Copy Path, Save and available symbol navigation commands. Click the status bar pickers to change language tools for the project and machine.

### Find, edit and compare files

- Click a file to reuse a dim, italic preview tab. Double-click, edit or drag it to the tab bar to keep it. Right-click tree entries for file operations. Confirm moves and deletions. **Cmd+click** a terminal path with a line and column to open or focus a pinned file tab. Use **Ctrl+click** on Linux and Windows.
- Save local and remote files on focus change by default. **Settings → Look → Auto Save** also offers a one-second delay, window change and Off. **Cmd+S** or **Ctrl+S** saves immediately. Restore drafts on reopen and refuse a save if the disk copy changed.
- **Cmd+F** or **Ctrl+F** searches the current buffer, including unsaved edits. Expand the arrow or use **Cmd+Option+F** or **Ctrl+H** to replace. Support case, whole words and regex captures. Keep replacements undoable and respect Auto Save.
- Click the **Files** magnifier to search saved files on the tree’s machine. **Cmd+Shift+F** toggles Search and Files and can start with one selected line. Click a result or use **F4** and **Shift+F4** to open matches. Preview replacements, confirm **Replace All** and offer **Undo replace**. **Esc** in Search or **×** clears the query and returns to Files.
- Hover over a symbol for documentation. **Ctrl+Space** requests completions, **F12** jumps to a definition and **Ctrl+Minus** or **Alt+Left** returns. **Shift+F12** groups references by file below the symbol. Click to preview, double-click or press Enter to open and press Esc to close.
- Click a gutter mark or use **Alt+F3** and **Shift+Alt+F3** to review changes. Show committed lines in red and edits in green. Reverting here is undoable. **Esc** closes the review.
- Under **Changes**, click a file to open a read-only split diff. Keep wrapped lines aligned as both sides scroll together. Stage or unstage a block of modified text with **+** or **−** between the columns. Confirm before discarding changes on disk or committing all files. Expand a commit to review its files.

### Read Markdown and work from a spec

- Open Markdown as a formatted page. Click a line to edit its source, toggle a task or edit a table cell. **Source** shows the same buffer. Highlight fenced code, render Mermaid diagrams offline and load web images only on request. Standalone Mermaid files also open as diagrams.
- Open PNG, JPEG, GIF, WebP and SVG images in file tabs. Zoom, fit the image or switch backgrounds to check transparency. For editable SVG files, switch between **Source** and **Preview** to see unsaved changes.
- Toggle **OpenSpec** with the activity bar or **Cmd+Option+O**. Keep the side panels in place. Show **Active**, **Specs** and **Archived** beside the document on wide screens. **Open file** takes the document to the editor. Selecting a tab returns to it.
- Use **Git diff** to compare the selected document between a branch or commit and HEAD. Show changed blocks with their surrounding scenario, syntax colors, images from each revision and diagrams. Hover a block and click the comment icon to quote it. **Read** or **Esc** returns to the document.
- From **Specs**, follow **View change** or choose among related changes. Suggest **Explore…**, **Implement…** or **Verify…** based on task progress. Preview and edit the first message before **Start agent**. **Link agent** connects an existing session without sending anything. Show its status and a shortcut to its tab.

### Review pull and merge requests

- Click **Git reviews** or press **Cmd+Option+G**. Match the project’s origin to GitHub, GitLab, Bitbucket Cloud, Bitbucket Data Center or GitVerse. Open **Git accounts** from **Settings → Look**, the palette or **Accounts…** in the dialog. Save one account per site for all spaces in this profile.
- **Discussion** shows the description, reviews and replies. **Diff** defaults to all changes. **Commits** lets you select an incoming commit. Compare an update with **View diff** or **View changes** on GitVerse. GitVerse also supports comparisons from a prior review. Keep historical views read-only.
- **Open in Files** shows the reviewed tree, including deleted files. **File** shows additions and deletions in context. **Open in Changes** lists changed files and opens **Split** for a side-by-side diff. Use **F7** and **Shift+F7** to move between changes. Click a comment count in the comparison header to reach the next comment. Click a comment or reply to fold it.
- Select any line in **File** or either side of **Split**. **Send comment** checks the revision before publishing. Keep failed drafts. Offer **Post in discussion** with the location and short commit ID only after a 400 or 422 rejection. Never repost automatically.
- **Start review** and **Add to review** queue comments and replies in memory. **Finish review** previews them. **Submit review** publishes the comments. Use **Review…** to return to the discussion, approve, request changes or confirm a merge. **Branches** manages remote branches and opens new requests.
- **Refresh** in the dialog or Changes fetches connected origins and updates open requests and discussions across known repositories. Show local timestamps and the age of saved lists. Load **Closed** and GitLab’s **Merged** on demand. See [Git reviews](packages/gitverse/RECIPE.md) for provider differences, saved pages and cache limits.

### Set up worktrees and resume reviews

- Create a worktree from **+** or the space menu. **Settings → Look → Worktree settings** controls new worktrees across this profile, including reviews. Before opening untrusted code, clear **Copy** to omit the default root `.env` copy, clear **Symbolic links** to omit the default `.venv` and `venv` links, then click **Save**. Existing worktrees keep their files and links.
- Opening a request in Files or Changes creates a local branch and separate worktree at the reviewed commit on the project machine. Start a shell there automatically in a new space. If preparation fails, show the available read-only diff in the original space without a shell. Retry when the user asks for a terminal.
- In Files and Changes, switch between **PR #42** (**MR #42** on GitLab) and **Worktree**. **Edit** opens the working file. Click the request number in the editor to return to the full comparison. File operations, Search, Replace and local commits act on the worktree without pushing the branch.
- In Files, **Edit .env** opens the private copy. **Save** or **Cmd+S** updates it. If the untracked root file is available, **Copy… → Copy once** adds a missing copy. Exclude the file and temporary copies from review searches and staging. Block commits in Changes if a private environment file is staged.
- After a successful fetch and revision check, fast-forward a clean review worktree in its existing space. Preserve its branch name, folder and setup files. Skip the update on local edits, drafts, local commits or divergent history. Show the reason.
- Select the original space in **Spaces**. Keep the review space, tabs, running processes and worktree. Resume from **Spaces** or by opening the same revision. Where no worktree is available, **Local** in Files restores the project tree.

### Follow agents and manage skills

- Pin agents above groups sorted by urgency or space. A working agent spins every 900 ms. A blocked agent shows **Needs you** or **!**. A done agent shows a solid dot until viewed, then an idle agent shows a hollow ring. Click to focus or peek at a helper, hover for Codex or Cursor limits and right-click for actions.
- Click an idle ring to mark an answer unread. Clear it by clicking the dot or returning from another pane. **Cmd+Option+P** visits waiting agents and unread answers. **Cmd+Option+1–9** follows the list order. Show the current task under matching local sessions. Click the count to expand the list.
- Click **Agent usage** to fold the widget to 30 px. Click a reading or use **Cmd+Shift+U** for forecasts and usage by machine, project and model. Keep Cursor plan usage separate from paid spending. Show GigaCode activity and estimated costs when its data and rates are available.
- Toggle **Skillshare** independently of Files. Inspect a skill before installing it. **Sync** applies changes to configured tools. Use the repository footer for separate Git actions.

## Built from

### Install this build

The [layout](layouts/code-files.json) combines **15 mods in five packages**. The names below are the directories to copy into the Herdr profile’s `mods/`.

| Package | Mod directories |
|---|---|
| [Editor](packages/editor/RECIPE.md) | `files-code`, `project-search`, `markdown-editor`, `openspec-reader`, `code-tabs`, `new-menu-code`, `code-status` |
| [Spaces](packages/spaces/RECIPE.md) | `spaces-sidebar`, `space-new`, `remote`, `worktree-code` |
| [Agent Usage](packages/agent-usage/RECIPE.md) | `agent-usage`, `agents-limits` |
| [Git reviews](packages/gitverse/RECIPE.md) | `gitverse` |
| [Skillshare](packages/skillshare/RECIPE.md) | `skillshare` |

1. Read the active Herdr profile’s `AGENTS.md` and any `AGENTS.local.md`, then the package recipes and files. Explain [file, program and network access](#watch-out) before copying. If a name is taken, rename the incoming copy and update all references, paths, commands and bindings.
2. Copy each `packages/*/mods/*` directory directly into the profile’s `mods/`, including assets, licenses and helpers. Keep `files-code/assets/`, `markdown-editor/media.py` and `worktree-code/setup.py` in their respective mods.
3. Copy `layouts/code-files.json` into `layouts/`. Merge the root [keys.json](keys.json) once by section, keeping occupied shortcuts unless the user approves a replacement. Report skipped shortcuts. Leave settings, hooks and optional integrations alone.
4. Run `herdr-app check` on each installed mod folder. After all fifteen pass, run `herdr-app do layout.switch --name code-files` using the chosen layout name. Check `herdr-app status` and [test the window](#done-when).

After review, [the installer](install.py) can perform steps 2 and 3 with `python3 install.py --add`. It reports occupied shortcuts and stops before writing on name conflicts. Keep the recipe and gallery PNG in the repository. Settings uses the separate illustration at `mods/code-tabs/workbench.svg`.

### Rebuild the window

Build the root as a column. The tree shows node IDs and their content. Herdr supplies the `pane` header and `workspace-chrome` footer, the `picker`, `machine-add` and `worktree` dialogs, and icons from the shipped `files` and `changes` mods. Respect Herdr’s `workspace.panels` choices for the Files and Changes buttons.

```text
root
  workspace-header (row)
    tabs              code-tabs
  work-body (row, padding and gap 8)
    activity-bar (column, fixed width)
      panel-tools       code-tabs (120 px, rail "panels")
      skillshare-toggle code-tabs (40 px, rail "skillshare")
      git-reviews       gitverse (40 px, rail true)
      workspace-tools   code-tabs (rail "workspace")
    panel
      panel-body (stack, files active)
        files         files-code
        changes       files-code (sourceControl true)
        search        project-search (back to files)
    git-accounts      gitverse (hidden, accounts true, sidebar true)
    worktree-settings worktree-code (hidden, settings true, sidebar true)
    work-center (stack, main active)
      main            active tab with pane headers
      openspec-reader openspec-reader (center true)
    skillshare-panel
      skillshare      skillshare
    sidebar
      sidebar-lists
        usage-side    agent-usage (role "side")
        spaces        spaces-sidebar
        agents        agents-limits
      sidebar-footer  workspace-chrome (footer true)
  status              code-status
  search-commands (row, 0 px)
    search-keys       project-search (keys true)
    search-editor     files-code (searchBridge true)
    markdown          markdown-editor
```

### Connect the panels

- Use GPUI views with `theme()`, `settings()`, `layout()`, `spaces()`, `panes()` and `focused()`. Route commands via `nextCommand()`. Use `run()` for tab and space actions and `layout.select`, `layout.show`, `layout.hide`, `layout.toggle` and `layout.resize`. Share document and tab state with `shared()` and `setShared()`.
- `files-code` renders the tree by default, an editor with `{root, on, file}` or the language server picker with `{serverPicker}`. Use `tab.new`, `pane.focus`, `watchFolder`, `readTextFile` and `writeTextFile` with expected contents. `code-status` opens the Python picker with `{pythonProject}`. Keep the Python helper, vscode-icons for files, Codicons for symbols and Herdr’s program icons.
- Keep the zero-height row mounted even when the panel is closed. `search-keys` shows Search. `search-editor` opens matches, terminal links, OpenSpec documents and Git comparisons. `markdown-editor` renders file tabs and read-only OpenSpec documents and diffs. Keep editable Markdown in the tab’s native buffer. Set `"link_handlers": ["files-code"]` at the root. See the [listener props](packages/editor/RECIPE.md#built-from).
- Keep `git-reviews` mounted for account commands and background work. Match cached remotes to accounts again when accounts change. Use saved commit IDs on the project machine to compare revisions. If unavailable, request the diff from the provider and verify the revision. [Git reviews](packages/gitverse/RECIPE.md#built-from) describes cache ownership, provider calls and restoring review spaces.
- Use `openOverlay()` for tab menus, confirmations and `new-menu-code` with `knownAgents()`. Open `space-new` or `remote` for new spaces. The latter accepts `{machine, there}` from `spaces-sidebar`. Keep folder membership in `space.folders` and match navigation order with `space.move`.
- Both `new-menu-code` and `spaces-sidebar` open `worktree-code` with `{action: "new"}`. Share its setup helper and rules with Git reviews. The `git_accounts` and `worktree_settings` switches reveal their respective blocks. The `auto_save` choice defaults to `on_focus_change`.
- Set `"terminal_menu": "agents-limits"` on the root. Pass the clicked terminal and pane to its menu. Check focus before running clipboard and search commands. Use `agents()` and `terminals()`, publish `setAgentOrder()`, keep local marks in `agents.unread`, peek with `terminal.peek` and pin with `hc label`.
- `agent-usage` provides the dashboard, settings and compact limits dialog. Initially hide Claude, Copilot and Antigravity via `hiddenQuotas`. The `skillshare` panel follows the focused project and runs the Skillshare CLI.

## Watch out

Keep the node IDs above. Tabs need `work-center`, `panel` and `panel-body`. Both sidebar lists measure `sidebar`, and the Skillshare button toggles `skillshare-panel`.

### Files, commands and network access

- **Editor.** Project operations use `exec`, `hc`, Git, Python 3 and shell commands. Files lists up to 500 entries per folder and 5,000 in total. Run language servers on the project machine. TextMate highlighting uses Node.js and local VS Code or Cursor grammars. Changes reads status, history and diffs. Stage updates the index. Discard writes to disk. Commit runs Git and configured hooks.
- **Search.** Git, a shell and ripgrep (`rg`) read saved files on the project machine through Herdr. Replacements write there and apply to listed matches only, up to 2,000 results and 500 matching lines per file. Local context menus check installed apps and can launch the selected one.
- **Images and diagrams.** Local Python 3 runs `markdown-editor/media.py`. Images can come from project files, Git objects or, on request, HTTP and HTTPS URLs. SSH images use Python 3 via `hc exec`. Previews use the local profile’s `cache/markdown-editor/`. The bundled Mermaid renderer runs locally with Node.js 20+.
- **OpenSpec.** Read saved Markdown in `openspec/` with a shell, Git, `find` and `awk` on the project machine. Watch local files and poll remote projects through Herdr. **Ask** checks the clipboard. Sending comments runs `hc send`. Without the editor providers, the standalone reader can use local `mmdc`.
- **Start agent** sends the first message to a new tab on the project machine or a local agent working through `hc` in a mapped SSH project. The agent can edit files and send project content to its provider. Choosing a mode changes the message and leaves permissions unchanged.
- **[Spaces](docs/spaces.md#what-spaces-accesses).** Discover Git, Docker Compose and DDEV projects with shell commands on project machines. Starting containers may download images and run project code. Local menus check app preferences and Obsidian vault paths, launch chosen apps and open service URLs. Imported icons go into the profile. The remote browser expects a Unix shell. Local agents working remotely get instruction files under `~/.herdr/remote/`.
- **Agents.** Python 3, a shell and local process information (`lsof` on macOS, `/proc` on Linux) match task files and transcripts to terminals. Turn off **Agent tasks** in the sort menu to stop those reads. For eligible local Cursor sessions, Agents uses macOS Keychain to query Cursor’s API independently of dashboard settings. Keep [optional helpers](docs/agents.md#agent-tasks) out of gallery installs.
- **Agent Usage.** Node.js 18+ reads session data locally and on connected machines. History lives under `~/.local/state/herdr-usage`. Hiding a quota leaves collection enabled. Online checks in the dashboard are optional.
- **Skillshare.** Its CLI, Git and shell commands can modify the library, tool targets and source repository on the selected machine. The panel checks GitHub and configured sources for updates. Ordinary **Sync** leaves Git publishing to a separate action.

### Git reviews and worktree access

- **Worktree setup.** Python 3 on the Linux or macOS project machine [copies the untracked root .env](packages/gitverse/RECIPE.md#use-a-development-env-file) with mode `0600` and links existing `.venv` and `venv` directories by default. Skip tracked paths and unsafe links. Preserve existing destinations. **Code run there can read copied secrets and change the shared environment.** Review [Worktree settings](packages/spaces/RECIPE.md#worktree-settings) before opening untrusted code. Terminal commands can still stage secrets.
- **Review spaces.** Python 3 and Git with `--no-lazy-fetch` create a local `herdr/pr-…` or `herdr/mr-…` branch and a [separate checkout](packages/gitverse/RECIPE.md#run-the-app-from-a-review) under `worktrees.directory`, by default `~/.herdr/worktrees`. Preparation uses existing Git objects without fetching or running project code. The new space starts a shell on the project machine, including SSH hosts. The user starts the app and stops any running services.
- **Git operations.** Discover remotes with `git config --local`. Read revisions with Git log, merge-base, rev-list, diff-tree, diff, ls-tree and cat-file. Selecting an earlier GitVerse comparison can fetch missing commit IDs from a verified origin without moving refs. **Refresh** runs noninteractive `git fetch` with Git credentials on each connected project machine. Update `refs/remotes/origin/*` without fetching tags or pruning. A fast-forward updates only the review checkout and its index.
- **Provider accounts.** The local app uses HTTPS and saved tokens to read requests and missing diffs, verify revisions, publish feedback, merge requests and change remote branches. **Refresh** can contact multiple providers. GitVerse can also use local Python 3 and Git to fetch both branches and push a confirmed merge with local Git credentials.
- **Local storage.** Save servers in `git-hosts.json`. Local Python 3 checks POSIX permissions on tokens in `git-hosts-private/`. Keep credentials, saved lists and the compressed cache of open requests, discussions and full diffs out of shared layouts. **These files are unencrypted.** Cache up to 256 MiB per repository and 1 GiB in total after compression. Clear the cache after the last associated space closes. Unsent review drafts stay in memory and disappear on restart.

## Done when

- All fifteen mods pass Herdr’s checks. Switch to Workbench and back with `layout.switch` without losing terminals.
- Preview two files, keep the second, edit and save it. Review its change, split a terminal below it and run a test. An external edit blocks a stale save.
- Open Search from Files and with the panel hidden. Step through two matches in the editor. Check that **×** restores Files even with an empty query.
- In OpenSpec, compare a document with its previous commit. Check syntax colors, a local image and a Mermaid diagram, then use **Open file** and return to the same document.
- Switching spaces restores each left panel. Folding **Agent usage** keeps Spaces usable. The Skillshare button toggles only its own column.
- Switch between projects with a supported `origin` and an unknown host. Check that only the first shows Git reviews and that Cmd+Option+G still opens the dialog in both. Verify that saved Git accounts are available across spaces.
- In a test project, use **Refresh** to update `origin/*` and reload the request list. Reopen a saved request with both commits available and verify that the diff opens without an API call. Navigate the split diff and return to the original project via **Spaces**. Check that its branch and staged files are unchanged.
- Advance a test PR and refresh. Verify that its existing space and worktree move to the new commit. Repeat with a local edit or pending draft and check that the worktree stays at the previous commit.
- Open a review locally and over SSH. Check that each new review space starts with a terminal at the reviewed commit. Press Cmd+T to open another. Make a local edit and check it in **Changes → Worktree**. Check that the PR diff still shows the reviewed commit. Exit and verify that the original space, panel and tab return. Resume from **Spaces** after a restart and check that the same revision opens without a provider request.
- A working agent spins, a blocked one draws attention and selecting a finished one clears its done dot.
