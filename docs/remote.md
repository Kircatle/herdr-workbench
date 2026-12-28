# New Space and Remote Machines

Press **Cmd+N** for a folder on this computer or **Cmd+Shift+N** for a project over SSH. With a remote project you can keep your agent running locally or start it on the host. Both options open a new space.

## New space

<img src="screenshots/new-space.png" alt="New space dialog with choices for a home folder, existing folder, new folder or remote folder" width="470">

Choose **New space…** in the command palette or the tab bar’s **+** menu, or click **+** beside **Spaces**. Press a number to choose immediately, or use **↑** and **↓** followed by **Enter**.

| Key | Choice | What opens |
| --- | --- | --- |
| **1** or **Enter** on the first row | **Home folder** | A terminal in your home folder |
| **2** | **Open folder…** | The system folder picker |
| **3** | **New folder…** | A name field and parent folder. **Change…** chooses a parent and remembers it. |
| **4** | **Folder for a remote machine…** | The [machine picker](#remote-machines) |

**New folder…** here creates a directory with `mkdir -p`. On native Windows, create the directory in Explorer and use **Open folder…**. The folder button in [Spaces](spaces.md#organize-spaces) creates a group in Herdr and leaves the filesystem alone.

## Remote machines

<img src="screenshots/mod-remote.png" alt="Work on a machine with build-box selected, its home folder open and This computer selected under Run on" width="470">

*In this example the files are on build-box. The terminal or agent runs locally.*

1. Open **Work on a machine…** in the command palette or press **Cmd+Shift+N**. If needed, click **Add…** or run `hc machine add my-server` with your SSH alias. Herdr connects over SSH and copies herdr-core to that machine.
2. Choose the **Machine** and **Folder**. **Home** uses the remote home directory. **Open folder…** and **New folder…** browse the host using a Unix shell. Each directory lists up to 500 subfolders. Creating a folder runs `mkdir -p` on the host.
3. Choose **Run on**. The shortcut defaults to **This computer**. The **+** next to a remote machine in [Spaces](spaces.md#start-a-space) selects that host for execution.
4. Under **Start**, press **Enter** for a terminal or choose an installed agent. Number keys **1–9** launch agents when the folder name field has no focus. The list reflects the machine you selected under **Run on**.

| Run on | Terminal and agent | Files in Workbench |
| --- | --- | --- |
| **This computer** | Local, in a folder containing instructions for the agent to use `hc` over SSH. Run remote commands through `hc` yourself in an ordinary shell. | Opens the project on the remote machine. The local folder contains no checkout. |
| **The host’s name** (e.g. **build-box**) | On that machine, in the selected project directory. This also avoids creating a Unix-style local folder on native Windows. | Opens the same remote project. |

### What stays on this computer

With **This computer**, the launcher creates `~/.herdr/remote/<machine>` for the host’s home or `~/.herdr/remote/<machine>@<folder-slug>` for another folder. It saves the host and remote path in Herdr’s shared `remote.folders` map and refreshes `AGENTS.md`, `CLAUDE.md` and `GEMINI.md` there. Local edits to these instruction files can be replaced the next time you start a space.

[Files](editor.md#files-panel) and Project Search can edit the remote project through Herdr’s connection. The [Skillshare panel](skillshare.md) follows the machine running the space, so it stays local in this mode. An agent working through `hc` can read and modify remote files and send project content to its provider.

## Keys

The [Spaces keymap](../packages/spaces/keys.json) binds `cmd-n` to `mod.open:space-new` and `cmd-shift-n` to `mod.open:remote` globally. On Linux and Windows, choose available keys for your setup. For a standalone install, keep both dialogs together as described in the [Spaces recipe](../packages/spaces/RECIPE.md#built-from).

---

[Back to the README](../README.md)
