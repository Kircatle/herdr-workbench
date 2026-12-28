# Editor

Click **Files** on the left activity bar to browse the focused project. Open a file, edit it and run its tests in a terminal split. Files, terminals and agents share the [tab bar](tab-bar.md). By default, switching from the editor to the terminal [saves your edits](#editing).

![The Files panel with planner.py marked as modified, and the editor reviewing that change inline, with the committed line in red and the new lines in green.](screenshots/mod-files-code.png)

| To do this | Start here |
| --- | --- |
| Open a file at a failing test | [Follow a terminal link](#terminal-links) or jump to a [definition or reference](#find-all-references). |
| Find or replace text | [Find in file](#find-in-file) includes drafts. [Project Search](#project-search) reads saved files on the project machine. |
| Review a document | Edit [Markdown](#markdown), render [Mermaid](#mermaid-diagrams) offline or inspect an [image or SVG](#image-previews). |
| Work from a spec | Open [OpenSpec Reader](#openspec-reader), [compare revisions](#review-a-git-diff) or [start an agent](#start-or-link-an-agent). |
| Review code | Check a change [inline](#git-changes), stage a block in [Source Control](#source-control) or [open a pull request](#pull-and-merge-requests). |
| Set up completions | Choose the [language server and Python environment](status-bar.md) in the status bar. |

## Files panel

The tree follows the focused terminal’s folder or editor tab’s project. It falls back to the space’s folder. In an [SSH space](#other-machines), check the machine above the tree before editing.

- **Loading projects.** You can open files as soon as the root folder appears. Git marks follow as the scan finishes. Files keeps the last five trees in memory so you can return to an expanded folder while it checks for changes.
- **Git marks.** Modified files show an amber **M**. Untracked files show a green **U**, which changes to **A** when you stage them. Deleted files show a red **D** and conflicts show a red **!**. Git-ignored names appear dimmed.
- **Folders.** A colored name and a dot on the right show changes inside a folder, even when collapsed. Red takes priority over green, then amber. The tree keeps the VS Code icons and shows the current branch above the files.
- **Preview or keep.** A click opens the file in a preview tab, in italics, which the next click reuses. Double-click it, start editing, or drag it to the tab bar to keep its tab. A file that is already open gets its tab selected instead.
- **Reopening files.** The editor checks the file on disk and reuses the line layout and highlighting when the text matches. It keeps up to 12 recent previews in memory, subject to a size limit. Unsaved drafts are handled separately.
- **File actions.** Right-click a file or folder to rename or duplicate it, create a file or folder, or copy an absolute or relative path. Relative paths start at the folder shown in Files. Right-click the header or empty space to work in that folder. **Find in Folder…** opens Search with the folder filter set.
- **Git.** Choose **Open Diff** to compare saved changes, starting with unstaged edits when a file also has staged changes. **Open History** lists the last 40 first-parent commits affecting that path. Pick one to open its comparison.
- **Desktop apps.** Open a local item or the whole project with an installed app, or reveal it in the file manager. Files and Search read the same optional [external-apps.json](https://github.com/stefanoginella/herdr-powertools/blob/1453adf04e4aeb2508a10035209891725ee2da5e/docs/external-apps.md) in the Herdr profile. For a remote file, **Local copy on this Mac** appears only when the same absolute path names a file on the Mac.
- **Copy and paste.** On macOS and native Windows, **Copy** puts local items on the system file clipboard. **Paste** and **Add Files…** copy into the selected folder or beside the selected file. They keep existing files intact. **Duplicate** chooses a free name such as `notes copy 2.md` on the project machine.
- **Multiple items.** Cmd-click (Ctrl-click off macOS) to toggle rows and Shift-click to select a range. Right-click the selection to copy paths in tree order, copy items or remove them. A selected folder includes its children once. Esc closes the menu, then clears the selection.
- **Remove.** Confirm before moving local items to the Trash on macOS or Recycle Bin on native Windows. On Linux, WSL and remote machines, **Delete Permanently…** asks before removing the items and their contents. Save or discard open edits first.
- **Move.** Drag a file onto a folder and confirm.
- **Limits.** The tree lists up to 500 entries per folder and 5,000 in all.

## Image previews

Click a PNG, JPEG, GIF, WebP or SVG in **Files** to open it in the preview tab. Use **−** and **+** or pinch to zoom. Click the percentage for **100%**, or **Fit** to fit the pane. Scroll to see the rest of an enlarged image. The color swatch switches between light and dark backgrounds for transparent areas. **↻** reloads an image from disk.

For SVG, **Source** opens the XML and **Preview** renders the current buffer, including unsaved changes. Find and search results take you to the source. The editor can open UTF-8 source up to 1 MiB. Larger SVGs open for viewing only.

The Python 3 helper shared with Markdown caches previews in `cache/markdown-editor` under the local profile. It uses `hc exec` and Python 3 to read remote images. The limits are 8 MiB per file, 16,384 pixels per side and 32 megapixels. SVGs with scripts or external references are blocked.

## Markdown

Markdown files open in the formatted view. Use **Source** and **Markdown** above the page, or choose **Markdown: Toggle Rendered View** in the command palette. The `markdown-editor` mod renders the current buffer, including unsaved edits. Use **A−** and **A+** to change the reading size.

![The Trailhead README with an editable route table, Mermaid flowchart and highlighted Python code.](screenshots/mod-markdown-editor.png)

- Click any line to show its Markdown and edit it. Click another line to render the first one again. Press **Esc**, click **Done** or click an empty margin to return to reading. Your edits stay in the document. **+ Paragraph** adds space at the end of the page.
- Click a link to open a web page in the browser or a text file in Herdr. Relative paths start in the document’s folder on the same machine. A link such as `guide.md#installation` jumps to the heading, while `app.py#L42` opens line 42. Use **←** in the editor header to return. **Option-click** on macOS or **Alt-click** elsewhere to edit the link.
- Double-click a word or drag across text, lines and tables. Use **Select all** or **Cmd+A** (**Ctrl+A** off macOS) for the entire file. Copying uses the underlying Markdown, including table separators.
- Format selected text with **B**, **I**, **</>**, **H1** or **H2**. **Cmd+B** and **Cmd+I** work on macOS, **Ctrl+B** and **Ctrl+I** elsewhere.
- Fenced code blocks use the editor’s syntax colors while reading and editing. Put the language name, such as `python`, `javascript` or `sql`, after the opening backticks.
- Click a task checkbox to mark it complete or open. Click the label to edit the task.
- In a pipe table, click a cell to edit it. **Tab** and **Shift+Tab** move between cells. **Enter** moves down and adds a row at the bottom. Use **+ Row**, **+ Column** or **Select table** above the grid.
- Scroll with the wheel, trackpad or scrollbar. Wide tables also scroll sideways.
- **Source** shows the whole file as Markdown. Both modes share undo, drafts and **Save**. Find and Replace and jumps to search results also show source.

Inline image links such as `![Map](images/route.png)` resolve relative to the document. When you reopen a page, the editor shows recently cached file images while it checks the originals for changes. **Load image** fetches an HTTP or HTTPS image on request.

A Python 3 helper reads images in batches locally or runs Python 3 via `hc exec` on the project machine for remote files. It stores copies in `cache/markdown-editor` under the local Herdr profile. Images are limited to 8 MiB and 32 megapixels. Embedded HTML appears as text. The renderer treats `.mdx` as Markdown and never runs JSX.

### Mermaid diagrams

Open a `.mmd` or `.mermaid` file to see its diagram. In Markdown, wrap the diagram in a fenced block like this one.

````markdown
```mermaid
flowchart LR
  Draft --> Review --> Published
```
````

Click a diagram or **Edit** to change the code. Press **Esc** or move to another paragraph to redraw it. **Source** opens the entire file. In standalone files **Diagram** returns to the preview. For wide diagrams use **1:1** to scroll horizontally and **Fit** to see the full width. A syntax error leaves the code visible for correction.

The editor runs the bundled Mermaid 13 library locally using Python 3 and Node.js 20+. It works offline without a browser, including for documents opened over SSH. Herdr displays static SVGs cached by content and theme in `cache/markdown-editor/mermaid` under the local profile. Each diagram can contain up to 50,000 characters.

## Terminal links

**Cmd+click** a path in a terminal or agent reply (**Ctrl+click** on Linux and Windows). Workbench opens a pinned editor tab and moves the cursor to the indicated position. If that file is already open in the space, the editor uses its existing tab and keeps unsaved edits.

For example, `src/main.py:42:7` goes to line 42, column 7. Both `src/main.py:42-48` and `src/main.py#L42-L48` go to the start of line 42. Links without coordinates open at the start of the file.

In Codex, GigaCode, Cursor Agent and Claude Code, click the visible path, even when it appears in parentheses after a title. When an agent sends a terminal hyperlink (OSC 8), you can also click its title if the destination is a file link. Workbench handles `file://`, `cursor://file/`, `vscode://file/`, `vscode-insiders://file/` and `windsurf://file/` destinations that Herdr recognizes. The position comes from the destination. Links handled entirely inside an agent stay there.

Herdr detects the links. Use `./main.py` for a file in the terminal’s current folder because a bare filename is skipped. The editor reads UTF-8 text up to 1 MiB on the project machine. [Image links](#image-previews) open a preview, and `./icon.svg:12` opens the source at line 12. Folders, other binary files and web addresses keep their usual handlers.

## Editor menu

Right-click in Symbol view or Text view to cut, copy, paste, select all, find text, copy the file path or save. In Symbol view, right-click inside a selection to keep it or outside to move the caret. In Text view, place the caret or select text before opening the menu. **Go to Definition** and **Find All References** appear when the file supports navigation.

## Comments

Select code and press **#** in Python, shell scripts or YAML, **/** in JavaScript, TypeScript or C++, or **-** in SQL or Lua. A single press adds the full marker to each selected line. Press again to remove it. The editor keeps the selection and indentation, skips blank lines in a block and leaves out the next line if the selection ends at its start.

**Cmd+/** on macOS, **Ctrl+/** or **Toggle Comment** in the context menu also work on the current line without a selection. In CSS, HTML, XML and Markdown, the command wraps just the selected text in a block comment. Undo reverses the whole operation in one step. Both editor views support these shortcuts. Find and Replace fields keep their usual text input.

## Find in file

Click the magnifier beside **Save** or press **Cmd+F** or **Ctrl+F** in the editor. Find searches the current tab’s text, including unsaved edits. Select text on one line before opening Find to use it as the query. Each tab remembers its last query while the document stays open.

Use **Aa** to match case, **ab** to match whole words and `.*` for JavaScript regular expressions. In the Find field, **Enter** and **Shift+Enter** move forward and backward, wrapping at either end of the file. The counter shows the current match. Find highlights the other visible matches in amber.

Expand the arrow beside Find or press **Cmd+Option+F** or **Ctrl+H** to open Replace. **Tab** and **Shift+Tab** switch fields. In the Replace field, **Enter** replaces the selected match and selects the next one. **Cmd+Enter** or **Ctrl+Enter** replaces all matches. Leave the field empty to delete matches. With `.*` enabled, use `$1` for the first capture, `$&` for the whole match and `$$` for a literal dollar sign.

**Esc** or **×** returns focus to the editor and restores the previous view. Each replacement, including **Replace All**, is one undo step. Replacements follow the same Auto Save setting as typing.

## OpenSpec Reader

Click **OpenSpec** on the left activity bar or press **Cmd+Option+O** to read the focused project’s `openspec/` directory in the center. Your tabs and side panels stay in place. **Active** shows task progress, **Specs** lists requirements and scenarios, and **Archived** loads past changes on demand. The list becomes a dropdown when the reader is less than 760 px wide.

![OpenSpec showing three of seven tasks complete for offline maps, grouped by route details, map storage and field tests.](screenshots/mod-openspec-reader.png)

Choose **Open file** to edit the document in Workbench. The editor reuses an existing tab for that file. Reopen the reader to resume at the selected document and section. **Back to tabs**, **Esc** or another click on **OpenSpec** returns to the previous tab. You can also select a different tab. When writing a comment, **Esc** closes the comment box first. With the reader focused, **Cmd+W** dismisses it or cancels the agent form.

The reader shares the editor’s Markdown formatting, code colors, tables, checkboxes, images and [Mermaid diagrams](#mermaid-diagrams). Use **A−** and **A+** to resize text. **Copy** copies the code without the fences. On a diagram, **Source** shows the code and **Diagram** restores the preview. A broken diagram shows the error and its source. Use **1:1** and **Fit** for wide diagrams.

File links open in the editor on the document’s machine, including links to headings and line numbers. Relative images start in the document’s folder. Web images wait for **Load image**. For image formats, size limits and local caching, see [Markdown](#markdown).

In other layouts, **Cmd+Option+O** opens the standalone floating reader. Without the Workbench editor providers it uses native Markdown and can run local `mmdc` for Mermaid previews.

### Review a Git diff

Select a spec, proposal, design or task list and click **Git diff** beside **Open file**. Only the open document is compared. The first comparison shows the last commit (`HEAD^` → `HEAD`). Pick a branch in **Branches**, a recent commit in **Commits**, or type a branch name or SHA and press Enter.

The reader compares the selected commit or branch tip directly with `HEAD` using the refs on the project machine. Staged edits, working files and editor drafts stay out of the diff. Switching documents keeps both commits fixed. Click **Compare** to resolve the revisions again.

![The navigation spec with its changed requirements, highlighted words and scenario steps.](screenshots/mod-openspec-diff.png)

Red and green mark removed and added blocks. Changed scenarios include the surrounding steps. Hover a block and click its comment icon to quote it with the original line range and commit. **Add** saves it with your other review comments. **Read** or Esc returns to the document.

Each side renders its own code and diagrams. For an image in a changed block, the reader asks Git for the file at that revision. A missing image stays unavailable even if a file with that name exists on disk.

### Start or link an agent

In the center, select a change under **Active**. From **Specs**, click **View change →** to see the proposed edits. If several active changes affect that spec, choose one from the dropdown.

1. Click **Implement…** to work on the remaining tasks. The reader suggests **Explore…** when there are no tasks and **Verify…** when all are checked. You can switch modes before starting.
2. Choose an agent marked **New**. Check the project path and edit the first message as needed. **Cancel** or **Esc** discards the draft.
3. Click **Start agent** to open a linked tab and send the message. The default implementation message asks the agent to check prerequisites, complete pending tasks, update the checklist and run tests. It leaves archiving to you.

All three default prompts ask the agent to communicate in the language of the selected spec or the change’s specs. If the language is unclear, the agent checks `proposal.md` and then `tasks.md`.

To follow a session already running in this space and project, choose its **Link** entry and click **Link agent**. This sends no message. Click the agent’s status to jump to its tab. **×** removes the link and leaves the session running.

The agent runs on the project machine. In a local space mapped to an SSH project, the agent runs locally and the message directs it to use `hc` on the remote machine. It can edit files, run commands and share project content with its provider. Explore and Verify ask for a read-only review. Switching modes leaves the agent’s permissions unchanged.

### Files and comments

Browsing leaves project files unchanged. The reader watches local documents and polls remote projects every ten seconds while visible. It runs a shell, Git, `awk` and `find` on the project machine through Herdr. Browsing works without the OpenSpec CLI.

Hover a block to comment on it, or copy a passage and click **Ask**. Ask checks the clipboard for a quote from the current document. **Add** keeps a comment in a local queue for that project, even across restarts. **Send now** or **Send all** submits the text to an agent through `hc send`.

## Project search

![Project Search previews a rename in six matches and selects the method name in the Python editor.](../packages/editor/preview.png)

Click the magnifier in **Files** to search the project shown in the tree. **Find in Folder…** limits the search to a folder until you press **Esc** or click **×**. This restores your previous include filter unless you edited it during the search. **Cmd+Shift+F** toggles Search and Files and can start a search from one line of selected text. Install ripgrep (`rg`) on the machine that holds the files. In a Git repository, results update as you type. In other folders, press **Enter**.

Each group shows the file’s icon, name and match count. Click the name to fold the group. Click a match to open its tab with the matched text selected.

| Key | Action |
| --- | --- |
| **Alt+↑** / **Alt+↓** | Recall older or newer queries. Search keeps up to 30 recent queries locally. |
| **Tab** / **Shift+Tab** | Move between visible fields. |
| **↓** | Move from the query to the results. |
| **F4** / **Shift+F4** | Open the next or previous match in the editor. |
| **Cmd+Shift+F** | Switch panels and keep the query. |
| **Esc** in Search or **×** in its header | Clear the query and return to Files. |

Use **…** to include ignored files or filter paths. Separate patterns with commas. For example, include `*.py` and exclude `./build, .venv` to skip the top-level build folder and virtual environments at any depth.

Expand the arrow beside the query to preview replacements. Replace one match, one file’s matches or all listed results. **Replace All** asks for confirmation. Search reads and writes **saved files** directly, even with Auto Save off. It skips a file if a selected match has changed. Results stop at 2,000 matches and 500 matching lines per file.

**Undo replace** restores files that still match the output of the last replacement for this project and machine. Undo history lives in memory and shares a limit of 24 million characters across projects, counting both original and replacement text. A large replacement can exceed the limit or displace earlier undo entries.

## Find all references

Place the cursor on a symbol and press **Shift+F12** to see where the project uses it. You can also click **References** in the editor toolbar or choose **Files: Find All References** in the command palette.

**Cmd+click** on a symbol’s definition to see its references. The same gesture on a use takes you to the definition. On Linux and Windows, use **Ctrl+click**.

A panel opens below the symbol. The list on the right groups references by file and counts them, including the declaration if the language tools return it. Click a reference or use **Up** and **Down** to preview the surrounding code. Click a file heading to fold or expand its group.

Double-click a reference or press **Enter** to open its location. **Ctrl+Minus** or **Alt+Left** takes you back. To close the panel without jumping, press **Esc** or click **×**.

Results depend on the [language tools](#language-servers) selected for **F12**. The panel shows up to 2,000 locations. A **+** after the count marks a partial result. For a text search across saved files, use [Project Search](#project-search).

## Editing

Local and remote files, including rendered Markdown, save when the editor loses focus. Switching tabs, clicking a terminal or pressing **Esc** to finish a Markdown edit triggers a save. To change the timing, open **Settings → Look** and find **Auto Save** in the active layout’s card. The setting applies to open tabs too.

| Auto Save | When the editor writes to disk |
| --- | --- |
| **After 1 second** | One second after the most recent edit |
| **On focus change** (default) | When the editor loses focus, including when you leave the Herdr window |
| **On window change** | When you switch away from the Herdr window |
| **Off** | Only when you save manually |

- **Save immediately** with **Save**, **Ctrl+S** or **Cmd+S** in any mode. If another program changed the file, the editor keeps your buffer and reports the conflict. Resolve the conflict before saving again.
- **Drafts.** Closing a tab keeps its unsaved text, and the editor restores it the next time you open the file. Restoring a draft alone does not trigger Auto Save.
- **Highlighting.** Symbol view colors the visible lines as the file opens. TextMate or the Python helper refines those colors in the background, independently of the language server. TextMate uses Node.js and grammars from a local VS Code or Cursor installation. The helper searches macOS application bundles and `/usr/share/{code,cursor}/resources/app` on Linux. Native Windows editor folders are outside its search paths.
- **Go to definition.** Put the cursor on a symbol and press **F12** or click **Go to Definition**. A definition in another file opens in its own tab, or selects that file's tab if it is open. **Ctrl+Minus** or **Alt+Left** returns to the previous position. Repeat to retrace earlier jumps.
- **JavaScript methods.** When the built-in TypeScript service cannot infer an object's type, Workbench looks for matching members in the project, including the generated declarations for Herdr mods. A single match opens directly. If several match, use **↑** and **↓** in **Possible definitions** and press **Enter** to open one or **Esc** to cancel.
- **Hover.** In **Symbol view**, hover over a symbol to see its highlighted signature and documentation. Scroll inside the card to read long parameter descriptions. **Text view** switches to plain text.
- **Semantic colors.** Semantic tokens from the language server color identifiers over the file's syntax highlighting.

## Git changes

Click a marker beside the line numbers to review a change in the editor. The arrows step through changes, the revert icon restores the committed lines as one undoable edit, and **Esc** closes the view. **Alt+F3** and **Shift+Alt+F3** open the next and previous change from the cursor.

### Source Control

![Source Control with three modified or new files, the local commit graph and a split comparison of planner.py against the index.](screenshots/source-control.png)

Click **Changes** on the left activity bar. The panel lists the project and up to 12 direct submodules. Each repository has its own branch, commit message and file groups. The panel reads saved files on the project machine. Save editor changes first.

- Click a file under **Changes** to compare the index with the working tree. **Staged Changes** compares HEAD with the index. A partially staged file appears in both groups. Click the file icon in the toolbar to edit the working copy.
- Each comparison opens in a read-only preview tab. Opening a file from **Files** replaces the active comparison. If the file is already open, its editor gets focus and the comparison closes. Double-click the comparison tab to keep it open.
- The left column shows the old lines in red and the right shows the new lines in green. The columns scroll together. Use the arrows, **F7** or **Shift+F7** to move between changes. The editor’s **Alt+F3** and **Shift+Alt+F3** bindings also work here.
- Hover over a file and click **+** to stage it or **−** to unstage it. The group buttons act on the entire repository. For modified text files, the same controls between the columns act on one block. To discard a change on disk, select its colored row, click the revert icon and confirm. Discarding on disk cannot be undone in the editor.
- Enter a message and click **Commit** to commit staged changes. With nothing staged, confirm **Commit All** to include unstaged and untracked files. The dropdown also offers **Commit All** when some files are staged. Git can run repository hooks. Commits stay local to the project machine.
- **Graph** shows the latest 40 commits along the current branch’s first-parent history. Click a commit to see its files, then a file to compare it with the parent revision.

### Pull and merge requests

Before opening untrusted code, check [Worktree settings](../packages/spaces/RECIPE.md#worktree-settings). By default, a new review worktree gets a private copy of the untracked root `.env` and links to existing `.venv` and `venv` directories. Code you run there can read copied secrets and modify the shared environments.

Open [Git reviews](../packages/gitverse/RECIPE.md) with **Cmd+Option+G**. Select a request and choose **Open in Files** to browse the reviewed tree or **Open in Changes** for a side-by-side diff. Herdr normally opens a [review space](tab-bar.md#review-tabs) with a shell in its own worktree on the project machine.

![PR 42 open in Changes with the Worktree tab beside it and the reviewed changes in a split diff.](../packages/gitverse/preview.png)

| View | What you’re looking at |
| --- | --- |
| **PR** or **MR** in Files and Changes | The reviewed revision. Switch between **File** and **Split** in the same comparison tab. In Changes, use **Commits** or **All changes** to inspect an individual commit or update. |
| **Worktree** in Files and Changes | Your editable copy. **Edit** opens the working file when available. Click the request number in the editor to return to the comparison. Stage and commit local edits under **Changes → Worktree**. |
| **Project Search** | Saved files in the worktree from either view. Search and staging in the review exclude the root `.env` and its temporary files. Terminal commands can still stage them. |

Historical comparisons are read-only. Return to **All changes** for comments or editing. Selecting an older GitVerse comparison can fetch missing commits from the matching origin. [How comparisons work](../packages/gitverse/RECIPE.md#compare-commits-and-updates)

If the worktree is unavailable, the diff opens read-only in the original space. Search waits for the worktree. No review shell starts.

## Autocomplete

Start typing a name, or type a dot after an object. Suggestions use the current editor buffer, including unsaved changes. **Ctrl+Space** or **Complete** in the editor toolbar opens the list by hand. Use **Up** and **Down** to select, **Tab**, **Enter** or a click to insert, and **Esc** to dismiss. Undo reverses the insertion in one step.

Opening a file starts its language tools in the background. Python tabs in the same project and environment share a language server. As you type more letters, the editor filters the suggestions at once and asks the server for more matches when needed. The list shows VS Code's Codicons for symbol kinds, such as methods, properties, fields and classes.

## Language servers

The editor uses the selected server for completions, definitions, references, documentation on hover and semantic highlighting. Available features depend on the server. Install the server on the machine that holds the project. Go, Rust, Swift, C/C++ and Lua use `gopls`, `rust-analyzer`, `sourcekit-lsp`, `clangd` and `lua-language-server`.

With an empty profile, automatic selection uses the installed language tools. Python tries BasedPyright, Pyright, ty and Jedi in that order. Both BasedPyright (`uv tool install basedpyright`) and ty (`uv tool install ty`) provide semantic highlighting. To use ty, install it on the machine holding the project and select **ty** in the LSP menu. Workbench runs `ty server` with the Python environment selected for the project. Jedi can also come from the VS Code Python extension. JavaScript and TypeScript use `typescript-language-server` when available and otherwise the TypeScript language service. To switch servers, use the [LSP picker in the status bar](status-bar.md#language-server).

To add servers to the picker, edit `language-servers.json` next to `keys.json` in the Herdr profile (normally `~/.config/herdr-app/`). Each matching entry adds a stdio server to the list, and **Automatic** uses the first one. The focused file rereads this configuration every five seconds, also while it has unsaved edits, and reopening a file reads it at once. Existing installations with only `completion-servers.json` read that file for all language features.

```json
[
  {
    "name": "BasedPyright",
    "extensions": ["py", "pyi", "pyw"],
    "languageId": "python",
    "command": ["basedpyright-langserver", "--stdio"]
  },
  {
    "extensions": ["yaml", "yml"],
    "languageId": "yaml",
    "command": ["yaml-language-server", "--stdio"]
  }
]
```

You can add several entries for the same language and give each one a distinct `name`. Each entry also accepts optional `settings` for workspace configuration and `initializationOptions` for the LSP handshake.

## Python environments

Completions, hover, highlighting, definitions and references use the packages of the project's Python environment. Pick it from the [status bar](status-bar.md#python-environment). Without a choice, the editor uses the project's `.venv` or the server's default.

## Other machines

In an SSH space, **Files** starts on the remote machine. This also works when a [local agent works over SSH](remote.md) from a stand-in folder. Select **This computer** above the tree to browse locally. Use the folder button to choose another local directory and the home button to return to the starting folder.

Files remembers the machine and folder per space. Each open tab keeps its own machine when you switch the tree. The editor reads and saves remote files through `hc`. The magnifier in Files searches the tree’s project, even when your terminal runs on a different machine.

## Keys and commands

The keys are in `keys.json` under `mod:files-code`. **Cmd+S** and **Ctrl+S** save, **Ctrl+Minus** goes back, and **Alt+F3** and **Shift+Alt+F3** step through changes. Keep the Find and Replace keys in `mod:files-code > Input` as well. The editor handles **F12**, **Shift+F12**, **Alt+Left** and **Ctrl+Space** itself. The command palette groups Find in File, Replace in File, Show Completions, Go to Definition, Find All References, Go Back, Show Next Change and Show Previous Change under Files.

For installation, see the [Editor recipe](../packages/editor/RECIPE.md#built-from) and [package keymap](../packages/editor/keys.json).

---

[Back to the README](../README.md)
