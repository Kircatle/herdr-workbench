# Workbench Agent Usage

Jump to agents waiting for you, follow their checklists and mark replies to revisit. See how much of each quota you’ve used and whether it will last until reset. Open the dashboard to compare projects, machines, models and sessions.

![Agent Usage dashboard with subscription readings and activity totals](preview.png)

## What you see

The **Agent usage** widget above Spaces starts at 62 px and grows to six visible rows before scrolling. Each quota window has a provider icon, a bar with an even-pace marker, a percentage **used** and a forecast. Green, amber and red show increasing pressure. Old readings fade.

Below Spaces, the Agents list shows pinned sessions first. In **Priority** order, blocked agents show **Needs you** or an exclamation mark, finished agents a dot, working agents a spinner and idle agents a ring. The heading reads **Агенты**. The sort menu also offers **By space**. Below 160 px wide, show row numbers and status marks.

The dashboard shows quota windows and charts above a breakdown by project, machine, model and session. Keep Cursor plan usage separate from the paid budget and its reset. **GigaCode** shows tokens, sessions, requests and estimated ruble cost when a rate is known.

## How it behaves

### Agents and replies

- Click an agent to focus it. Fold its helpers or click one to peek at its terminal. A blocked helper stays visible. Pin a row on hover or from the menu. Close an idle agent with a pane once its pin and unread mark are clear. Group menus skip pinned and marked agents.
- Right-click a row to focus the agent, rename its pane or copy its terminal address or working directory. In Workbench, right-click the terminal itself for Copy, Paste, Select All, Find and the usual pane controls. Shift+right-click opens this menu when the program handles mouse clicks.
- Click the idle ring or choose **Mark as unread** to show a Done dot. In priority order the unpinned row moves to Done. The mark clears on the next visit from another pane, on new work or when clicked again. A popup leaves it alone.
- Cmd+Option+P visits blocked agents by longest wait, then finished and marked replies by newest first. Cmd+Option+1–9 follows the list order.
- Show local task counts. Expand focused and blocked agents’ lists, fold long plans after eight lines, and show the current step for other working agents. Click the count to change the fold. **Agent tasks** in the sort menu switches task reads and display together.

### Usage and forecasts

- Hover over Codex or Cursor in Agents for the percentage **left** and the local reset time. Click a reading above Spaces or press Cmd+Shift+U for the dashboard. Press R to refresh or H to hide and show names. Click a project to filter the report. Esc clears the filter first, then closes the dialog.
- Press **1–4** for 24 hours, 7 days, 30 days or all history. Use **5** for **This week** (starting Monday), **6** for **This month**, **7** for **This quarter** and **8** for **Today**. The calendar periods start at local midnight and include today.
- Click **Agent usage** to fold the widget to 30 px. The dashboard’s **Hide limits** is independent. Both choices persist. In **Settings → Collection**, **Simple mode** pauses full scans here and on connected machines while showing local limits, forecasts and GigaCode activity.
- In **Collection**, choose [which agents to include](../../docs/agents.md#what-each-provider-reports). Claude Code, Codex, Copilot CLI, Antigravity CLI and Cursor CLI support quota readings. OpenCode and GigaCode report activity without quotas.
- In **Subscriptions**, **Show** controls visibility while **Check online** controls provider requests. Link additional sources only after verifying they belong to the same account.
- **Settings → Subscriptions → Set up GigaCode** changes the seven-day sidebar period and model prices. Use **‹** and **›** beside the chart metric to switch between usage totals, cache hits, tool success and latency. The dashboard period and project filters apply to the chart, summary and model rows. Hover over the summary for tool statistics and code changes.
- In **Settings → Subscriptions → GigaCode**, toggle **Charts** and **Show in sidebar** independently. To stop reading GigaCode files, switch off **GigaCode** in **Collection**.

## Built from

Copy [`agent-usage`](mods/agent-usage) and [`agents-limits`](mods/agents-limits) into the profile’s `mods/`. Keep both folders for Cursor support. Merge free shortcuts from [keys.json](keys.json), using your layout name for `layout:code-files`, and run `herdr-app check` on both folders. Keep the bundled licenses and notices for [Agent Usage](mods/agent-usage/NOTICE.txt) and the [Agents list](mods/agents-limits/NOTICE.txt).

- In `sidebar`, put `agent-usage` in the `usage-side` block. Workbench passes `{"role":"side","hiddenQuotas":{"copilot":true,"claude":true,"agy":true}}`. Apply these initial choices only if the profile has no saved visibility setting. Open the mod with `mod.open` for the 1,280 px dashboard. Use `role: "settings"` for preferences and `role: "limits"` for the compact dialog in Simple mode.
- Put `agents-limits` in `agents`. Use `agents()`, `terminals()`, `setAgentOrder`, `pane.focus`, `agent.focus` and `terminal.peek`. Use Herdr’s program icons and `workspace-chrome` spinner.

Store unread marks per address in `agents.unread`. Handle `agents-limits.toggle` and `agents-limits.next-attention` through `nextCommand()`. Show pins immediately while writing `herdr.pinned` with `hc label` and restore the core’s value on failure.

Set `"terminal_menu": "agents-limits"` on a personal layout to enable the terminal menu. Use `target.terminal` for `terminal.select_all` and check that the clicked terminal has focus before calling `terminal.copy`, `terminal.paste` or `terminal.search`.

## Watch out

- Keep core statuses and notifications unchanged. Wait for ten seconds of readable machine layout before dropping a missing agent’s mark. A close action ends the terminal.
- While visible and expanded, poll local tasks with `sh` every four seconds. Match Claude Code and GigaCode by their PID records. On macOS and Linux, `task_sources.py` uses Python 3 and `lsof` or `/proc` to identify the open Codex rollout and Cursor CLI conversation. Replay Cursor's incremental updates by task ID. Accept `powertools.tasks` from the [optional Codex and OMP helpers](../../docs/agents.md#agent-tasks). Skip remote and ambiguous sessions. Stop all task reads when `powertools.features.agent_tasks` is false.
- The dashboard runs Node.js 18+ through `exec` on local and connected machines. It reads selected CLI session files and databases, Cursor metadata and, by default, Claude Code and Codex sessions in Docker devcontainers. For SQLite data, use `node:sqlite` or `sqlite3` on PATH. It caches history under `~/.local/state/herdr-usage` and copies the remote collector to `~/.cache/herdr-agent-usage`.
- On macOS, the local dashboard and sidebar can also find Node through the nvm default, a managed `/Applications/Node.js/ARM/<version>/bin/node` installation, `/opt/homebrew/bin` or `/usr/local/bin`. Connected machines still need `node` on PATH.
- Agent Usage watches the local GigaCode directory and reads `~/.gigacode/usage_record.jsonl` and chat telemetry. While Herdr is active it groups changes for three seconds, then runs a local Node.js collector that skips unchanged chats. It never launches GigaCode or queries its service. See [GigaCode activity and estimates](../../docs/agents.md#gigacode-activity-and-estimates) for caching, price assumptions and directory overrides.
- Dashboard network checks are opt-in. Hiding a quota does not stop collection or online checks. Independently, `agents-limits` runs Python 3 to read Codex logs on the session’s machine every 30 seconds and, for eligible local Cursor sessions, uses macOS Keychain to query Cursor’s API every two minutes.
- Keep separate reset dates for plan and budget. Show paid history only if the cycle’s events reconcile with the reported spend. Leave unmatched charges at account level.

## Done when

- Switching between **Priority** and **By space** keeps the number keys in list order. A marked reply appears in **Done** in priority order and clears when revisited.
- Folding the widget leaves dashboard limits visible. The latest readings survive a restart. With no readings, agent navigation still works.
- Changing the dashboard period keeps the project filter and leaves provider reset dates unchanged. Esc clears the project filter before closing the dialog.
