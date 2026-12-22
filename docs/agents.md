# Agents and Limits

`agents-limits` lists the agents of every space in the right sidebar: the terminals whose program reports its status to Herdr. It started as Herdr's Agents panel and adds the usage left for Codex and Cursor.

<img src="screenshots/mod-agents-limits.png" alt="Trailhead agents with one waiting, one marked unread and one working through a three-step checklist." width="390">

*Three agents in three states. The agents in the pictures are demo terminals that report status the way agent CLIs do.*

- **By urgency.** Agents are grouped under **Needs you**, **Done**, **Working** and **Idle**, the most urgent first. Done means an agent finished while you weren't looking, and it turns idle once you look.
- **By space.** Open the sort menu at the top and select **By space** to group agents by space.
- **A row.** The program's icon, the space and the agent's task or tab name, the time since its state last changed, and its status: **Needs you**, a dot when done, a spinner while working, a ring when idle.
- **Sub-agents** an agent started with `hc run` sit under it. Click the parent’s icon or chevron to fold them. A blocked helper opens the list automatically.
- **Pinned agents** stay in a group of their own at the top. Pin from the row menu or on hover. Herdr saves the pin on the terminal with `hc label` so other clients see it too. If saving fails, the row moves back.
- **Jump.** Click an agent to show its terminal. A sub-agent without a pane opens as a peek over the tab.
- **Right-click an agent** to focus it, rename its pane, copy its terminal address or copy its working directory when available.
- **Right-click inside a terminal** to copy selected text, paste, select all, search or manage that pane. If the program takes right-clicks, use **Shift+right-click** to open the menu and choose **Use Herdr Right-Click Menu** to switch back.
- **Copy in Codex** also works on text selected inside the conversation or prompt. The menu keeps Copy available because only Codex knows whether it has a selection. Hold **Shift** while dragging to select with Herdr instead.
- **Close.** An idle agent with a pane, no pin and no unread mark has a close button on hover and a **Close** menu item. Closing ends its terminal. The group menus still support closing Idle, Working or a space’s agents in bulk. They skip pinned and manually marked agents. Check the count before clicking.
- **The rail.** **»** at the top folds the sidebar to a narrow rail and back to its width.

## Return to an answer

Click the hollow ring on an idle row or choose **Mark as unread** from its right-click menu. The filled dot moves the row into **Done** in priority order. Pins and space groups stay in place. Use the dot or **Mark as read** to undo it. A mark on the focused agent stays until you leave for another pane and return. Opening a menu leaves it intact. New activity clears it. The [Spaces sidebar](spaces.md) also reflects unread answers on space badges and folded folders. Herdr keeps the original terminal status and notifications.

In Workbench, **Cmd+Option+P** visits the agents waiting longest first, including helpers, then finished and marked replies from newest to oldest. **Cmd+Option+1–9** selects by list position. In the command palette, use **Go to Next Agent Needing Attention** or **Mark Agent Unread / Read** for the focused agent. The latter command is `agents-limits.toggle` if you want to bind it to a key.

## Agent tasks

Click a count such as **1/3** to expand or fold the checklist. Focused and blocked agents expand automatically. Other working agents show their current step. For long plans click the earlier or remaining count to reveal all steps.

The checklist appears when an agent saves structured tasks. Plain text plans in chat don't count. Turn off **Agent tasks** in the sort menu to clear the lists and stop reading them. While visible and expanded, the sidebar polls every four seconds. It skips remote agents and sessions it cannot match to a single foreground process. Pins, marks and navigation still work for those agents.

The reader runs a local shell and Python 3. On macOS it uses `lsof` and on Linux it uses `/proc` to identify files open in Codex and Cursor CLI. Task discovery and display make no network requests. The reader keeps task text in memory.

- **Claude Code** uses the session record at `~/.claude/sessions/<pid>.json`, task files and transcript. Set `CLAUDE_CONFIG_DIR` for both apps if you use a custom directory.
- **Codex** reads `update_plan` from the foreground CLI’s open session log, including standalone literal calls to `tools.update_plan`. The Workbench installer’s `--codex-tasks` option sets the standard Codex launch command in Herdr’s `programs.json` to `codex --no-daemon -c tools.update_plan.enabled=true`. It preserves custom commands. You can also run that command in a new terminal. Shared daemon sessions without a unique log are skipped.
- **GigaCode** matches `sessions/<pid>.json` to `todos/<sessionId>.json`. A pending task stays blocked while a dependency is unfinished. The default directory is `~/.gigacode`. If customized, pass the same `GIGACODE_RUNTIME_DIR`, `QWEN_RUNTIME_DIR`, `GIGACODE_HOME` or `QWEN_HOME` to Herdr and the CLI.
- **Cursor CLI** uses the conversation ID in the path of its open `store.db` to find the matching `agent-transcripts` file under `~/.cursor/projects`. It reads only the transcript for task updates and merges partial `TodoWrite` calls by ID. A conversation without a matching transcript has no checklist.
- **OMP** can run with `omp --extension "/absolute/path/to/herdr-workbench/integrations/agent-tasks/omp-tasks.ts"`.

### Optional task helpers

For Codex installations where file discovery is unavailable, the **SessionStart** hook can identify the session. The **PostToolUse** hook for `^update_plan$` also captures plans built from variables. For both hooks use `node "/absolute/path/to/herdr-workbench/integrations/agent-tasks/codex-tasks.mjs"` with `codex --no-daemon`. Follow the [Power Tools hook setup](https://github.com/stefanoginella/herdr-powertools/blob/1453adf04e4aeb2508a10035209891725ee2da5e/docs/unread-agents.md#set-up-task-lists) with this checkout’s script path. Keep existing hooks. Node and `hc` must be on PATH. Set `CODEX_HOME` consistently for both apps if customized.

The [optional helpers](../integrations/agent-tasks) run from this checkout. Installation leaves CLI configuration unchanged. The helpers use `hc get` and `hc label` to link a terminal to its own process and transcript. The label contains session metadata. The Codex post-tool hook saves plan steps locally under `~/.cache/herdr-powertools/codex-plans/` and removes entries older than seven days on updates. Switching off the sidebar reader leaves separately configured CLI hooks in place.

## Usage limits

Hover over a Codex or Cursor entry to see the percentage left and the local reset time for each limit. A weekly limit might read `7d · 89% left · Resets Dec 21, 13:26`. Readings older than five minutes also show when they were last updated.

- **Codex** limits come from the log of the session itself, read every 30 seconds, on macOS or Linux, also for a session on another machine. Sessions that share one Codex app server work too. Sessions of the same account share the latest figures.
- **Cursor** limits come from Cursor's API with the token in the macOS Keychain, every two minutes. Sessions on other machines and sessions started with their own API key or endpoint are skipped.

The lookup runs `limits.py` with `python3`. It also shares the Cursor reading with Agent Usage, including the signed-in member's spending and billing cycle when available.

To install the panel on its own, see [Dependencies and layout placement](../README.md#dependencies-and-layout-placement). Folding reads and resizes the layout node `sidebar`.

## Agent Usage

Click a reading above **Spaces** or press <kbd>Cmd</kbd>+<kbd>Shift</kbd>+<kbd>U</kbd> to open the dashboard. Click **Agent usage** to fold the sidebar widget. The dashboard has its own **Hide limits** button.

Press **1–4** for the last 24 hours, 7 days, 30 days or all history. **Today** (**8**) shows usage since local midnight by hour and compares completed hours with the same hours yesterday. If any selected records lack timestamps, Today shows one daily total.

**This week** (**5**) starts on Monday, **This month** (**6**) on the first and **This quarter** (**7**) on 1 January, April, July or October. Calendar periods run from local midnight through the current reading. The change indicator compares the same number of complete days from the start of the preceding period when enough history is available. Changing the period keeps the selected project. Provider quota windows and the GigaCode sidebar summary keep their own dates.

Each quota window has a separate forecast. The dashboard breaks down activity by machine, project and model. For Cursor team accounts, the plan and paid budget can reset on different dates. Paid history appears when the events for the current cycle add up to the reported spend. Matching CLI session metadata assigns charges to projects. Unmatched charges still count toward the account total.

### On a new machine

1. Install Node.js 18+ locally and on connected machines you want to include. Open **Agent Usage → Settings → Collection** to choose agents and devcontainers. **Simple mode** shows local quota checks, forecasts and live GigaCode activity.
2. In **Subscriptions**, use **Show** to choose the visible quotas. The Workbench sidebar initially hides Claude, Copilot and Antigravity. Hiding a quota leaves collection enabled.
3. **Check online** is optional. The [full macOS install](../README.md#set-up-another-mac) enables it for Codex and Cursor, preserving any choice already saved for each provider. Press **R** in the dashboard to refresh. The Agents panel can still supply Cursor readings while its CLI is running.
4. If **Additional sources** lists a second Codex reading, link it to Codex only after confirming both readings use the same account. Links depend on the host and login.

The collector keeps history and caches in `~/.local/state/herdr-usage`. Herdr stores preferences and recent readings in its own profile. The installer includes only the initial preferences in the layout. It leaves account links, usage data and API credentials on the machine.

### GigaCode activity and estimates

**Agent usage** shows GigaCode tokens, sessions, API requests and an estimated ruble amount when available. In **Settings → Subscriptions → Set up GigaCode**, choose **24 hours**, **7 days** (default), **30 days**, **All**, **Today**, **This week**, **This month** or **This quarter**. This choice applies to the sidebar and Simple mode. The dashboard has its own period. GigaCode has no quota forecast. Turn collection on or off in **Settings → Collection → GigaCode**. The launcher and hooks are optional.

The GigaCode row at the top of the dashboard breaks tokens down into uncached input, cached input and output. Its chart sits alongside the other agents. Choose a period or click a project to filter both. Hover over the row for duration, cache hits, tool calls and success rates, average API latency and lines changed. Hover over a model for its input, output and reasoning counts. Requests with zero tokens still contribute to average latency.

Use **‹** and **›** beside the metric name to switch charts. Tokens, API requests, tool calls and estimated ruble cost show running totals. With collection and charts enabled, periods and projects without GigaCode activity show a flat line at zero. Cost appears when a rate is known. Cache hit rate, tool success rate and average API latency show individual intervals. Hover over the chart for the selected hour, day or week. A dash means the metric is unavailable.

In narrow windows, select GigaCode from the shared chart switcher or click its row. Click the row while the chart is visible to collapse it. **Settings → Subscriptions → GigaCode → Charts** controls the same saved preference. **Show in sidebar** independently controls the sidebar row and Simple mode. Both switches leave collection and the dashboard totals in place.

While Herdr is active, the sidebar and dashboard update about three seconds after GigaCode writes usage for a response. The watcher groups nearby writes into one local read. It starts no background Node process between changes. The sidebar also checks once a minute for missed changes. Connected machines update on a full dashboard refresh. The chart intervals stay the same.

The collector uses `GIGACODE_HOME`, then `QWEN_HOME`, then `~/.gigacode`. Like `/stats`, it keeps the last record per session in `usage_record.jsonl` and assigns the session to its latest timestamp. It also reads system telemetry from `projects/*/chats/*.jsonl` for new sessions and for events after the last saved record. With saved history, it checks chats modified in the last 35 days. It caches counters and file positions under `~/.local/state/herdr-usage` so it can skip unchanged chats and read appended lines. Prompts, replies and tool arguments stay out of the report and cache.

Under **Set up GigaCode → Model prices**, use **Edit** to change a rate or **Reset** to restore its default. **Set price** assigns a rate to an unpriced model seen in the last dashboard scan. **Add model** accepts a model ID and a price in rubles per million tokens. Names match regardless of case or the picker’s `-262k` suffix. **Remove** clears a custom rate.

The **≈₽** figure applies current rates to the entire selected history, including connected machines. It counts uncached input plus output once. Reasoning is already included in the total. Models without a price contribute tokens and requests only. Rubles stay separate from dollar estimates and Cursor charges.

| Model ID | Default ₽ per million tokens |
| --- | ---: |
| `Qwen4-35B`, `qwen4-35b-a3b-fp8` | 34.00 |
| `Qwen3.8-Flash-Next`, `qwen3.8-flash-next-fp8` | 34.60 |
| `GLM-5.3-Flash` | 34.60 |
| `GigaChat-4` | 50.80 |
| `DeepSeek-V4.1-Flash-1214` | 60.90 |

---

[Back to the README](../README.md)
