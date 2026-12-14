# Workbench Editor

Open a file beside its terminal, follow a definition and review a change without leaving Herdr. Source files, shells and agents share a tab bar. Pick a language server or Python environment in the status bar.

![Workbench Editor](preview.png)

## What you see

The 44 px header holds rounded 29 px tabs, a **+** menu and **Files** and **Changes** buttons. A working agent spins, blocked and done agents have dots in their respective theme colors, and idle agents have no indicator.

On the left, a 295 px panel shows the branch and a tree of 28 px rows with file icons and Git marks. The central editor uses the terminal font and shows change markers beside line numbers. The 28 px footer shows the machine, branch, agent counts and available pickers.

## How it behaves

- Click to preview a file in a reusable italic tab. Type, double-click or drag it onto the bar to keep it. Drag tabs to reorder. Right-click for bulk closing. Cmd+T opens a shell in the space’s last terminal folder when available.
- Hover over a symbol for documentation. Ctrl+Space suggests completions, F12 follows a definition and Alt+Left returns. Cmd+S or Ctrl+S saves. Reopening a file restores its draft.
- Click a change marker or press Alt+F3 to compare committed lines in red with current lines in green. Revert is undoable. Esc closes the comparison.

## Built from

Copy all four folders under `mods/` into the profile’s `mods/`. Merge free shortcuts from `keys.json`, adapting `layout:code-files` to the destination layout. Check each folder with `herdr-app check`.

- Put `code-tabs` in `tabs`. It calls `tab.new` and opens `new-menu-code` with agents from `knownAgents()` and Herdr’s `worktree` dialogs.
- Inside `panel`, keep a `panel-body` stack with `files` using `files-code` and `changes` using Herdr’s `changes`. The bar calls `layout.select`, `layout.show` and `layout.hide` per space.
- With no props, `files-code` draws the tree. With `{root, file, on}` it edits a document. The bottom `code-status` block opens `files-code` with `serverPicker` or itself with `pythonProject`. Keep Codicons, vscode-icons and the Python helper in `mods/files-code/assets/`.

## Watch out

Install Workbench Spaces for **New space** and the local home icon. The tree stops at 500 entries per folder and 5,000 overall. The mods watch, read and modify project files. They run a shell or PowerShell, Git, Python 3 and configured language servers on the project machine. Remote saves use `hc`. TextMate highlighting requires Node.js and local VS Code or Cursor grammars.

## Done when

Two single clicks reuse one preview. Editing keeps it open. An external edit blocks a stale save. Changing the language server affects the current project, and switching spaces restores each space’s panel choice.
