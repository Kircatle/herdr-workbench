# Workbench Editor

Open a file beside its terminal, follow a definition and review a change without leaving Herdr. Source files, shells and agents share a tab bar. Pick a language server or Python environment in the status bar.

![Workbench Editor](preview.png)

## What you see

The 44 px header holds rounded 29 px tabs and a **+** menu. A working agent spins, blocked and done agents have dots in their respective theme colors, and idle agents have no indicator.

On the left, a 295 px panel shows the branch and a tree of 28 px rows with file icons and Git marks. The magnifier opens Search in the same panel. Group matches under collapsible file headings with the tree’s icons, a path and a count. The central editor uses the terminal font and shows change markers beside line numbers. The 28 px footer shows the machine, branch, agent counts and available pickers.

## How it behaves

- Right-click a tree row for Git comparisons and history, file operations, path copies and available desktop apps. Right-click a folder or the space below the tree to search or add files there. Cmd-click (Ctrl-click off macOS) toggles rows and Shift-click selects a range for copying or removal. Confirm removals and check every affected draft first.
- Click to preview a file in a reusable italic tab. Type, double-click or drag it onto the bar to keep it. Drag tabs to reorder. Right-click for bulk closing. Cmd+T opens a shell in the space’s last terminal folder when available.
- In a GigaCode prompt, Cmd+Z undoes typing and Cmd+Shift+Z redoes it. Keep the original Command shortcuts in other terminals.
- Open Markdown files by default as a centered page up to 760 px wide. Start at 16 px and let **A−** and **A+** adjust the type. Click a line to expose its Markdown, a checkbox to toggle a task or a cell to edit it. Support drag selection across lines, Select all, Select table, + Row and + Column. Tab and Shift+Tab move between cells. Enter moves down. Keep syntax colors in fenced code blocks while typing. **Esc** ends editing in both lines and cells. **Source** returns to the same buffer.
- Follow links in rendered Markdown on click. Open HTTP and HTTPS in the browser and resolve file links beside the current document on its machine. Keep heading jumps in the rendered view and support Back. Option-click or Alt-click edits the link.
- Render Mermaid fences and standalone `.mmd` and `.mermaid` files by default. Click to edit the diagram in the same buffer and press Esc to redraw it. Show the source on errors.
- Apply the layout’s `auto_save` choice to every editable local or remote file. Default to **On focus change**. Also provide **After 1 second**, **On window change** and **Off** under **Settings → Look → Auto Save**. Protect other writers by checking the previous disk contents on every save.
- Right-click in either editor view to cut, copy, paste, select all, find text, copy the path or save. Offer definition and reference lookup for supported files. In Symbol view preserve a selection under the pointer and move the caret when clicking outside it.
- In either editor view, toggle comments with Cmd+/ or Ctrl+/ or choose **Toggle Comment**. With a selection, pressing the language’s marker key also works, such as # for Python or / for JavaScript. Keep the selection and make the change a single undo step.
- Cmd+click a path in a terminal or agent reply to open a pinned tab at the given line and column. Use Ctrl+click on Linux and Windows. Reuse an open file’s tab and keep its edits.
- Use the magnifier beside Save or press Cmd+F or Ctrl+F to find text in the current buffer, including unsaved edits. Highlight visible matches, count them and let Enter and Shift+Enter cycle through them. Esc returns to the editor.
- Expand the arrow or press Cmd+Option+F or Ctrl+H for Replace. Match case, whole words or a regular expression with capture groups. Tab switches fields. In Replace, Enter changes the selected match and advances. Cmd+Enter or Ctrl+Enter replaces all matches in one undo step. Replacements follow Auto Save.
- Click the magnifier to search the project shown in Files, including when the tree and terminal are on different machines. Cmd+Shift+F toggles Search and Files and uses a one-line editor selection when available. Press Esc in a search field or the result list, or click **×** in the header, to clear the query and return to Files.
- Search as you type in a repository, or press Enter outside one. Match case, whole words or a regex. Use the filters for include and exclude globs and ignored files. Alt+Up and Alt+Down recall older and newer queries. Tab and Shift+Tab move between fields. Down enters the results.
- Click a match or use F4 and Shift+F4 to select the next or previous match in an editor tab. Expand Replace to preview edits. Replace one match, a file’s matches or all listed results. Confirm Replace All. Undo restores files that still contain the replacement’s exact output.
- Hover over a symbol for documentation. Ctrl+Space suggests completions, F12 follows a definition and Alt+Left returns. Cmd+S or Ctrl+S saves. Reopening a file restores its draft.
- Press Shift+F12 on a symbol or click **References**. Below the symbol, group references by file with counts on the right. Click a reference to preview its code on the left. Double-click or press Enter to open it. Esc or **×** closes the panel.
- Cmd+click a use to follow its definition. Cmd+click the definition itself to show references. Use Ctrl+click on Linux and Windows.
- Click a change marker or press Alt+F3 to compare committed lines in red with current lines in green. Revert is undoable. Esc closes the comparison.
- Click **OpenSpec** to browse Active, Specs and Archived for the focused terminal or editor. Filter entries, read proposals and designs, and fold task groups. At 760 px and above, put the scrollable list beside the document. Below that, use a dropdown. Cmd+Option+O toggles the reader in the center. **Open file** opens the document in the editor. Return through **Back to tabs**, Esc or a tab.
- **Git diff** compares the selected branch tip or commit with `HEAD` on the project machine. Default to `HEAD^`. List local and remote-tracking branches and 50 recent commits, and accept a typed branch or SHA. Compare only the selected document and keep both revisions pinned while navigating. Render the changed requirements, scenarios and Markdown blocks with old and new text highlighted. The comment icon quotes the block with its line range and revision. **Read** or Esc restores the document.
- In **Specs**, offer **View change** for one active change or a picker for several. In **Active**, suggest **Explore…** with no tasks, **Implement…** with open tasks and **Verify…** once all are checked. Let users switch modes, edit the first message and start an agent. Show the linked agent’s status, click it to focus its tab and use **×** to unlink it without closing the tab.
- Click Changes for Source Control. Group 26 px file rows by repository, then by conflicts, staged changes and working changes. Show each branch, commit input and Commit button above its files. Keep the bottom 40% for a collapsible first-parent history graph. Click a commit to reveal its files.
- Open comparisons as separate read-only tabs with one scrolling list of paired rows. Wrap long lines and pad the shorter side. Center the first change. Use arrows to step through changes. Offer staging and unstaging per group, file and modified text block. Commit staged changes by default. Confirm Commit All and destructive restores.

## Built from

Copy all seven folders under `mods/` into the profile’s `mods/`. Merge free shortcuts from `keys.json`, adapting `layout:code-files` to the destination layout. Check each folder with `herdr-app check`.

- Put `code-tabs` in `tabs`. It calls `tab.new` and opens `new-menu-code` with agents from `knownAgents()` and Herdr’s `worktree` dialogs.
- Place a fixed 40 px `activity-bar` column before `panel`. Use `code-tabs` with `{"rail":"panels"}` for Files, Changes and OpenSpec, optionally `{"rail":"skillshare"}` for Skillshare, then `{"rail":"workspace"}` for the tab picker and right sidebar toggle. Keep the command listener in `tabs`.
- Inside `panel`, keep a `panel-body` stack with `files` using `files-code` and `changes` using `files-code` with `{"sourceControl":true}`. The bar calls `layout.select`, `layout.show` and `layout.hide` per space.
- `source-control.js` opens `files-code` tabs with `{root, on, file, diff}` for `split-diff.js`. Register the comparison separately from editable documents. Use Git porcelain v2 and NUL-separated paths. Compare HEAD with the index for staged files and the index with disk for working files.
- Add `search` to that stack with `project-search` and props `{"back":{"stack":"panel-body","child":"files"}}`. The magnifier sends the tree’s folder and host through `project-search.ask` and runs `project-search.open`.
- In a separate `work-center` stack, make the existing `main` tab block active and add `openspec-reader` with the same block ID and mod name and props `{"center":true}`. Its `code-tabs` button and `code-tabs.openspec` command select the other child. Resolve projects via `files-code.documents` and `remote.folders`. Send **Open file** requests through the Search editor bridge.
- Use `knownAgents()` on the space’s machine. Check that the selected change still exists before calling `tab.new` with the program’s `argv` and the first message as `task`. Save the pane ID locally per space, project machine, root and change. **Link agent** associates an existing agent in the same space and project without sending a message.
- Add a zero-height `search-commands` row outside the panel. Its `search-keys` block runs `project-search` with `{"keys":true,"show":{"panel":"panel","stack":"panel-body","child":"search"}}`. Its `search-editor` block runs `files-code` with `{"searchBridge":true}`. Keep both visible so they can receive commands while the tree or Search is hidden.
- Add a third block named `markdown` to `search-commands` with `markdown-editor` as its mod. It registers a view factory in memory for `files-code` and forwards its palette command to the focused editor. Use `TextView.markdown` with raw HTML disabled. Keep UTF-16 offsets for lines, table cells and image links in the original editor buffer. Use a single scrollable page with a scrollbar and let the native editor handle input and undo.
- Keep `image-preview.js` with `files-code` and `media.py` with `markdown-editor`. Python 3 loads both standalone and inline images and caches them in `cache/markdown-editor` under the local profile. For remote files it runs Python 3 with `hc exec` on the project machine. Only request an HTTP or HTTPS image when the user clicks **Load image**.
- Preview PNG, JPEG, GIF, WebP and SVG files in the usual file tab. Fit the image to the pane and allow zoom and background changes. For editable SVGs, **Source** and **Preview** share the current buffer. Keep search hits and line links in source view.
- Keep `mermaid.cjs` and `assets/mermaid/` with `markdown-editor`. The editor passes diagram text to local Node.js through the Python helper. Use Mermaid 13 in Node.js 20+ to produce static SVGs offline. Cache them by source and theme and let Herdr display them directly.
- Include `"files-code"` in the root layout’s `link_handlers` array. Its `link.js` uses the same `search-editor` block for terminal file links. Keep other handlers in their intended order.
- Pass the path, host and selection through `project-search.result` and run `files-code.search-result`. Reuse the matching file tab or open one and reveal the match. Keep the `mod:files-code > Input` and `mod:project-search > Input` bindings for native fields. Search, Files and tabs each load their own `project-icons.js` and share `mods/files-code/assets/vscode-icons/`.
- With no props, `files-code` draws the tree. With `{root, file, on}` it edits a document. The bottom `code-status` block opens `files-code` with `serverPicker` or itself with `pythonProject`. Keep Codicons, vscode-icons and the Python helper in `mods/files-code/assets/`.
- Keep the Files popup in the tree. Use `tree_files.py` on the project machine for collision-safe copies. Files and Search use the same external app presets. On macOS and native Windows, use the local system file clipboard and Trash or Recycle Bin. On other hosts, label permanent deletion explicitly. A remote file's **Local copy on this Mac** actions check the matching local path before opening it.
- For references, reuse the language service for definitions on the project machine. Request `textDocument/references` with `includeDeclaration` enabled, or query Jedi or the TypeScript language service directly when selected.

## Watch out

Install Workbench Spaces for **New space** and the local home icon. The tree stops at 500 entries per folder and 5,000 overall. The mods watch, read and modify project files. They run a shell or PowerShell, Git, Python 3 and configured language servers on the project machine. Remote saves use `hc`. TextMate highlighting requires Node.js and local VS Code or Cursor grammars.

Limit reference results to 2,000 distinct locations or 768 KiB of JSON, whichever comes first. Keep the location even when the source line is unavailable. Without a `tsconfig.json` or `jsconfig.json`, the built-in TypeScript service scans up to 1,000 script files, 16 MiB or 20,000 directory entries. Flag incomplete results when a limit is reached.

Source Control checks up to 12 direct submodules and shows the latest 40 commits. It reads saved files. Staging uses the index, discarding writes to disk and commits run repository hooks. Individual blocks use Python 3 to pipe a patch to Git through the editor’s local or remote transport. Limit comparisons to 2 million characters, 50,000 lines and 12,000 characters per line.

OpenSpec Reader scans saved Markdown with a shell, Git, `find` and `awk` on the project machine. It watches the current local folder and polls remote projects. **Ask** reads the clipboard and reviews are stored locally. Send actions use `hc send`. Optional local `mmdc` renders PNGs in the mod’s cache and clicking one runs `open`.

**Start agent** runs the selected agent on the project machine. In a local space mapped to an SSH project, it runs locally with instructions to work remotely through `hc`. The agent can edit files, run commands and send project content to its provider. Explore and Verify request a read-only review. All modes keep the agent’s configured permissions.

Install ripgrep (`rg`) on each project machine. Search runs Git and shell commands there, reads saved files and keeps recent queries locally. Results stop at 2,000 matches and 500 matching lines per file. Replace writes directly to disk and skips a file if a selected match has changed. Remote reads and writes use Herdr’s connection. Search makes no web requests. For local results, the menu reads optional `external-apps.json` in the profile, checks installed apps and Obsidian vault settings, and can launch the chosen app.

## Done when

Two single clicks reuse one preview. Editing keeps it open. An external edit blocks a stale save. Changing the language server affects the current project, and switching spaces restores each space’s panel choice.

Scroll a long Markdown document with a local image. Replace a word inside bold text, toggle a task, add a table row and column and edit a cell. Select the table, then the whole document and switch to Source. Check the delimiters, undo the edits and check that pausing leaves the disk unchanged and verify the new contents after switching tabs. Turn Auto Save off and verify that edits now wait for Save.

Find references to a function used in another file. Preview a call without switching tabs, open it and press Alt+Left to return to the function.

Stage one of two changes to a file. Check that it appears in both groups and that each comparison shows the correct versions. Unstage it from the index comparison. Check that opening a comparison preserves the editor draft.

With Files visible, open **Tasks** in OpenSpec. Choose **Open file**, edit a task and save. Return with Cmd+Option+O and check the selected document, progress and Files panel. Switching tabs should reveal the tab immediately.

From **Specs**, follow a change with pending tasks. Check that **Implement…** opens an editable message for that change. Cancel and verify that no tab opens. Link a test agent, follow its status to its tab and check that unlinking leaves the tab open.

Open Search with the panel hidden. Step between matches in a new tab and an existing one. Change a matched line externally before Replace All. Check that its file stays untouched and that Undo restores the other files. Click **×** to return to Files.
