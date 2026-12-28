# Spaces

Group related projects in the right sidebar and switch between a checkout and its worktrees. Each machine has its own folders. Fold a folder to save room and keep an eye on the dot for waiting agents and unread replies.

[Start a space](#start-a-space) · [Create a worktree](#create-a-worktree) · [Read a row](#read-a-row) · [What Spaces accesses](#what-spaces-accesses)

<img src="screenshots/mod-spaces-sidebar.png" alt="Trailhead with a nested worktree and agent counts, plus a folded Field notes folder with two spaces and an attention dot." width="360">

*Trailhead is open. The red dot on Field notes means an agent needs you in one of its two spaces.*

## Organize spaces

Click a space to switch to it. To group related spaces, right-click one and choose **New folder…**, then drag the others onto the folder. The folder button beside **Spaces** creates an empty group on the active space’s machine. These folders exist only in Herdr. Your project files stay where they are.

- Drag spaces or folders to reorder them on the same machine. Worktrees follow their checkout. **Next Space** follows the new order. A new space on a project you filed joins its folder automatically.
- Click a folder to fold it. The count shows how many spaces it holds. A dot flags waiting agents and finished or unread replies. The command palette offers **Fold All Folders** and **Unfold All Folders**.
- Right-click a folder to add a subfolder, rename it or remove it. Removing it moves its contents up one level and leaves terminals running.
- Right-click a space or folder for **Color & Icon…**. Choose a color and symbol, paste an emoji or SVG, or import an image. Below 160 px wide, the sidebar keeps the icons and status dots on a compact rail.

## Start a space

| Action | Result |
| --- | --- |
| **+** beside **Spaces** or **This computer**, or **Cmd+N** | [New space](remote.md#new-space) lets you pick or create a directory here or choose a remote folder. |
| A remote machine’s **+** or **New space there** | [Work on a machine](remote.md#remote-machines) opens with that host selected to run the terminal or agent. **Cmd+Shift+N** opens the machine picker directly. |
| A folder’s **+** on hover or **New space here** | Herdr unfolds the group and starts a space immediately in that machine’s home directory. To choose a project directory first, use a machine’s **+** and drag the space into the group. |

## Create a worktree

**Before opening untrusted code**, review **Settings → Look → Worktree settings**. New worktrees, including pull and merge request reviews, copy the untracked root `.env` and link existing `.venv` and `venv` directories by default. Code you run there can read copied secrets and modify the shared environments. Clear **Copy**, **Symbolic links** or both and click **Save** to disable those actions. The [rules](../packages/spaces/RECIPE.md#worktree-settings) apply to future worktrees across all projects and machines in this profile.

![Worktree settings showing the default copy and link lists. Spaces groups the review under Trailhead.](../packages/spaces/preview.png)

1. Right-click a Git project in **Spaces** or open the tab bar’s **+** menu and choose **New worktree**. You can still open **Worktree settings…** from the dialog.
2. Enter an available local branch or a new name to branch from the current commit. Press **Enter** to open the checkout in a separate space on the same machine. Herdr puts worktrees under `~/.herdr/worktrees` by default.
3. Switch between the two spaces to keep separate terminals and tabs. To return to an existing checkout, choose **Open worktree**. Reopening leaves its setup files alone.

Git creates the checkout. Automatic file setup runs Python 3 on the Linux or macOS project machine. If setup reports a warning, check the files before running the project. It skips missing or tracked paths and preserves existing destinations.

Herdr starts a shell in each new [review space](../packages/gitverse/RECIPE.md#run-the-app-from-a-review). Returning to the original project leaves that space, its branch, running processes and copied files in place. Select the review again in **Spaces** to resume.

## Read a row

The badge counts [agents](agents.md) and takes the color of the most urgent status. A blocked helper raises the urgency. An idle agent marked unread counts as done.

Git details normally follow the first terminal’s directory. A review stays under the project that opened it on the same machine, even if you change directories in its shell. The row skips redundant names and the branches `main` and `master`. Hover over the Git details for the repository, branch and commits ahead (green) or behind (red).

Hover over a DDEV, Docker Compose or dev container button before clicking. Green means running, amber means partly running and no dot means stopped. A click stops the running stacks on that button or starts them all if none are running. Right-click the space to control one stack at a time. Running local DDEV projects can also offer **Open site**, **Open Mailpit** and **Open Adminer**.

## What Spaces accesses

- The sidebar watches local repositories and runs Git, shell commands and container discovery on each project’s machine. It uses Herdr’s connection for remote work. It saves folder membership and project paths in Herdr’s shared state.
- Container discovery checks `ddev list`, `docker compose ls` and, when needed, `docker ps`. It uses `find` to locate project configuration files. Starting a stack can download images and run project code. Service links open the reported URLs in your browser.
- Opening a local space’s menu checks installed apps, the profile’s optional `external-apps.json` and, for Obsidian, its vault registry. Selecting an app launches it with the project folder. Imported SVG, PNG and JPEG files up to 2 MB are copied with a local shell into `data/spaces-sidebar/icons/` in the profile. Herdr removes unused copies when you replace them.
- Click a machine heading to fold it. If a machine needs a login, **Copy** copies the `hc machine login` command. For a rebuilt machine, **Connect** removes and re-adds its entry in `hc`.

The [Spaces package](../packages/spaces/RECIPE.md#built-from) includes the sidebar (`spaces-sidebar`), local and remote pickers (`space-new` and `remote`) and worktree creation and settings (`worktree-code`).

---

[Back to the README](../README.md)
