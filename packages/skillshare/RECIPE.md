# Skillshare for Herdr

Browse project and global skills beside your editor. See which tools need a sync, audit new skills and review changes in your source repository before publishing them.

![Skillshare Overview beside a rendered README, with two changes to sync and an available update](preview.png)

## What you see

The Skillshare icon on the left toggles a panel between the active tab and the right sidebar. It starts open at 400 px and resizes from 380 to 720 px. The 44 px header shows the Skillshare mark, location, CLI version and close button. **Overview**, **Library** and **Machines** share the panel above a status line and a 40 px repository footer.

Use Herdr’s type and theme. Green dots mark synced items, accent dots mark available updates and hollow dots mark missing or disabled items. A spinning ring shows ongoing work.

## How it behaves

- Follow the active space’s machine and the focused terminal’s folder. In a Skillshare project, switch between **All**, **Project** and **Global**. For a remote project running on **This computer**, manage the local library.
- **Overview** shows pending changes by tool. **Sync** applies them to the configured tools without committing or pushing to Git.
- **Library** filters skills, agents, MCP servers, plugins, hooks and extras by name or source. Open an item to preview it and inspect its targets. Click **+** to choose a repository, destination and skills. Audit the selection before installing. Confirm before replacing an existing skill.
- An agent audit dialog shows the recipient, status and message. **Send** submits the displayed message to a working, done or idle agent. It is disabled for a blocked or ended agent. Esc cancels.
- Click the repository footer to see changed paths and commits ahead or behind. **Commit and push** publishes local changes. **Sync both ways** commits, pulls and merges, pushes and syncs the tools. If a conflict needs a decision, applying the choices continues the push.
- **Machines** shows CLI versions, pending changes and warnings. Offer updates for the CLI on that machine separately from **Update panel** in the header.

## Built from

Copy [`mods/skillshare`](mods/skillshare), including the icons and [MIT license](mods/skillshare/LICENSE.txt), to the profile’s `mods/` and run `herdr-app check` on that folder. The package includes the [upstream panel](https://github.com/runkids/skillshare/tree/41be242745a2a1005016de427991a5e517f3ea0d/herdr/skillshare-mod) version 0.38.6.

Put the default role in the `skillshare-panel` column outside the Files stack. Workbench draws `skillshare-toggle` with `code-tabs` and `{"rail":"skillshare"}` in the left icon bar. For a standalone install, use `skillshare` with `{"role":"toggle"}` in a 118 px block beside the tabs. The button calls `layout.toggle` and the close button calls `layout.hide`.

Use `spaces()`, `focused()` and `machines()` to route shell jobs through `exec`. Open dialogs with `openOverlay`, read the current agent from `agents()` and submit confirmed audits with `hc send`. Use program marks from `knownAgents()` and the bundled SVGs.

## Watch out

- [Configure the Skillshare CLI](../../docs/skillshare.md) on each host. The panel runs `sh`, Skillshare, Git and curl. While visible, it polls every 20 seconds, checks upstream resources about every ten minutes and checks GitHub for panel releases hourly. The Machines tab checks known machines every minute while open.
- Installing a skill can replace local edits. Keep credentials out of repository URLs. Herdr saves up to six recent sources. Sending an audit can share findings with the agent’s provider.
- Sync can update hook files, MCP settings and plugins. The repository footer reports on the global source and its dialog shows up to 40 changed paths. Check the full diff before publishing.
- Updating the panel replaces installed mod files on this computer and backs up the previous versions. Local changes do not carry over.

## Done when

Switching spaces refreshes the project and host. Toggling Files leaves Skillshare open. A library preview shows the selected source and targets. After syncing a test library, verify the tools are up to date and any uncommitted edits still appear in the footer.
