# Install Herdr Workbench

[First install](#download-workbench) · [Manual install](#manual-installation) · [Verify](#verify-and-activate) · [Update or switch back](#update-or-switch-back) · [Requirements](#requirements-by-feature) · [Individual mods](#install-individual-mods) · [Full macOS setup](#setting-up-another-mac)

Install [Herdr Desktop](https://github.com/herdrdev/herdr-app#install), then start it once to create your profile. Keep the window open to switch layouts. Verify the command line tools with `herdr-app --version` and `hc --version`.

Read the [access notes](../RECIPE.md#watch-out) before installing. Workbench runs programs and reads and edits files on the project machine, including over SSH. The Agents list can access Cursor through macOS Keychain. Skillshare checks for updates. Saved provider tokens and review caches are unencrypted in the profile.

> **Before opening untrusted code**, review **Settings → Look → Worktree settings**. Clear **Copy** to skip the default untracked root `.env` copy and **Symbolic links** to skip links to `.venv` and `venv`. Click **Save**. The settings apply to new worktrees across this profile. A new review space starts a shell in the worktree.

## Download Workbench

Run these commands in Terminal or PowerShell. Alternatively, use GitHub’s **Code → Download ZIP**, extract it, and open a shell in the folder containing `install.py`.

```sh
git clone https://github.com/Kircatle/herdr-workbench.git
cd herdr-workbench
```

For a first install, use `python3 install.py --add` (Windows `py -3 install.py --add`) and [check the mods and switch layouts](#verify-and-activate). This copies all five packages and the layout, merges free shortcuts and lists any shortcuts it kept. It stops before writing if a mod or layout name is taken. See the [Python installer](#python-installer) for updates and optional integrations.

## Manual installation

For a first install without Python, use the file-copy tools that come with your OS. Start from the repository root. If a name is taken, give the incoming copy a new name and update its references as described in [AGENTS.md](../AGENTS.md).

**1. Copy the mods and layout.** Keep each mod directory intact, including file icons, Markdown assets and worktree helpers.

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

**2. Merge the shortcuts.** Open your profile’s `keys.json` alongside the [Workbench key bindings](../keys.json). Copy the individual bindings into the matching sections, including both `> Input` sections for Project Search. Add any missing section once. Keep existing assignments unless you want to replace them. [Keys](keys.md) lists what each binding does.

## Verify and activate

**Check all fifteen installed mods.** Run `herdr-app check` on each folder you copied. Start in the checkout. On macOS or Linux, run

```sh
sh -c '
  set -e
  appDir="${HERDR_APP_HOME:-${XDG_CONFIG_HOME:-$HOME/.config}/herdr-app}"
  for mod in packages/*/mods/*; do
    herdr-app check "$appDir/mods/${mod##*/}"
  done
'
```

In PowerShell, run this from the checkout.

```powershell
$appDir = if ($env:HERDR_APP_HOME) {
    $env:HERDR_APP_HOME
} elseif ($env:XDG_CONFIG_HOME) {
    Join-Path $env:XDG_CONFIG_HOME 'herdr-app'
} else {
    Join-Path $env:USERPROFILE '.config\herdr-app'
}
foreach ($mod in (Get-ChildItem -Path '.\packages\*\mods\*' -Directory)) {
    herdr-app check (Join-Path $appDir "mods\$($mod.Name)")
    if ($LASTEXITCODE -ne 0) { throw "Check failed for $($mod.Name)" }
}
```

**Activate Workbench.** With Herdr running, use these commands on any platform. The file tree should appear on the left and **Spaces** on the right. Click **Skillshare** to collapse its panel.

```sh
herdr-app do layout.switch --name code-files
herdr-app status
```

Check for `"layout": "code-files"` and an empty `errors` list. Open a project, click the magnifier in **Files** and search for a word in a saved file. Open a match and use **×** to return to Files. Check the [other panels](../RECIPE.md#done-when) you plan to use.

**Optional settings and hooks.** Merge the [example notes](../AGENTS.local.md) and [display settings](../settings.json) into the matching profile files if you want them. For Cursor CLI status on macOS, follow [Cursor CLI Status](cursor-status.md#install). For GigaCode, follow [GigaCode CLI](gigacode.md).

## Python installer

For a new gallery install, use `--add` as described [above](#download-workbench). For an existing Workbench installation or the full setup, the commands below **replace matching files and shortcuts**. They back up changed originals beside the profile and print the backup path. Check for name conflicts with other packages first, especially Agent Usage and Skillshare.

| Platform | Command |
| --- | --- |
| macOS or Linux | `python3 install.py` |
| Windows PowerShell | `py -3 install.py` (or `python install.py` with Python 3 on PATH) |

The installer uses `HERDR_APP_HOME` when set, then `$XDG_CONFIG_HOME/herdr-app`, then `~/.config/herdr-app`. Add `--settings` for display and sound preferences and `--usage-online` for the [optional online quota checks](#setting-up-another-mac). On macOS, add `--cursor` for Cursor CLI status hooks. On macOS or Linux, initialize the [GigaCode submodule](gigacode.md) and add `--gigacode` for its launcher and status hooks. Use `--codex-tasks` to enable [task lists](agents.md#agent-tasks) in new Codex sessions started by Herdr. [Check the installed mods and activate Workbench](#verify-and-activate).

The installer writes files atomically and keeps changed originals under `herdr-workbench-backups/` beside the profile. GigaCode keeps separate backups. Outside `--add` mode, the installer also adds missing [agent notes](../AGENTS.local.md) and creates an empty language-server list if neither the new nor the legacy configuration exists.

## Update or switch back

After `git pull --ff-only`, run `git submodule update --init integrations/gigacode` if you use GigaCode. For a full install, repeat your installer command. For a gallery install, `--add` will stop at the existing names. Review the changes, update only your Workbench copies and merge any new shortcuts. Keep any local renames. Run the mod checks again.

Upgrading from `spaces-code`? Copy `packages/spaces/mods/spaces-sidebar` into your profile’s `mods/` and set the `spaces` block’s `content.mod` to `spaces-sidebar` if you maintain a custom layout. The full installer makes this change in `code-files` and leaves the old mod available for other layouts.

To switch back to Herdr’s default layout, run `herdr-app do layout.switch --name main`. The global key bindings apply across layouts. Restore entries from your saved `keys.json` if you want the previous shortcuts back.

## Install individual mods

Open the [mod list](../README.md#mod-packages) and read the package recipe first. Keep Herdr’s shipped layouts intact. To make an editable copy of the default layout, choose a free name and run `herdr-app do layout.clone --name main --as my-layout`. This switches to the copy.

1. Check that the incoming mod names are free. Copy the required directories from `packages/<package>/mods/` into the profile’s `mods/`. Preserve helpers, icons and licenses. Rename incoming copies and all references if a name is taken.
2. Follow the recipe’s **Built from** section to place the blocks in your layout. The [layout tree](../RECIPE.md#rebuild-the-window) and [JSON](../layouts/code-files.json) show the block IDs, properties and commands that tie the panels together.
3. Merge free bindings from the package’s `keys.json` if it has one. Change `layout:code-files` to the name of your layout, for example `layout:my-layout`. Check each installed mod with `herdr-app check`, then test the actions under **Done when** in the recipe.

| Package | What to keep together |
| --- | --- |
| [Editor](../packages/editor/RECIPE.md#built-from) | Keep `files-code/assets/` with the file tree. Search uses the editor bridge, OpenSpec shares the Markdown renderer and the **+** menu calls the Spaces dialogs. |
| [Spaces](../packages/spaces/RECIPE.md#built-from) | The local and remote pickers reference each other. Keep `worktree-code/setup.py` with the worktree dialog. |
| [Agent Usage](../packages/agent-usage/RECIPE.md#built-from) | Put the widget above Spaces and the agent list below it. Keep the list’s Python helper for Cursor readings. |
| [Git reviews](../packages/gitverse/RECIPE.md#built-from) | The dialog works on its own. Workbench adds editor comparisons, media previews and worktree setup through Editor and Spaces. |
| [Skillshare](../packages/skillshare/RECIPE.md#built-from) | The CLI runs on the space’s machine. Workbench’s activity bar toggles the library panel. |

## Requirements by feature

- Workbench was built against Herdr Desktop 0.1.21 and herdr-core 0.1.23 and tested on macOS. Linux desktop and native Windows installations still need end-to-end testing.
- **Git and Python.** Install Git for the change marks. Several file operations and navigation helpers run `python3` by name. On Windows, check that `python3 --version` prints a version in a new terminal, even if you used `py -3` for the installer. The native Windows file tree also uses Windows PowerShell (`powershell.exe`).
- **Spaces.** [Container discovery](spaces.md#what-spaces-accesses) uses a Unix shell, `find`, Docker Compose and DDEV on the project machine. Starting a stack may pull images and run project code. You can use folders and Git without container tools.
- **Worktree setup.** Automatic copies and links use Python 3 on the Linux or macOS project machine. Herdr skips tracked paths and unsafe links, preserves existing destinations and gives each copied `.env` owner-only access (`0600`).
- **Project Search.** Install ripgrep (`rg`) on each machine that holds projects you search. Search runs Git and shell commands there and reads saved files. Replace writes directly to disk. Remote searches and edits use Herdr’s connection to that machine. Search makes no calls to an online search service.
- **[OpenSpec Reader](editor.md#openspec-reader).** The reader scans saved Markdown using a shell, Git, `find` and `awk` on the project machine through Herdr. Documents and Git diffs share the editor’s syntax colors, image loader and offline Mermaid renderer (local Python 3 and Node.js 20+). Web images load on request. **Ask** reads the clipboard. Sending comments uses `hc send`. **Start agent** opens a new tab with your message. The agent can edit files and share project content with its provider. **Link agent** sends no message.
- **Highlighting and language servers.** TextMate highlighting needs Node.js and a local VS Code or Cursor. Completions, hover, definitions and references use the [language tools](editor.md#language-servers) on the machine that holds the project.
- **[Git reviews](../packages/gitverse/RECIPE.md).** Git reads remote URLs and compares existing commits on the project machine. **Refresh** needs Git credentials there for noninteractive fetches, including in SSH spaces. The local app calls the providers’ HTTPS APIs for all known repositories. Saved accounts require local Python 3 and POSIX permissions. The profile holds server settings in `git-hosts.json` and unencrypted tokens, saved lists and compressed review data in `git-hosts-private/`. Keep these files out of shared layouts. For GitVerse, you can push a merge commit to an unprotected target with local Git 2.38+ and Git credentials. This can leave the request open on GitVerse.
- **Review worktrees.** The project machine needs Python 3, Git with `--no-lazy-fetch` support and space for the reviewed files. Preparation uses the existing Git objects without fetching or running project code. Herdr keeps the worktrees and local branches after you exit PR mode.
- **Skillshare.** Install and configure the Skillshare CLI on each machine where you use the [Skillshare panel](skillshare.md). **Sync** applies changes to your tools. To publish changes to Git, open the source repository at the bottom of the panel.
- **Usage limits.** `agents-limits` runs `python3`. Codex limits come from the active session on macOS or Linux, and Cursor limits from the macOS Keychain and Cursor's API.
- **Agent Usage.** Install Node.js 18+ on each machine you want to include in the dashboard. If the macOS app cannot find Node on PATH, the local collector checks the nvm default, managed installations under `/Applications/Node.js/ARM`, `/opt/homebrew/bin` and `/usr/local/bin`.
- **Remote folders.** The remote folder picker expects a Unix shell on the machine.

## Setting up another Mac

For the full setup, open Herdr Desktop once and leave it running. This command can replace matching files and shortcuts. Install Git, ripgrep, Python 3, Node.js 20+ and the agent CLIs you use. To get the GigaCode launcher, install `gigacode` first and put `~/.local/bin` on PATH.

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
- Sign in to your CLIs on the new machine. Reconnect SSH machines and verify [subscription links](agents.md#agent-usage) there. Install language servers in the projects that need them and set up [your Skillshare library](skillshare.md#move-a-library-to-another-computer) separately.
- Credentials, terminal sessions, project paths, account links and usage history stay on their original machine.

[Back to Workbench](../README.md)
