# Herdr Workbench

A coding workspace for Herdr. Open a file from the tree, edit it, and run tests in a terminal directly below the code. The sidebar keeps your other projects and running agents one click away.

![The Trailhead project in Herdr, with planner.py open above a terminal showing three passing tests.](docs/screenshots/editor-and-tests.png)

## Install

Start with **Herdr Desktop**. If you already have the app, go straight to the Workbench download below.

**macOS** (Apple Silicon) and **Linux** (x86-64 or ARM64) use the upstream shell installer. macOS users can also install the Homebrew cask with `brew install --cask herdr-app`. Linux needs a graphical session and a working Vulkan driver.

```sh
curl -fsSL https://releases.herdr.dev/app/install.sh | sh
```

**Windows** (x64) uses the upstream PowerShell installer. Open a new PowerShell window afterwards to pick up the updated PATH.

```powershell
irm https://releases.herdr.dev/app/install.ps1 | iex
```

Launch Herdr once to create the profile. Keep the window open for the layout-switch command below. You can verify the two CLI commands with `herdr-app --version` and `hc --version`. [Official Herdr installation guide](https://github.com/herdrdev/herdr-app#install)

**Download Workbench.** Run these commands in Terminal or PowerShell. Alternatively, use GitHub’s **Code → Download ZIP**, extract it, and open a shell in the folder containing this README.

```sh
git clone https://github.com/Kircatle/herdr-workbench.git
cd herdr-workbench
```

Choose the [manual installation](#manual-installation) or the [Python installer](#python-installer).

### Manual installation

These steps use the file-copy tools that come with your OS. Workbench adds one layout, eight mods, and a shared icon set. If you have already edited a Workbench mod, save a copy of it before updating.

**1. Copy the layout, mods, and icons.** Run the block for your OS from the repository folder.

**macOS or Linux** · Terminal

```sh
(
  set -e
  appDir="${HERDR_APP_HOME:-${XDG_CONFIG_HOME:-$HOME/.config}/herdr-app}"
  if [ ! -f "$appDir/keys.json" ]; then
    echo "Open Herdr once and check the profile path: $appDir" >&2
    exit 1
  fi
  cp -p "$appDir/keys.json" "$appDir/keys.backup-$(date +%Y%m%d-%H%M%S).json"
  cp -R herdr-app/layouts herdr-app/mods herdr-app/assets "$appDir/"
  echo "Merge the Workbench shortcuts into $appDir/keys.json"
)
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
Copy-Item -LiteralPath $keys -Destination (Join-Path $appDir "keys.backup-$(Get-Date -Format yyyyMMdd-HHmmss).json") -ErrorAction Stop
foreach ($dir in 'layouts', 'mods', 'assets') {
    robocopy ".\herdr-app\$dir" (Join-Path $appDir $dir) /E /NFL /NDL /NJH /NJS /NP
    if ($LASTEXITCODE -ge 8) { throw "Could not copy $dir (robocopy exit $LASTEXITCODE)" }
}
Write-Output "Merge the Workbench shortcuts into $keys"
```

The default profile is `~/.config/herdr-app` on macOS and Linux, and `%USERPROFILE%\.config\herdr-app` on Windows. When using Herdr Desktop with a WSL distro, run the **Windows** instructions in PowerShell. The desktop app still loads its layout and mods from the Windows profile. [Herdr profile locations](https://github.com/herdrdev/herdr-app/blob/v0.1.21/docs/security.md#what-stays-on-disk) · [Herdr WSL settings](https://github.com/herdrdev/herdr-app/blob/v0.1.21/defaults/AGENTS.md#the-person-settingsjson)

**2. Merge the shortcuts.** Open your profile’s `keys.json` in a text editor alongside the [Workbench key bindings](herdr-app/keys.json). Copy the individual bindings into the matching `global`, `layout:code-files`, and `mod:files-code` objects. Add any missing section once. For a key already present, change its action if you want the Workbench behavior. Keep the rest of your bindings, including the `terminal` section.

The bundled bindings use Mac shortcuts and include **Ctrl+S** for saving. On Linux and Windows, for example, you can use `"ctrl-shift-n": "mod.open:space-new"` under `global` and `"ctrl-shift-t": "code-tabs.new_terminal"` under `layout:code-files`. These reuse Herdr’s familiar new-space and new-tab keys. The **+** menus also give you both actions.

**3. Activate Workbench.** Run this in the same shell on any of the three platforms. The file tree should appear on the left and **Spaces** on the right. If the layout fails to load, `herdr-app status` reports the active layout and any file errors.

```sh
herdr-app do layout.switch --name code-files
```

**Optional settings and hooks.** The bundled [agent notes](herdr-app/AGENTS.local.md) can be copied into your profile as `AGENTS.local.md` or merged with your own notes. To match the screenshots, merge the values from [settings.json](herdr-app/settings.json) into the same file in your profile. For Cursor CLI status on macOS, copy [herdr-status.py](integrations/cursor/herdr-status.py) to `~/.cursor/` and append the four [hook entries](integrations/cursor/hooks.json) to their matching event lists in `~/.cursor/hooks.json`. If you have no hooks file yet, copy the supplied one as is.

### Python installer

The installer automates the copy and key merge. It saves changed originals in a backup directory beside the profile and prints the path. Run it from the repository folder.

| Platform | Command |
| --- | --- |
| macOS or Linux | `python3 install.py` |
| Windows PowerShell | `py -3 install.py` (or `python install.py` with Python 3 on PATH) |

If your profile lives outside the default location, set `HERDR_APP_HOME` to its full path before running the installer. This also applies if you set only `XDG_CONFIG_HOME` for Herdr. Add `--settings` to apply the included display and sound settings. On macOS, add `--cursor` for Cursor CLI status hooks. Then run `herdr-app do layout.switch --name code-files`.

**Update or switch back.** After `git pull --ff-only`, repeat your chosen installation method. To switch back to Herdr’s default layout, run `herdr-app do layout.switch --name main`. The global key bindings apply across layouts. Restore the entries from your saved `keys.json` if you want the previous shortcuts back.

## Use the workspace

1. Click **+** beside **Spaces** and choose **Open folder…**. Pick a project. On macOS, **⌘N** opens the same dialog. On native Windows, use **Open folder…** for an existing directory. The **New folder…** action calls the Unix command `mkdir -p`, so create the folder in Explorer first.
2. Click a file to preview it. A single click on another file reuses the preview tab. Double-click to keep a file open, or start editing to pin it. Use **Save**, **Ctrl+S**, or **⌘S** on macOS.
3. Put the cursor on a symbol and press **F12** to go to its definition. A definition in another file opens in its own tab. If that file is already open, Workbench selects its tab. Press **Ctrl+Minus** or **Alt+Left** to return to the previous cursor position. Repeat to retrace earlier jumps. Git marks changed files in the tree and changed lines beside the line numbers. As in VS Code, click a line marker to review that change below its lines: the version from the last commit appears in red and the current lines in green. The arrows step through the file's changes, the revert icon restores the committed lines as one undoable edit, and **Esc** closes the view. **Alt+F3** and **Shift+Alt+F3** open the next and previous change from the cursor.
4. Split the editor to open a terminal below it and run your project’s tests. For a separate terminal tab, use **+ → Terminal** in the tab bar. When opened from an editor, it reuses the last terminal directory in that space or falls back to the project folder.

<img src="docs/screenshots/new-space.png" alt="New space dialog with choices for a home folder, existing folder, new folder, or remote folder" width="470">

| Action | macOS | Linux or Windows |
| --- | --- | --- |
| Open a local or remote project | ⌘N | **Spaces → +** |
| Open the remote machine picker | ⇧⌘N | **Spaces → + → Folder for a remote machine…** |
| Open a terminal tab | ⌘T | **+ → Terminal** |
| Split right / below | ⌘D / ⇧⌘D | Ctrl+Shift+O / Ctrl+Shift+E |
| Keep only this tab | ⌥⌘T | Right-click the tab → **Close Others** |
| Close every tab in the space | ⌘K, then ⌘W | Right-click a tab → **Close All** |

The split shortcuts above are Herdr’s defaults. You can check the bindings on your installation in the command palette. [Linux and Windows default keys](https://github.com/herdrdev/herdr-app/blob/v0.1.21/defaults/keys.json)

In the example below, **M** marks `planner.py` as modified. Click **Changes** in the upper right to review project changes. Right-click a file to rename it or copy its path. Drag it onto a folder and confirm to move it.

![Python editor with syntax highlighting, a modified file in the tree, and change markers beside the edited lines.](docs/screenshots/editor.png)

### Language tools and platform support

The workspace and screenshots were tested on macOS with **Herdr Desktop 0.1.21** and **herdr-core 0.1.23**. The manual copy and update commands were also tested in a Linux container. The Linux desktop session and native Windows installation still need end-to-end testing.

- **Git and Python.** Install Git for change markers. Several file operations and navigation helpers invoke `python3` by name. On Windows, check that `python3 --version` prints a version in a new terminal, even if you used `py -3` for the installer. The native Windows file tree also uses Windows PowerShell (`powershell.exe`).
- **Syntax highlighting.** TextMate highlighting uses Node.js and grammars from a local VS Code or Cursor installation. The helper searches macOS application bundles and `/usr/share/{code,cursor}/resources/app` on Linux. Native Windows editor directories are outside its search paths.
- **Language servers.** The selected server provides completions, F12 definitions, and documentation on hover. In **Symbol view**, hover over a symbol to see its highlighted signature and documentation. Scroll inside the card to read long parameter descriptions. Semantic tokens from the server color identifiers over the file’s syntax highlighting. Servers can implement any subset of these LSP features. Go, Rust, Swift, C/C++, and Lua use `gopls`, `rust-analyzer`, `sourcekit-lsp`, `clangd`, and `lua-language-server` respectively. Install the server on the machine that holds the project.

### Autocomplete

Start typing a name or type a dot after an object. Suggestions use the current editor buffer, including unsaved changes. **Ctrl+Space** or **Complete** in the editor toolbar opens the list manually. Use **↑/↓** to select, **Tab**, **Enter**, or a click to insert, and **Esc** to dismiss. Undo reverses the insertion in one step.

Opening a file starts its language tools in the background. Python tabs in the same project and environment share a language server. As you type more letters, the editor filters available suggestions immediately and asks the server for additional matches when needed.

Suggestions use VS Code’s Codicons for symbol kinds, including methods, properties, fields, and classes. [Codicons attribution](herdr-app/assets/codicons/NOTICE.txt)

### Choose a Python environment

In a Python project, click the Python version and environment name at the bottom right, or **Select Python environment** if nothing is selected. Pick a virtual environment from the project folder, browse to another folder, or enter its path. For SSH projects, enter the path on the remote machine. The editor remembers your choice per project and machine and uses its installed packages for completions, hover, highlighting, and **F12**. Choose **Automatic** to return to the project's `.venv` or the configured server default.

### Choose a language server

Click the **LSP** indicator at the bottom right of a source file and choose a server, or use **Select Language Server** in the command palette. The choice applies immediately to open files in the same project, on the same machine, for that language. It controls completions, hover, **F12**, and semantic highlighting when supported by the server. The picker marks missing executables as **Not installed**. Choose **Automatic** to restore the project’s default.

With an empty profile, automatic selection uses the installed language tools. Python tries BasedPyright, Pyright, ty, and Jedi in that order. Both BasedPyright (`uv tool install basedpyright`) and ty (`uv tool install ty`) provide semantic highlighting. To use ty, install it on the machine holding the project and select **ty** in the LSP menu. Workbench runs `ty server` with the Python environment selected for the project. Jedi can also come from the VS Code Python extension. JavaScript and TypeScript use `typescript-language-server` when available and otherwise use the TypeScript language service.

To add servers to the picker, edit `language-servers.json` next to `keys.json` in the Herdr profile (normally `~/.config/herdr-app/`). Each matching entry adds a stdio server to the list. **Automatic** uses the first matching entry. The focused file checks the configuration every five seconds, including when it has unsaved edits. Reopening a file also loads it immediately. Existing installations with only `completion-servers.json` read that file for all language features.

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

Install the executable on the machine holding the project. You can add several entries for the same language and give each one a distinct `name`. Each entry also accepts optional `settings` for workspace configuration and `initializationOptions` for the LSP handshake.

## Agents and SSH

Click **+** in the tab bar and choose an installed agent CLI. Click an agent in the sidebar to jump to its terminal. Hover over a Codex or Cursor entry for available usage limits. Codex reads usage from the active session on macOS or Linux. Local Cursor quota lookup uses the macOS Keychain and Cursor’s API. The optional Cursor status hook uses a Unix terminal device.

To work over SSH, add a host with **Add machine** or run `hc machine add my-server`, using your own SSH alias. Open **Folder for a remote machine…**, select the host and project folder, then choose where your terminal or agent will run. The remote folder picker expects a Unix shell on the target.

| Choice | What happens |
| --- | --- |
| **This computer** | The terminal or agent runs locally. Files shows the remote project. On a Unix local host, Workbench creates a folder under `~/.herdr/remote/` with instructions for the agent to work through `hc`. |
| **Machine name** | Herdr starts the terminal or agent in the selected directory on the remote host. Use this option from native Windows to avoid the local Unix folder-creation helper. |

## Repository contents

The [layout](herdr-app/layouts/code-files.json) connects eight [mods](herdr-app/mods). `files-code` provides the file tree and editor. `code-tabs` and `new-menu-code` manage tabs. `spaces-code`, `space-new`, and `remote` open local and remote projects. `agents-limits` and `code-status` draw the agent panel and status bar.

Several mods are adapted from Herdr. File icons come from vscode-icons. [Herdr license](third-party/Herdr-LICENSE.txt) · [Lucide notices](third-party/LICENSE-Lucide.txt) · [vscode-icons attribution](herdr-app/assets/vscode-icons/NOTICE.txt)
