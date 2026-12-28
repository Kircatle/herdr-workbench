# Herdr Workbench

Open a file from the tree, review the lines an agent changed and run the tests in a terminal split below the editor. Files, terminals and agents share a tab bar. On the right, see which projects are open, which agents need you and how long your usage limits may last.

![Herdr Workbench](preview.png)

## What you see

Use Herdr’s theme and fonts. In the dark theme, charcoal panes sit on a darker canvas. Give the focused pane a 1 px accent border, the others a muted border. Use 10 px corners, 8 px gaps and 30 px pane headers, even with a single pane.

- **Top, 44 px.** The Herdr mark and name, a flexible row of 29 px tabs with icons and 12.8 px labels, then **+**. The bar replaces the system title bar.
- **Left icon bar, 40 px.** Files, Changes, OpenSpec and Skillshare sit at the top. The tab picker and right sidebar toggle sit at the bottom. Show names on hover and mark active panels with an accent line. The bottom button hides the entire right sidebar and restores it at its previous width.
- **Left, 295 px, adjustable from 160 to 600.** Files shows the project, branch and a 13 px tree with file icons and Git marks. Search groups matches by file in the same panel. Changes shows Source Control with a commit field and file groups for each repository above a collapsible history graph.
- **Center, remaining width.** The active tab holds real terminal and editor panes. The editor uses the configured monospace font, line numbers, a change gutter and a toolbar. Skillshare opens alongside it in a separate 400 px column, adjustable from 380 to 720.
- **Right, 391 px, adjustable from 44 to 480.** The **Agent usage** widget starts at 62 px and adapts to its rows. Spaces and Agents divide the remaining list area about 59/41 above a 69 px footer. Give each list at least 90 px.
- **Bottom, 28 px.** Show the machine, branch, agent and attention counts, language server, Python environment when relevant and the command palette shortcut.

## How it behaves

- Click a file to reuse one dim, italic preview tab. Double-click, edit or drag it to the tab bar to keep it. Right-click tree entries for file operations. Confirm moves and deletions. Save local and remote files when the editor loses focus by default. Add **Auto Save** to the layout options in Settings → Look, with choices for a one-second delay, focus change, window change and Off. Cmd+S or Ctrl+S saves immediately. Restore unsaved drafts when files reopen and refuse a save if the disk copy changed.
- Open Markdown in the rendered view with syntax highlighting in fenced code blocks. Click a line to edit its Markdown, toggle tasks and edit tables in place. Show local images automatically and load web images on request. **Source** returns to the same buffer.
- Render Mermaid blocks and `.mmd` or `.mermaid` files using the bundled Mermaid library in local Node.js 20+. Cache static SVG previews locally and show them with the native image loader.
- Right-click a terminal or editor to copy, paste, select all or find text. Keep pane controls in the terminal menu. In the editor, also offer Cut, Copy Path, Save and available symbol navigation commands.
- In the editor, Cmd+F or Ctrl+F searches the current buffer. Expand the arrow or press Cmd+Option+F or Ctrl+H to replace one match or all matches. Support case, whole words and regex captures. Keep replacements undoable and respect Auto Save.
- Cmd+click a terminal path like `src/main.py:42:7` to open the file at that line and column. Use Ctrl+click on Linux and Windows. Pin the tab and reuse it on the next jump to the same file.
- Click the Files magnifier to search the tree’s project on its machine. Cmd+Shift+F toggles Search and Files and can start with a single line of selected text. Click a result or press F4 or Shift+F4 to select a match in the editor. Preview replacements, confirm Replace All and offer Undo. Press Esc in Search or click **×** to clear the query and return to Files.
- Hover over a symbol for documentation. Ctrl+Space requests completions, F12 jumps to a definition and Ctrl+Minus or Alt+Left returns. Click a gutter mark or use Alt+F3 and Shift+Alt+F3 to review changes. Show committed lines in red and edits in green. Reverting a change is undoable. Esc closes the review.
- Press Shift+F12 to show a panel below the symbol with references grouped by file. Click a reference to preview it. Double-click or press Enter to open it. Esc closes the panel.
- Toggle **OpenSpec** in the center with its button or Cmd+Option+O. Leave the side panels as they are. Show a list beside the document on wide screens. **Open file** takes the document to the editor. Selecting a tab returns to it.
- From **Specs**, follow **View change** or choose among related active changes. Offer **Explore…**, **Implement…** or **Verify…** based on task progress. Let the user edit the first message before starting an agent or link an existing session without sending anything. Show its status and a shortcut to its tab.
- Click **Changes** and select a file to open a read-only side-by-side comparison in a tab. Keep wrapped lines aligned as both sides scroll together. Stage or unstage a block with **+** or **−** between the columns. Confirm before discarding changes on disk or committing all files. Expand a commit to review its files.
- Scroll over tabs to switch, drag to reorder, middle-click to close and right-click for bulk actions. Confirm before ending programs in bulk. Remember Files, Search, Changes or a closed panel per space. Cmd+T opens a terminal from the editor in the space’s last terminal directory. **+** offers terminals, installed agents by number, spaces and worktrees.
- Group spaces in foldable folders on each machine. Nest worktrees under their checkout. Drag to file or reorder. Show agent counts, unusual branches, ahead/behind counts and container controls. A folded folder flags waiting agents and unread replies. Below 160 px wide, keep the space icons on a rail.
- Cmd+N opens the folder chooser. Cmd+Shift+N lets terminals run here or on a remote machine while Files shows the remote project. A folder’s **+** starts a space in that machine’s home directory and files it in the group.
- Pin agents above groups sorted by urgency or space. Blocked agents show **Needs you** or a compact **!**. Working agents have a spinner that turns every 900 ms. Done shows a solid dot until viewed, then idle shows a hollow ring. Click to focus or peek at a helper, hover for Codex or Cursor limits and right-click for row actions. Below 160 px the Agents list becomes a numbered rail.
- Click an idle ring to mark an answer unread. Clear it by clicking the dot or returning from another pane. Cmd+Option+P visits waiting agents and unread answers. Cmd+Option+1–9 follows the list order. Show the current task under local agents with a matching session. Click the count to expand the list.
- Click **Agent usage** to fold the widget to 30 px. Click a reading or press Cmd+Shift+U for forecasts and usage by machine, project and model. Keep Cursor plan usage separate from paid spending. Click the status bar pickers to change language tools per project and machine. Toggle Skillshare independently of Files to inspect and sync skills.

## Built from

### Install this build

1. Follow the active Herdr profile’s `AGENTS.md`. Review the files and explain program, file and network access below before copying. If a name is taken, rename the incoming layout or mod and update all references, paths and bindings.
2. Copy each folder matching `packages/*/mods/*` directly into the profile’s `mods/`. The four packages are [Editor](packages/editor/RECIPE.md), [Spaces](packages/spaces/RECIPE.md), [Agent Usage](packages/agent-usage/RECIPE.md) and [Skillshare](packages/skillshare/RECIPE.md). Keep `files-code/assets/` inside its mod.
3. Copy `layouts/code-files.json` into the profile’s `layouts/`. Merge the repository’s root `keys.json` by section, keeping existing shortcuts unless the user approves a replacement. Leave settings, hooks and optional integrations alone.
4. Run `herdr-app check` on each installed mod folder. After all thirteen pass, run `herdr-app do layout.switch --name code-files` using the chosen layout name. Check `herdr-app status` for errors.

After review, [the installer](install.py) can perform steps 2 and 3 with `python3 install.py --add`. It reports occupied shortcuts and stops on name conflicts. Keep the recipe and gallery PNG in the repository. Settings shows the separate illustration at `mods/code-tabs/workbench.svg`.

### Rebuild the window

Build the root as a column. The tree shows node IDs and their content. Herdr supplies `workspace-chrome` and `pane`.

```text
root
  workspace-header (row)
    tabs              code-tabs
  work-body (row, padding and gap 8)
    activity-bar (column, fixed width)
      panel-tools       code-tabs (rail "panels")
      skillshare-toggle code-tabs (rail "skillshare")
      workspace-tools   code-tabs (rail "workspace")
    panel
      panel-body (stack, files active)
        files         files-code
        changes       files-code (sourceControl true)
        search        project-search (back to files)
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

- Use GPUI views, `theme()`, `settings()`, `layout()`, `spaces()`, `panes()` and `focused()`. Route keys via `nextCommand()`. Use `run()` for tab and space commands and `layout.select`, `layout.show`, `layout.hide`, `layout.toggle` and `layout.resize`. Share document and tab state via `shared()` and `setShared()`.
- `files-code` renders the tree by default, an editor with `{root, on, file}` or the server picker with `{serverPicker}`. Use `tab.new`, `pane.focus`, `watchFolder`, `readTextFile` and `writeTextFile` with expected contents. `code-status` opens the Python picker with `{pythonProject}`. Include the Python environment helper, vscode-icons for files, Codicons for symbols and Herdr’s program icons.
- Mount `markdown-editor` in the zero-height row to provide the rendered view inside `files-code` tabs. Keep edits in the tab’s existing native editor state.
- Keep both command listeners visible even when the panel is closed. `search-keys` shows Search and `search-editor` opens matches and terminal links in file tabs. Set `"link_handlers": ["files-code"]` on the layout root. Use the [Editor recipe](packages/editor/RECIPE.md#built-from) for the listener props and keep the file icons in `mods/files-code/assets/vscode-icons/`.
- Use `openOverlay()` for `code-tabs` menus and confirmations, `new-menu-code` with `knownAgents()`, `space-new` and `remote`. The latter accepts `{machine, there}` from `spaces-sidebar`. Keep folder membership in `space.folders` and match navigation order with `space.move`. Use Herdr’s `worktree` and `machine-add` dialogs.
- Set `"terminal_menu": "agents-limits"` on the layout root. Pass the clicked terminal and pane to its menu. Check focus before running clipboard and search commands.
- Feed `agents()` and `terminals()` to `agents-limits`. Publish `setAgentOrder()`, keep local marks in `agents.unread`, peek at helpers with `terminal.peek` and write pins with `hc label`. Use `agent-usage` for the dashboard, settings and compact limits dialog. Initially hide Claude, Copilot and Antigravity via `hiddenQuotas`. The `skillshare` panel follows the focused project and runs the Skillshare CLI.

## Watch out

- Keep the node IDs above. The tabs need `work-center`, `panel` and `panel-body`, both lists measure `sidebar` and the Skillshare button toggles `skillshare-panel`.
- The tree caps each folder at 500 entries and the total at 5,000. Project operations use `exec` and `hc`, Git, Python 3 and shell commands. The remote browser expects a Unix shell. Local agents working remotely get instruction files under `~/.herdr/remote/`. Run language servers on the project machine. TextMate highlighting uses Node and local VS Code or Cursor grammars.
- Search runs Git, a shell and ripgrep (`rg`) on the project machine. It reads saved files and writes replacements there. Remote projects use Herdr’s connection. Search has no external web service. The local result menu checks available apps and can launch the selected one.
- OpenSpec reads `openspec/` through a shell, Git, `find` and `awk` on the project machine. It watches local files and polls remote projects through Herdr. **Ask** checks the clipboard. Sending a comment runs `hc send`. Optional `mmdc` renders diagrams locally.
- **Start agent** passes the first message to a new Herdr tab. The agent runs on the project machine or works through `hc` from a local folder mapped to an SSH project. It can edit files and send project content to its provider. Mode selection changes the message and leaves permissions unchanged.
- Changes reads Git status, history and diffs on the project machine. Staging updates the index. Discard writes to the working tree. Commit runs Git and any configured commit hooks. The panel never pushes.
- [Spaces](docs/spaces.md#what-spaces-accesses) runs Git, shell commands, Docker Compose and DDEV discovery on project machines through Herdr. It scans for container files and watches local Git metadata. Starting containers may download images and run project code. Local menus check app preferences and Obsidian vault paths, launch chosen apps and open service URLs. Imported icons are copied into the profile.
- The Agents list uses Python 3, a shell and local process information (`lsof` on macOS, `/proc` on Linux) to match task files and transcripts to terminals. Turn off **Agent tasks** in the sort menu to stop those reads. Keep [launcher changes and optional helpers](docs/agents.md#agent-tasks) out of gallery installs.
- Agent Usage runs Node 18+ to read session data locally and on connected machines. It caches history under `~/.local/state/herdr-usage`. Hiding a quota leaves collection enabled. Online provider checks are optional in the dashboard. Independently, the Agents panel uses the macOS Keychain to query Cursor’s API for eligible local Cursor sessions.
- Skillshare checks GitHub and configured sources for updates. Its Sync action updates tools. Publishing to Git requires a separate action.

## Done when

- All thirteen mods pass Herdr’s checks. Switch to Workbench and back with `layout.switch` without losing terminals.
- Preview two files, keep the second, edit and save it. Review its change, split a terminal below it and run a test. An external edit blocks a stale save.
- Open Search from Files and with the panel hidden. Step through two matches in the editor. Check that **×** restores Files even with an empty query.
- Switching spaces restores each left panel. Folding **Agent usage** keeps Spaces usable. The Skillshare button toggles only its own column.
- A working agent spins, a blocked one draws attention and selecting a finished one clears its done dot.
