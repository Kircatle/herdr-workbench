# Workbench Agent Usage

See which agents need attention and whether each subscription will last until reset. Open the dashboard to explore activity by project, machine and model, including separate Cursor plan and paid budget readings.

![Workbench Agent Usage](preview.png)

## What you see

The **Limits** widget above Spaces starts at 62 px and grows to six visible rows before scrolling. Each row shows a provider icon, a bar with an even-pace marker, a percentage used and a forecast. Green, amber and red show increasing pressure. Old readings fade.

Below Spaces, the Agents list shows pinned sessions first. Blocked agents show **Needs you** or an exclamation mark, finished agents a dot, working agents a spinner and idle agents a ring. Some labels are in Russian.

## How it behaves

- Click an agent to focus it. Fold its helpers or click one to peek at its terminal. Pin a row on hover, sort by urgency or space, and right-click to close agents. Viewing a finished agent returns it to idle.
- Hover over Codex or Cursor for the percentage **left** and the local reset time. Click a quota or press Cmd+Shift+U for the dashboard. Press R to refresh.
- Click **Limits** to fold the widget to 30 px. The dashboard’s **Hide limits** is independent. **Simple mode** shows local limits and forecasts.

## Built from

Copy both folders in `mods/` into the profile’s `mods/`. Merge the unused shortcut from `keys.json` and run `herdr-app check` on both folders. Keep the bundled licenses and notices.

In `sidebar`, put `agent-usage` with `{"role":"side"}` in the `usage-side` block. Open it with `mod.open` for the 1,280 px dashboard. Use `role: "settings"` for preferences and `role: "limits"` for the compact dialog. Put `agents-limits` in `agents`. Use `agents()`, `terminals()`, `setAgentOrder`, `terminal.pin`, `pane.focus` and `terminal.peek`. Use Herdr’s program icons and `workspace-chrome` spinner.

## Watch out

- The dashboard runs Node.js 18+ through `exec` on local and connected machines. It reads selected CLI session files and databases, Cursor metadata and, when enabled, Docker devcontainers. It caches history under `~/.local/state/herdr-usage` and copies the remote collector to `~/.cache/herdr-agent-usage`.
- Leave dashboard network checks opt-in. Independently, `agents-limits` runs Python 3 to read Codex logs every 30 seconds and, for eligible local Cursor sessions, uses macOS Keychain to query Cursor’s API every two minutes.
- Keep separate reset dates for plan and budget. Show paid history only if the cycle’s events reconcile with the reported spend. Leave unmatched charges at account level.

## Done when

Grouping preserves keyboard navigation order, folding preserves quota readings, and the latest readings survive a restart. A missing quota shows an empty state while agent navigation still works.
