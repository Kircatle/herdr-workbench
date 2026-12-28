# Skillshare for Herdr

See which tools need a sync, inspect a skill before installing it and review changes in your skills repository. The panel follows the current space’s machine and the focused folder.

![Skillshare for Herdr](preview.png)

## What you see

The Skillshare icon on the left toggles its panel. A 400 px panel opens between the active tab and sidebar, resizable from 380 to 720 px. The 44 px header shows the Skillshare mark, location, version and close button. **Overview**, **Library** and **Machines** share the panel above a status line and repository footer.

Use Herdr’s type and theme. Green dots mark synced items, accent dots mark available updates and hollow dots mark missing or disabled items. A spinning ring shows ongoing work.

## How it behaves

- Click the toggle to show or hide the panel. In a Skillshare project, switch between **All**, **Project** and **Global**. Choose **Library** to filter by name or source, open an item to preview it or press **+** to install from a repository.
- An audit dialog shows the selected agent’s status as text. **Send** submits the displayed message to a working, done or idle agent. It is disabled for a blocked or ended agent. Esc cancels.
- **Sync** applies pending changes to configured tools. Use the repository footer to review files before **Commit and push** or **Sync both ways**. **Machines** shows CLI versions, pending changes and warnings.

## Built from

Copy `mods/skillshare`, including icons and license, to the profile’s `mods/` and run `herdr-app check` on that folder. Put the default role inside the `skillshare-panel` column. Workbench draws `skillshare-toggle` with `code-tabs` and `{"rail":"skillshare"}` in the left icon bar. For a standalone install, use `skillshare` with `{"role":"toggle"}` in a 118 px block beside the tabs. Keep that column outside the Files stack. The button calls `layout.toggle` and the close button calls `layout.hide`.

Use `spaces()`, `focused()` and `machines()` to route shell jobs through `exec`. Open dialogs with `openOverlay`, read the current agent from `agents()` and submit confirmed audits with `hc send`. Use program marks from `knownAgents()` and the bundled SVGs.

## Watch out

Configure the Skillshare CLI on each host. The panel reads and can modify the library, tool targets and source repository. It runs `sh`, Skillshare, Git and curl. While visible, it polls every 20 seconds, checks upstream resources about every ten minutes and checks GitHub for panel releases hourly. Updating the panel replaces installed mod files. Ordinary sync leaves Git publishing to a separate action.

## Done when

Switching spaces refreshes the project and host. Toggling Files leaves Skillshare open. A library preview shows the selected source, and the footer shows pending changes without publishing them.
