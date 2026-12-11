# Spaces

`spaces-code` lists the spaces in the right sidebar. It shows where each project stands without repeating what is usual, and leaves agent state to the [Agents panel](agents.md).

<img src="screenshots/mod-spaces-code.png" alt="Spaces grouped by machine: Trailhead with its elevation-profile worktree nested below it, trail-map on branch offline-tiles two commits ahead and one behind, and an api space on the build-box machine." width="360">

*Three projects on this computer, one of them with a worktree, and one on another machine.*

- **Avatars.** Each space gets a letter in a color of its own, kept while the space exists.
- **Worktrees** sit under the checkout they belong to, marked with a branch icon.
- **Git state, only when unusual.** After a space's name come the repository, if it differs from the name, the branch, unless it is `main`, `master` or the name itself, and the commits ahead (green) and behind (red) of its upstream. The state follows the folder of the space's first terminal.
- **Machines.** Once you add a machine, the list groups spaces by machine, and a machine without spaces offers **New space there**. A machine's heading has a connection dot, a **+** for a new space there and a fold arrow. A machine that needs a login shows the `hc machine login` command with **Copy**, a machine that was rebuilt offers **Connect**, and **⚠** warns that its agents stop when you disconnect.
- **Switch, menu, order.** Click a space to show it, right-click it for Herdr's space menu, and drag it to reorder spaces on the same machine.
- **New space.** **+** in the heading opens the [New space dialog](remote.md#new-space). A machine's **+** opens [Work on a machine](remote.md#remote-machines) for that machine.
- **The rail.** Narrow the sidebar below 160 px and the list turns into numbered cells with each space's status.

The list looks for changes made outside Herdr, such as a commit in another app, while the window is in front, a few repositories at a time, and catches up when you come back.

To install the list on its own, see [Dependencies and layout placement](../README.md#dependencies-and-layout-placement). It reads the width of the layout node `sidebar`.

---

[Back to the README](../README.md)
