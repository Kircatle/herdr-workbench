# Workbench Spaces

Group projects by machine, see worktrees beneath their checkouts and start a terminal or agent in a folder here or over SSH. Keep the project list compact by showing only unusual Git state.

![Workbench Spaces](preview.png)

## What you see

In the right sidebar, a **Spaces** heading and **+** sit above a scrollable list. Each 30 px row has an 18 px colored initial or emoji, a project name and muted Git details. Worktrees get indented 28 px rows with a branch icon. Green and red arrows show commits ahead and behind. The selected row uses Herdr’s selection color.

## How it behaves

- Click a space to switch, right-click for its menu or drag within one machine to reorder. Click a machine heading to fold it. Below 160 px, numbered cells show a solid dot for blocked or done and a small point for working or idle, each in the corresponding status color.
- Cmd+N or the heading’s **+** opens a 460 px dialog. Choose home, an existing folder, a new folder or a remote machine with 1–4 or the arrow keys and Enter.
- Cmd+Shift+N opens the 540 px machine dialog. Choose a host, folder and where to run the terminal or agent. A remote machine’s **+** preselects that host for execution. Start a terminal or press 1–9 for an installed agent.

## Built from

Copy `spaces-code`, `space-new` and `remote` from `mods/` to the profile’s `mods/`. Merge unused global shortcuts from `keys.json` and run `herdr-app check` on each folder.

Use `spaces-code` in a `spaces` block under `sidebar`. Read `spaces()`, `panes()` and `machines()`. Run Git through `exec` in each first terminal’s folder, grouping by common Git directory. Omit main, master and redundant labels. Use `space.select`, `space.move`, the shipped `menu` and `machine-add`, and icons from `workspace-chrome`.

Open the two dialogs with `mod.open`. Pass `{machine, there: true}` to `remote` through `openOverlay` for a machine’s **+**. Use `pickFolder`, `hc machine ls`, `knownAgents()` and `space.new`.

## Watch out

Browsing runs a shell over the configured connection. Creating folders uses `mkdir -p`. **Connect** for a rebuilt host removes and re-adds the machine in `hc`.

**This computer** creates a stand-in under `~/.herdr/remote/` and refreshes its `AGENTS.md`, `CLAUDE.md` and `GEMINI.md`. Store the machine and root in `remote.folders` so Workbench Editor can browse the remote project. Choosing the machine itself starts the space there.

## Done when

A worktree follows its checkout, a folded machine stays folded, and narrowing the sidebar keeps the active space visible. A remote start opens a fresh space on the chosen execution host.
