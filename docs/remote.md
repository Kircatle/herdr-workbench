# New Space and Remote Machines

Two dialogs open projects: `space-new` for a folder on this computer, and `remote` for a folder on another machine. Both work in any layout.

## New space

<img src="screenshots/new-space.png" alt="New space dialog with choices for a home folder, existing folder, new folder, or remote folder" width="470">

*The dialog that **Cmd+N** opens.*

- **Home folder** opens a space in your home folder. **Enter** chooses it.
- **Open folder…** picks an existing folder with the system's folder picker.
- **New folder…** makes a folder with `mkdir -p` under a parent folder, shown below the name. **Change…** picks another parent, and the dialog remembers it.
- **Folder for a remote machine…** hands over to [Work on a machine](#remote-machines).
- **1** to **4** choose a row, and **Up** and **Down** move.

Open it with **Cmd+N**, **New space…** in the command palette or the tab bar's **+** menu, or the **+** above Spaces. On native Windows, use **Open folder…** for an existing folder: **New folder…** runs the Unix command `mkdir -p`, so create the folder in Explorer first.

## Remote machines

<img src="screenshots/mod-remote.png" alt="Work on a machine dialog: machine build-box, folder Home (/root), run on This computer, and a Start list with Terminal, Claude Code, Codex, and Cursor." width="470">

*Starting work on the machine `build-box`, with agents on this computer.*

Add a machine first with **Add machine**, **Add…** in the dialog, or `hc machine add my-server` with your own SSH alias. Then open **Work on a machine…** and choose:

- **Machine:** one of the machines `hc` knows. The dialog shows new ones as they are added.
- **Folder:** the machine's home, an existing folder from a browser of the machine's folders, or a new folder made there.
- **Run on:** where terminals and agents run, as below.
- **Start:** a terminal, or one of the installed agents with **1** to **9**. Every start makes a new space.

| Run on | What happens |
| --- | --- |
| **This computer** | The terminal or agent runs here, in a stand-in folder under `~/.herdr/remote/`. Its `AGENTS.md`, which `CLAUDE.md` and `GEMINI.md` import, tells agents to read, edit and run things on the machine through `hc`. The Files panel shows the folder on the machine. |
| **The machine** | Herdr starts the terminal or agent in the folder on the machine, in a space that lives there. Use this from native Windows to avoid the local Unix stand-in folder. |

The stand-in folder is `~/.herdr/remote/<machine>` for the machine's home, or `~/.herdr/remote/<machine>@<folder>` for another folder. The dialog rewrites its `AGENTS.md` each time, and asks agents to check before anything destructive on the machine.

Open it with **Cmd+Shift+N**, **Work on a machine…** in the command palette, the last row of **New space**, or a machine's **+** in [Spaces](spaces.md). The folder browser expects a Unix shell on the machine.

## Keys

The keys are in `keys.json` under `global`: `"cmd-n": "mod.open:space-new"` and `"cmd-shift-n": "mod.open:remote"`. On Linux and Windows, choose your own, such as `ctrl-shift-n`.

To install the dialogs on their own, see [Dependencies and layout placement](../README.md#dependencies-and-layout-placement).

---

[Back to the README](../README.md)
