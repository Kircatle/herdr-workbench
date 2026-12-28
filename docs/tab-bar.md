# Tab Bar

`code-tabs` draws the space's tabs across the top of the window, and `new-menu-code` is the menu behind its **+**. Files from the [editor](editor.md), terminals and agents share one row.

<img src="screenshots/mod-code-tabs.png" alt="Three tabs: the Tests terminal, the planner.py editor with a Python icon, and a Codex agent named after its task with a working spinner." width="480">

*A terminal, an editor tab and a working agent.*

- **What a tab shows.** An editor tab shows the file's icon and name. An agent's tab shows the program's icon and the agent's own title, with a spinner while it works and a dot when it is done or needs you. A tab you named keeps its name.
- **Previews.** A file previewed from the tree has its tab in italics until you keep it. Double-click the tab to keep it. Double-clicking any other tab renames it.
- **Switch and move.** Click a tab, or scroll over the bar, one tab per notch. Drag a tab to reorder it. Drop a file from the tree onto the bar to open it at that spot.
- **Close.** The **×** on the active tab or a middle click closes a tab.
- **The tab menu.** Right-click a tab for Rename, New tab, Close, Close Others, Close to the Right, Close to the Left, Close All Files and Close All. Close All Files appears when the space has both file tabs and other tabs. A bulk close asks first when it would end running programs or close the space.
- **The side panel.** **Files** and **Changes** on the left icon bar show or hide the left panel. Each space remembers its choice.
- **[OpenSpec](editor.md#openspec-reader).** Click **OpenSpec** or press **Cmd+Option+O** to switch the center between your current tab and the reader. Click any tab to return to it.
- **[Skillshare](skillshare.md).** The fourth icon opens the library beside the active tab.
- **Workspace controls.** At the bottom of the left bar, the magnifier finds a tab, space or agent. The button below it hides the entire right sidebar. Click again to restore its width. Hover over any icon for its name.
- **New terminals.** **Cmd+T**, **Terminal** in the **+** menu and **New tab** in the tab menu open a terminal. From an editor, it starts in the last terminal folder of that space, or in the project folder when the space has none.
- **Window buttons.** On Windows and Linux, where the system draws none, the bar has minimize, maximize and close.

## The + menu

<img src="screenshots/mod-new-menu-code.png" alt="The + menu: Terminal, the installed agents Claude Code, Codex, and Cursor with number keys, two agents that are not installed, then New space, New worktree, and Open worktree." width="260">

- **Terminal**, with its key.
- **Start an agent.** The agent CLIs installed on the space's machine, started in a new tab of the space. **1** to **9** start the first nine. Up to two agents that are not installed appear dimmed below them.
- **New space…** opens the [New space dialog](remote.md#new-space).
- **New worktree…** and **Open worktree…** open Herdr's worktree dialogs for the focused folder.

The menu remembers each machine's agents and shows them at once while it checks again.

## Default shell

On macOS and Linux, new terminals use the [default shell of the machine running them](https://github.com/herdrdev/herdr-core/blob/v0.1.23/README.md#default-shell). If herdr-core already sees fish in `$SHELL`, no setup is needed. In [Work on a machine](remote.md#remote-machines), choose the machine's name under **Run on** to use its shell. **This computer** keeps the terminal local.

To choose fish just for Herdr, create or edit `~/.config/herdr-core/config.toml` on that machine. If `XDG_CONFIG_HOME` is set, use `$XDG_CONFIG_HOME/herdr-core/config.toml`. Set `shell` once at the top of the file, before any section headers.

```toml
shell = ["fish"]
```

If Herdr can't find fish, replace `fish` with the full path from `command -v fish`. For another shell, use its name or path and list each argument separately, for example `shell = ["/bin/bash", "-l"]`.

Open **+ → Terminal** and run [`status fish-path`](https://fishshell.com/docs/current/cmds/status.html) to verify fish is running. Existing tabs keep their shells. No restart is needed. Remove the `shell` line to follow the machine's default again.

## Keys and commands

The keys are in `keys.json` under `layout:code-files`: **Cmd+T** opens a terminal, **Cmd+Alt+T** closes the other tabs, and **Cmd+K Cmd+W** closes every tab in the space. Put them under your own layout's section to use them there. The command palette lists Tabs: Close Others, Close to the Right, Close to the Left, Close All Files and Close All.

In a GigaCode prompt, **Cmd+Z** undoes the last edit and **Cmd+Shift+Z** redoes it. The tab bar sends GigaCode its Control shortcuts. Other terminals receive the original Command shortcuts.

**Files** and **Changes** control the left `panel`. Its `panel-body` stack in `code-files` holds `files`, `changes` and `search`. The magnifier in Files opens [Project Search](editor.md#project-search) in the same panel.

To install the tab bar on its own, see [Dependencies and layout placement](../README.md#dependencies-and-layout-placement).

---

[Back to the README](../README.md)
