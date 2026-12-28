# Workbench Spaces

Keep projects, branches and pull request reviews together in the sidebar. Start a space locally or over SSH, choose what new worktrees inherit and see which projects have running containers or agents waiting for you.

![Worktree settings on the left and a review nested under Trailhead in the Spaces sidebar](preview.png)

## What you see

Place **Spaces** between Agent usage and the Agents list in the right sidebar. Put **New folder** and **+** beside the heading. Group the scrollable list by machine and indent each folder level by 14 px. Give a 30 px space row an 18 px colored initial, emoji or custom icon, a name and muted Git details. Indent worktrees on 28 px rows with a branch icon. Show commits ahead in green and behind in red. Highlight the selected row.

Count agents on each space’s icon. Use the most urgent status color in order of blocked, done, working and idle. Outline idle counts. Include blocked helpers in urgency and treat unread replies as done. Put DDEV, Compose and dev container buttons at the row’s end.

## How it behaves

- Click a space to switch. Hover over Git details for the full branch and counts. Below 160 px, keep icons and status dots on the rail.
- Right-click a space for **New folder…** or a folder for **New subfolder…**. Drag to file, nest or reorder within a machine. Remember the project’s folder for the next space opened there. Removing a folder promotes its contents one level.
- Click a machine or folder heading to fold it. Show the folded folder’s space count and a dot for waiting or finished agents. Offer **Color & Icon…** on both spaces and folders.
- Cmd+N, the Spaces **+** or the local machine’s **+** opens a 460 px dialog. Choose home, an existing folder, a new folder or a remote machine with 1–4 or the arrow keys and Enter.
- Cmd+Shift+N opens the 540 px [machine dialog](../../docs/remote.md#remote-machines). Choose a host and folder. **This computer** runs a local agent against the remote files. Choose the host’s name to run there instead. A remote machine’s **+** preselects that host for execution. Press Enter for a terminal or 1–9 for an installed agent.
- A folder’s **+** or **New space here** unfolds the folder and immediately starts a space in that machine’s home directory.
- Hover over a container button to see what it will start or stop. Use the space menu for individual stacks and available local DDEV service links.

### Worktree settings

Choose **New worktree** from the tab bar’s **+** menu or a project’s context menu in **Spaces**. Enter a local branch name and press Enter. An available branch opens in a new checkout. A new branch starts at the current commit. Herdr opens a space on the same machine. Use **Open worktree** to return to an existing checkout.

By default, each new worktree gets a private copy of the untracked root `.env` and symbolic links to existing `.venv` and `venv` directories. This includes [PR and MR worktrees](../gitverse/RECIPE.md#run-the-app-from-a-review), which start a shell automatically. **Review the rules before opening untrusted code.** Code you run there can read copied secrets and change shared environments.

1. Turn on **Settings → Look → Worktree settings** to show the panel. You can also choose **Worktree settings…** in the command palette or the **New worktree** dialog.
2. In **Copy**, list files or folders that need independent copies. In **Symbolic links**, list paths to share with the original checkout. Enter one path per line, relative to the project root, such as `config/local.json`. Use `/` between folders. Keep `.env` in **Copy** only.
3. Clear either list to disable that action. Clear both to skip setup. Click **Save** to apply the rules to new worktrees across all projects and machines in this Herdr profile. Reopening a worktree leaves it unchanged. **Reset to defaults** fills in the original paths for you to review before saving.

## Built from

Copy these four folders from `mods/` to the profile’s `mods/`. Keep the [license](mods/spaces-sidebar/LICENSE.txt), [notice](mods/spaces-sidebar/NOTICE.txt), bundled icons and helpers. Merge unused global shortcuts from [keys.json](keys.json) and run `herdr-app check` on each folder.

| Mod | Role in Workbench |
| --- | --- |
| [`spaces-sidebar`](mods/spaces-sidebar) | Project groups, Git state, agent badges and container controls |
| [`space-new`](mods/space-new) | Local folder chooser and entry point to the machine picker |
| [`remote`](mods/remote) | Remote folder browser and terminal or agent launcher. Uses `space-new/home.svg`. |
| [`worktree-code`](mods/worktree-code) | New worktree dialog, shared settings and the `setup.py` helper for regular and review checkouts |

Set the existing `spaces` block’s `content.mod` to `spaces-sidebar` under `sidebar`. In Workbench, leave the layout’s `agents` option unset so `agents-limits` handles the agent rows, tasks and navigation order. Read `spaces()`, `panes()`, `machines()`, `agents()`, `terminals()` and shared `agents.unread`. Use Herdr’s `worktree` dialog to open or remove a checkout, `machine-add` to add a host and icons from `workspace-chrome`.

Both `spaces-sidebar` and the Editor package’s `new-menu-code` open `worktree-code` with `action: "new"` in a 480 × 310 px dialog. Use `worktrees.directory` from the profile’s settings, by default `~/.herdr/worktrees`. Append the repository name and a folder name derived from the branch. After `git worktree add` succeeds, run `worktree-code/setup.py` on the project machine before `space.new`. Warn on setup failure and still open the space. The Git reviews mod reuses the same helper and the profile’s `worktree-code.rules` lists.

In `code-files`, place the hidden `worktree-settings` block after `git-accounts` with content `{"mod":"worktree-code","props":{"settings":true,"sidebar":true}}`. The `worktree_settings` layout switch shows the panel.

Keep membership and project paths in shared `space.folders`, nesting in `space.folders.parents` and appearance in `space.colors`, `space.icons` and `space.folders.styles`. Use `space.select` and `space.move` so keyboard navigation follows the list. Wait for a readable machine layout before pruning missing spaces.

Open `space-new` and `remote` with `mod.open`. Pass `{machine, there: true}` to `remote` through `openOverlay` for a remote machine’s **+**. Use `pickFolder`, `hc machine ls`, `knownAgents()` and `space.new`. For a folder’s **+**, file the exact space ID returned by `herdr-app do space.new`.

## Watch out

- Read Git state in the first terminal’s folder and watch local repositories. Run Git, shell commands and container discovery on the project machine through Herdr. Group worktrees by common Git directory. For a review space, keep the worktree root and prefer the space that opened the review on that machine, even when its terminal changes directories. Omit redundant labels and the branches `main` and `master`.
- Automatic setup needs Python 3 on the Linux or macOS project machine, including over SSH. It skips missing sources, tracked paths and unsafe links, and never overwrites an existing destination. An untracked `.env` can be copied even if Git ignores it. The copy has mode `0600`.
- Each list accepts untracked files and folders. Reject duplicates, overlapping paths, parent traversal and links to `.env`. Allow at most 64 paths across both lists. Installing packages in a linked virtual environment affects every checkout that uses it.
- While active, check `ddev list`, `docker compose ls` and, as needed, `docker ps` every 15 seconds. Use `find` to scan project folders every five minutes. Setting `container_discovery` to false in shared `powertools.features` stops scans and hides controls. Leave running stacks alone.
- On request, run DDEV or Compose `start` or `stop`, using `docker compose up -d` for a new stack. Starts can pull images and run project code. Look up Adminer with `ddev describe --json-output --skip-hooks` on right-click. Open chosen service URLs in the browser.
- Local menus check installed launchers, optional `external-apps.json` and Obsidian’s vault registry. Launch only the selected app. Use a local shell to copy chosen SVG, PNG or JPEG files up to 2 MB into the profile’s `data/spaces-sidebar/icons/`. Accept self-contained SVG and remove unused copies.
- Browsing a remote directory runs a shell over the configured connection. Creating directories uses `mkdir -p`. **Connect** for a rebuilt host removes and re-adds the machine in `hc`.
- **This computer** creates a stand-in under `~/.herdr/remote/` and refreshes its `AGENTS.md`, `CLAUDE.md` and `GEMINI.md`. Store the machine and root in `remote.folders` so Workbench Editor can browse the remote project. Choosing the machine itself starts the space there.

## Done when

- A worktree follows its checkout into a folder. **Next Space** follows the new order and reopening the project restores its group. Folding preserves attention dots. Removing the folder leaves terminals running.
- The local and remote pickers start spaces on the chosen host. A folder’s **+** puts the new space directly in that group.
- In a disposable project with dummy files, verify that changes to a copied file stay in the new checkout and changes through a symbolic link reach the original. Clear both lists and save. The next worktree gets neither, and the first worktree keeps both.
