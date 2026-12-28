# Spaces

`spaces-sidebar` groups spaces by machine in the right sidebar. Make folders for projects or clients, fold them and still see which ones need attention. Workbench keeps the full [Agents list](agents.md) below Spaces.

<img src="../packages/spaces/preview.png" alt="Trailhead with a nested worktree and agent counts, plus a folded Field notes folder with two spaces and an attention dot." width="360">

*Trailhead is open. The red dot on Field notes means an agent needs you in one of its two spaces.*

## Organize spaces

Click a space to switch to it. To group related spaces, right-click one and choose **New folder…**, then drag the others onto the folder. The folder button beside **Spaces** creates an empty group on the active space’s machine. These folders exist only in Herdr. Your project files stay where they are.

- Drag spaces or folders to reorder them on the same machine. Worktrees follow their checkout. **Next Space** follows the new order. A new space on a project you filed joins its folder automatically.
- Right-click a project and choose **New worktree**. [Worktree settings](../packages/spaces/RECIPE.md#worktree-settings) controls which files and folders new checkouts copy or link, including review worktrees.
- Click a folder to fold it. The count shows how many spaces it holds. A dot flags waiting agents and finished or unread replies. The command palette offers **Fold All Folders** and **Unfold All Folders**.
- Right-click a folder to add a subfolder, rename it or remove it. Removing it moves its contents up one level and leaves terminals running.
- Right-click a space or folder for **Color & Icon…**. Choose a color and symbol, paste an emoji or SVG, or import an image. Below 160 px wide, the sidebar keeps the icons and status dots on a compact rail.

## Start a space

| Action | Result |
| --- | --- |
| **+** beside **Spaces** or **This computer**, or **Cmd+N** | [New space](remote.md#new-space) lets you pick or create a directory here or choose a remote folder. |
| A remote machine’s **+** or **New space there** | [Work on a machine](remote.md#remote-machines) opens with that host selected to run the terminal or agent. **Cmd+Shift+N** opens the machine picker directly. |
| A folder’s **+** on hover or **New space here** | Herdr unfolds the group and starts a space immediately in that machine’s home directory. To choose a project directory first, use a machine’s **+** and drag the space into the group. |

## Read a row

The badge counts agents and takes the color of the most urgent status. A blocked helper raises the urgency. An idle agent marked unread counts as done.

Git details follow the first terminal’s directory. The row skips redundant names and the branches `main` and `master`. Hover over the Git details for the repository, branch and commits ahead (green) or behind (red).

Hover over a DDEV, Docker Compose or dev container button before clicking. Green means running, amber means partly running and no dot means stopped. A click stops the running stacks on that button or starts them all if none are running. Right-click the space to control one stack at a time. Running local DDEV projects can also offer **Open site**, **Open Mailpit** and **Open Adminer**.

## What Spaces accesses

- The sidebar watches local repositories and runs Git, shell commands and container discovery on each project’s machine. It uses Herdr’s connection for remote work. It saves folder membership and project paths in Herdr’s shared state.
- Container discovery checks `ddev list`, `docker compose ls` and, when needed, `docker ps`. It uses `find` to locate project configuration files. Starting a stack can download images and run project code. Service links open the reported URLs in your browser.
- Opening a local space’s menu checks installed apps, the profile’s optional `external-apps.json` and, for Obsidian, its vault registry. Selecting an app launches it with the project folder. Imported SVG, PNG and JPEG files up to 2 MB are copied with a local shell into `data/spaces-sidebar/icons/` in the profile. Herdr removes unused copies when you replace them.
- Click a machine heading to fold it. If a machine needs a login, **Copy** copies the `hc machine login` command. For a rebuilt machine, **Connect** removes and re-adds its entry in `hc`.

To install the list on its own, see [Dependencies and layout placement](../README.md#dependencies-and-layout-placement). It reads the width of the layout node `sidebar`.

---

[Back to the README](../README.md)
