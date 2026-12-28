# Skillshare in Herdr

Use **Skillshare** to inspect a skill, see which tools need an update and sync
your library. Workbench opens the panel beside the active tab. Click the
Skillshare icon on the left to hide or reopen it independently of Files.

![Skillshare Overview beside a rendered README, with two changes to sync and an available update](../packages/skillshare/preview.png)

Install and configure the [Skillshare CLI](https://github.com/runkids/skillshare#installation)
on each machine where you manage skills. Check the location in the header
before making changes. The panel follows the current space’s machine and
the focused terminal’s folder. If you chose **This computer** for a
[remote project](remote.md#remote-machines), Skillshare runs locally.
In a Skillshare project, switch between **Project** and **Global**, or choose
**All** to see both libraries.

- **Overview** shows which tools need a sync. **Sync** applies pending
  changes to those tools.
- **Library** lists skills, agents, MCP servers, plugins, hooks and extras.
  Click **+** to install a skill from a repository, or open a skill to
  preview, update, enable, disable or uninstall it.
- **Machines** shows the CLI version, sync status and any warnings for
  each machine. You can update the CLI here.

## Install and sync a skill

1. Open **Library → +**. Choose the destination and enter a repository URL
   or `owner/repo`. Use a URL without embedded credentials. The panel keeps
   the six most recent sources in Herdr’s shared state.
2. If the repository offers multiple skills, choose which ones to install.
   Skillshare audits the selection. **Replace** overwrites a skill with
   the same name, including local edits.
3. If the audit stops installation, review the findings. With an agent
   available, you can ask it to investigate. Check the recipient and text
   before choosing **Send**. This submits the message to the agent through
   `hc send`. The agent may share the findings with its provider.
4. After installation, click **Sync** to apply pending changes to your
   configured tools. Review the scope first. Sync can also update native
   hook files, MCP settings and plugins.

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

Installing or updating skills and using **Sync** leave Git publishing to
you. If you keep your global library in Git, click the repository at the
bottom of the panel to see changed paths and commits waiting to push or
pull. The dialog lists up to 40 paths. Check the full diff in your source
repository before publishing, including edits made outside the panel.

With an upstream branch configured, use **Commit and push** to publish
local changes. **Sync both ways** commits local changes, merges changes
from the remote, pushes the result and syncs your tools. If it pauses on
conflicts, applying your choices continues the push.

## Layout and panel updates

Workbench bundles the original [Skillshare panel](https://github.com/runkids/skillshare/tree/41be242745a2a1005016de427991a5e517f3ea0d/herdr/skillshare-mod)
(version 0.38.6). The version in the header belongs to the CLI on the
selected machine. See the [Skillshare recipe](../packages/skillshare/RECIPE.md#built-from)
for standalone placement and the optional toggle beside the tabs.

While visible, the panel refreshes inventory about every 20 seconds,
checks upstream skills and agents about every ten minutes and checks
GitHub for panel releases hourly. **Update panel** downloads the release
and replaces the installed mod on this computer. The previous files are
backed up in the mod folder. Local edits do not carry over.

---

[Back to the README](../README.md)
