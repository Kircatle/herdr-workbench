# Workbench Agent Usage

See which agents need attention and whether each subscription will last until reset. Open the dashboard to explore activity by project, machine and model, including separate Cursor plan and paid budget readings.

![Workbench Agent Usage](preview.png)

## What you see

The **Agent usage** widget above Spaces starts at 62 px and grows to six visible rows before scrolling. Quota rows show a provider icon, a bar with an even-pace marker, a percentage used and a forecast. Green, amber and red show increasing pressure. Old readings fade.

The **GigaCode** row in **Agent usage** shows tokens, sessions, requests and estimated ruble cost when a rate is known. **Settings → Subscriptions → Set up GigaCode** lets you change the seven-day default, edit prices and add models. The dashboard places GigaCode alongside the other agents. Use **‹** and **›** beside the metric to switch between usage totals, cache hits, tool success and latency. The dashboard period and project filters apply to the GigaCode chart, summary and model rows. Hover over the summary for tool statistics and code changes.

Below Spaces, the Agents list shows pinned sessions first. Blocked agents show **Needs you** or an exclamation mark, finished agents a dot, working agents a spinner and idle agents a ring. Some labels are in Russian.

## How it behaves

- Click an agent to focus it. Fold its helpers or click one to peek at its terminal. A blocked helper stays visible. Pin a row on hover or from the menu. Close an idle agent with a pane once its pin and unread mark are clear. Group menus skip pinned and marked agents.
- Right-click a row to focus the agent, rename its pane or copy its terminal address or working directory. In Workbench, right-click the terminal itself for Copy, Paste, Select All, Find and the usual pane controls. Shift+right-click opens this menu when the program handles mouse clicks.
- Click the idle ring or choose **Mark as unread** to show a Done dot. In priority order the unpinned row moves to Done. The mark clears on the next visit from another pane, on new work or when clicked again. A popup leaves it alone.
- Cmd+Option+P visits blocked agents by longest wait, then finished and marked replies by newest first. Cmd+Option+1–9 follows the list order.
- Show local task counts. Expand focused and blocked agents’ lists, fold long plans after eight lines, and show the current step for other working agents. Click the count to change the fold. **Agent tasks** in the sort menu switches task reads and display together.
- Hover over Codex or Cursor for the percentage **left** and the local reset time. Click a quota or press Cmd+Shift+U for the dashboard. Press R to refresh.
- Press **1–4** for 24 hours, 7 days, 30 days or all history. Use **5** for **This week** (starting Monday), **6** for **This month**, **7** for **This quarter** and **8** for **Today**. The calendar periods start at local midnight and include today.
- Click **Agent usage** to fold the widget to 30 px. The dashboard’s **Hide limits** is independent. **Simple mode** shows local limits, forecasts and live GigaCode activity.
- In **Settings → Subscriptions → GigaCode**, toggle **Charts** and **Show in sidebar** independently. To stop reading GigaCode files, switch off **GigaCode** in **Collection**.

## Built from

Copy both folders in `mods/` into the profile’s `mods/`. Merge free shortcuts from `keys.json`, using your layout name for `layout:code-files`, and run `herdr-app check` on both folders. Keep the bundled licenses and notices.

In `sidebar`, put `agent-usage` with `{"role":"side"}` in the `usage-side` block. Open it with `mod.open` for the 1,280 px dashboard. Use `role: "settings"` for preferences and `role: "limits"` for the compact dialog. Put `agents-limits` in `agents`. Use `agents()`, `terminals()`, `setAgentOrder`, `pane.focus`, `agent.focus` and `terminal.peek`. Use Herdr’s program icons and `workspace-chrome` spinner.

Store unread marks per address in `agents.unread`. Handle `agents-limits.toggle` and `agents-limits.next-attention` through `nextCommand()`. Show pins immediately while writing `herdr.pinned` with `hc label` and restore the core’s value on failure.

Set `"terminal_menu": "agents-limits"` on a personal layout to enable the terminal menu. Use `target.terminal` for `terminal.select_all` and check that the clicked terminal has focus before calling `terminal.copy`, `terminal.paste` or `terminal.search`.

## Watch out

- Keep core statuses and notifications unchanged. Wait for ten seconds of readable machine layout before dropping a missing agent’s mark. A close action ends the terminal.
- While visible and expanded, poll local tasks with `sh` every four seconds. Match Claude Code and GigaCode by their PID records. On macOS and Linux, `task_sources.py` uses Python 3 and `lsof` or `/proc` to identify the open Codex rollout and Cursor CLI conversation. Replay Cursor's incremental updates by task ID. Accept `powertools.tasks` from the [optional Codex and OMP helpers](../../docs/agents.md#agent-tasks). Skip remote and ambiguous sessions. Stop all task reads when `powertools.features.agent_tasks` is false.
- The dashboard runs Node.js 18+ through `exec` on local and connected machines. It reads selected CLI session files and databases, Cursor metadata and, when enabled, Docker devcontainers. It caches history under `~/.local/state/herdr-usage` and copies the remote collector to `~/.cache/herdr-agent-usage`.
- On macOS, the local dashboard and sidebar can also find Node through the nvm default, a managed `/Applications/Node.js/ARM/<version>/bin/node` installation, `/opt/homebrew/bin` or `/usr/local/bin`. Connected machines still need `node` on PATH.
- Agent Usage watches the local GigaCode directory and reads `~/.gigacode/usage_record.jsonl` and chat telemetry. While Herdr is active it groups changes for three seconds, then runs a local Node.js collector that skips unchanged chats. It never launches GigaCode or queries its service. See [GigaCode activity and estimates](../../docs/agents.md#gigacode-activity-and-estimates) for caching, price assumptions and directory overrides.
- Leave dashboard network checks opt-in. Independently, `agents-limits` runs Python 3 to read Codex logs every 30 seconds and, for eligible local Cursor sessions, uses macOS Keychain to query Cursor’s API every two minutes.
- Keep separate reset dates for plan and budget. Show paid history only if the cycle’s events reconcile with the reported spend. Leave unmatched charges at account level.

## Done when

Grouping preserves keyboard navigation order, folding preserves quota readings, and the latest readings survive a restart. A missing quota shows an empty state while agent navigation still works.
