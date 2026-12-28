# Workbench Spaces

Group spaces in folders on each machine, see which agents need you and start a terminal or agent here or over SSH. Keep worktrees under their checkouts and put container controls beside the projects they manage.

![Workbench Spaces with an expanded project folder, a nested worktree and a folded folder with an attention dot](preview.png)

## What you see

Between Agent Usage and the separate Agents list in the right sidebar, put **New folder** and **+** beside **Spaces**. Group the scrollable list by machine. Indent each level of folders by 14 px. Give a 30 px space row an 18 px colored initial, emoji or custom icon, a name and muted Git details. Indent worktrees on 28 px rows with a branch icon. Show commits ahead in green and behind in red. Highlight the selected row.

Count agents on each space’s icon. Use the most urgent status color in order of blocked, done, working and idle. Outline idle counts. Include blocked helpers in urgency and treat unread replies as done. Put DDEV, Compose and dev container buttons at the row’s end.

## How it behaves

- Click a space to switch. Hover over Git details for the full branch and counts. Below 160 px, keep icons and status dots on the rail.
- Right-click a space for **New folder…** or a folder for **New subfolder…**. Drag to file, nest or reorder within a machine. Remember the project’s folder for the next space opened there. Removing a folder promotes its contents one level.
- Click a machine or folder heading to fold it. Show the folded folder’s space count and a dot for waiting or finished agents. Offer **Color & Icon…** on both spaces and folders.
- Cmd+N, the Spaces **+** or the local machine’s **+** opens a 460 px dialog. Choose home, an existing folder, a new folder or a remote machine with 1–4 or the arrow keys and Enter.
- Cmd+Shift+N opens the 540 px machine dialog. Choose a host, folder and where to run the terminal or agent. A remote machine’s **+** preselects that host for execution. Start a terminal or press 1–9 for an installed agent.
- A folder’s **+** or **New space here** unfolds the folder and immediately starts a space in that machine’s home directory. File the exact space ID returned by `herdr-app do space.new`.
- Hover over a container button to see what it will start or stop. Use the space menu for individual stacks and available local DDEV service links.

### Worktree settings

Choose **New worktree** from the tab bar’s **+** menu or right-click a space in **Spaces**. Enter a local branch name and press Enter. An existing branch opens in a new checkout. A new branch starts at the current checkout’s HEAD. Herdr opens a space on the same machine under `worktrees.directory`, by default `~/.herdr/worktrees/<repo>/<branch>`.

By default, each new worktree gets a private copy of the untracked root `.env` and symbolic links to existing `.venv` and `venv` directories. This includes [PR and MR worktrees](../gitverse/RECIPE.md#run-the-app-from-a-review).

1. Turn on **Settings → Look → Worktree settings** to show the panel. You can also choose **Worktree settings…** in the command palette or the **New worktree** dialog.
2. In **Copy**, list files or folders that need independent copies. In **Symbolic links**, list paths to share with the original checkout. Enter one path per line, relative to the project root, such as `config/local.json`. Use `/` between folders. Keep `.env` in **Copy** only.
3. Clear either list to disable that action. Clear both to skip setup. Click **Save** to apply the rules to new worktrees across all projects and machines in this Herdr profile. Reopening a worktree leaves it unchanged.

## Built from

Copy `spaces-sidebar`, `space-new`, `remote` and `worktree-code` from `mods/` to the profile’s `mods/`. Keep the bundled icons, license and notice. Merge unused global shortcuts from `keys.json` and run `herdr-app check` on each folder.

Set the existing `spaces` block’s `content.mod` to `spaces-sidebar` under `sidebar`. In Workbench, leave the layout’s `agents` option unset so `agents-limits` handles the agent rows, tasks and navigation order. Read `spaces()`, `panes()`, `machines()`, `agents()`, `terminals()` and shared `agents.unread`. Use Herdr’s `worktree` dialog to open or remove a checkout, `machine-add` to add a host and icons from `workspace-chrome`.

Both `spaces-sidebar` and `new-menu-code` open `worktree-code` with `action: "new"` in a 480 × 310 px dialog. After `git worktree add` succeeds, run `worktree-code/setup.py` on the project machine before `space.new`. Warn on setup failure and still open the space. Git reviews reuses the same helper and the profile’s `worktree-code.rules` lists.

In `code-files`, place the hidden `worktree-settings` block after `git-accounts` with content `{"mod":"worktree-code","props":{"settings":true,"sidebar":true}}`. The `worktree_settings` layout switch shows the panel.

Keep membership and project paths in shared `space.folders`, nesting in `space.folders.parents` and appearance in `space.colors`, `space.icons` and `space.folders.styles`. Use `space.select` and `space.move` so keyboard navigation follows the list. Wait for a readable machine layout before pruning missing spaces.

Open `space-new` and `remote` with `mod.open`. Pass `{machine, there: true}` to `remote` through `openOverlay` for a remote machine’s **+**. Use `pickFolder`, `hc machine ls`, `knownAgents()` and `space.new`.

## Watch out

- Read Git state in the first terminal’s folder and watch local repositories. Run Git, shell commands and container discovery on the project machine through Herdr. Group worktrees by common Git directory. Omit redundant labels and the branches `main` and `master`.
- Automatic setup needs Python 3 on the Linux or macOS project machine, including over SSH. It skips missing sources, tracked paths and unsafe links, and never overwrites an existing destination. An untracked `.env` can be copied even if Git ignores it. The copy has mode `0600`.
- Code you run in a worktree can read copied secrets and change the original files through symbolic links. Installing packages in a linked virtual environment affects every checkout that uses it. Remove sensitive paths from the rules before creating a worktree for untrusted code.
- While active, check `ddev list`, `docker compose ls` and, as needed, `docker ps` every 15 seconds. Use `find` to scan project folders every five minutes. Setting `container_discovery` to false in shared `powertools.features` stops scans and hides controls. Leave running stacks alone.
- On request, run DDEV or Compose `start` or `stop`, using `docker compose up -d` for a new stack. Starts can pull images and run project code. Look up Adminer with `ddev describe --json-output --skip-hooks` on right-click. Open chosen service URLs in the browser.
- Local menus check installed launchers, optional `external-apps.json` and Obsidian’s vault registry. Launch only the selected app. Use a local shell to copy chosen SVG, PNG or JPEG files up to 2 MB into the profile’s `data/spaces-sidebar/icons/`. Accept self-contained SVG and remove unused copies.
- Browsing a remote directory runs a shell over the configured connection. Creating directories uses `mkdir -p`. **Connect** for a rebuilt host removes and re-adds the machine in `hc`.
- **This computer** creates a stand-in under `~/.herdr/remote/` and refreshes its `AGENTS.md`, `CLAUDE.md` and `GEMINI.md`. Store the machine and root in `remote.folders` so Workbench Editor can browse the remote project. Choosing the machine itself starts the space there.

## Done when

A worktree follows its checkout into a folder, **Next Space** follows the new order and reopening the project restores its group. Folding preserves attention dots. Removing the folder leaves terminals running. The local and remote pickers start spaces on the chosen host, while a folder’s **+** puts the new space directly in that group.
