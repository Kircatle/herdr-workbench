# Skillshare in Herdr

Workbench includes the original [Skillshare panel](https://github.com/runkids/skillshare/tree/41be242745a2a1005016de427991a5e517f3ea0d/herdr/skillshare-mod)
(version 0.38.6) in the `code-files` layout. Install and configure the
[Skillshare CLI](https://github.com/runkids/skillshare#installation) on
each machine where you manage skills.

Open **Skillshare** on the left icon bar. The panel follows the current space's
machine and the focused terminal's folder. In a Skillshare project, switch
between **Project** and **Global**, or choose **All** to see both libraries.

- **Overview** shows which tools need a sync. **Sync** applies pending
  changes to those tools.
- **Library** lists skills, agents, MCP servers, plugins, hooks and extras.
  Click **+** to install a skill from a repository, or open a skill to
  preview, update, enable, disable or uninstall it.
- **Machines** shows the CLI version, sync status and any warnings for
  each machine. You can update the CLI here.

## Move a library to another computer

Workbench installs the panel. The skills live in a separate repository.
On a new machine with Skillshare installed and no existing configuration,
replace `<skills-repository-url>` with your library's Git URL. This command
pulls the skills and syncs them to Codex, Cursor and Claude Code in merge mode.

```sh
skillshare init --remote '<skills-repository-url>' --targets codex,cursor,claude --mode merge --no-copy --no-skill
```

If you need the URL, run `git -C ~/.config/skillshare/skills remote get-url origin`
on the original computer. Use the repository URL without embedded credentials.

## Publishing changes to Git

The panel no longer commits or pushes changes when you install or update
skills or click **Sync**. If you keep your global library in Git, click
the repository at the bottom of the panel to review changed files and
see how many commits are waiting to push or pull.

With an upstream branch configured, use **Commit and push** to publish
local changes. **Sync both ways** commits local changes, merges changes
from the remote, pushes the result and syncs your tools. Review the whole
list first, including any files you edited outside the panel.

## Layout and panel updates

To add the panel to a custom layout, copy [the mod folder](../packages/skillshare/mods/skillshare)
into the profile's `mods` directory. Place the `skillshare-panel` node from
[code-files.json](../layouts/code-files.json) before the right sidebar,
outside the Files and Changes stack. Workbench uses `code-tabs` to draw
`skillshare-toggle` in the left icon bar. For a standalone button beside
your tabs, use a 118 px block with `{"mod":"skillshare","props":{"role":"toggle"}}`.

When a newer release is available, **Update panel** in the header updates
the installed mod and keeps your layout and other mods in place.

---

[Back to the README](../README.md)
