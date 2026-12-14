# Agents and Limits

`agents-limits` lists the agents of every space in the right sidebar: the terminals whose program reports its status to Herdr. It started as Herdr's Agents panel and adds the usage left for Codex and Cursor.

<img src="screenshots/mod-agents-limits.png" alt="Agents panel with three groups: Needs you for a Claude Code agent in trail-map, Done for a Cursor session in elevation-profile, and Working for a Codex agent in Trailhead." width="360">

*Three agents in three states. The agents in the pictures are demo terminals that report status the way agent CLIs do.*

- **By urgency.** Agents are grouped under **Needs you**, **Done**, **Working** and **Idle**, the most urgent first. Done means an agent finished while you weren't looking, and it turns idle once you look.
- **By space.** Open the sort menu at the top and select **By space** to group agents by space.
- **A row.** The program's icon, the space and the agent's task or tab name, the time since its state last changed, and its status: **Needs you**, a dot when done, a spinner while working, a ring when idle.
- **Sub-agents** an agent started with `hc run` sit under it on tree lines, and fold to a count in the color of the most urgent one.
- **Pinned agents** stay in a group of their own at the top. Pins are kept with the terminal, so every Herdr window shows them.
- **Jump.** Click an agent to show its terminal. A sub-agent without a pane opens as a peek over the tab.
- **Close.** Right-click an agent or a group heading to close those agents. Some menu items are in Russian.
- **The rail.** **»** at the top folds the sidebar to a narrow rail and back to its width.

## Usage limits

Hover over a Codex or Cursor entry to see the percentage left and the local reset time for each limit. A weekly limit might read `7d · 89% left · Resets Dec 21, 13:26`. Readings older than five minutes also show when they were last updated.

- **Codex** limits come from the log of the session itself, read every 30 seconds, on macOS or Linux, also for a session on another machine. Sessions that share one Codex app server work too. Sessions of the same account share the latest figures.
- **Cursor** limits come from Cursor's API with the token in the macOS Keychain, every two minutes. Sessions on other machines and sessions started with their own API key or endpoint are skipped.

The lookup runs `limits.py` with `python3`. It also shares the Cursor reading with Agent Usage, including the signed-in member's spending and billing cycle when available.

To install the panel on its own, see [Dependencies and layout placement](../README.md#dependencies-and-layout-placement). Folding reads and resizes the layout node `sidebar`.

## Agent Usage

Click a reading above **Spaces** or press <kbd>Cmd</kbd>+<kbd>Shift</kbd>+<kbd>U</kbd> to open the dashboard. Click **Limits** to fold the sidebar widget. The dashboard has its own **Hide limits** button.

Each quota window has a separate forecast. The dashboard breaks down activity by machine, project and model. For Cursor team accounts, the plan and paid budget can reset on different dates. Paid history appears when the events for the current cycle add up to the reported spend. Matching CLI session metadata assigns charges to projects. Unmatched charges still count toward the account total.

### On a new machine

1. Install Node.js 18+ locally and on connected machines you want to include. Open **Agent Usage → Settings → Collection** to choose agents and devcontainers. **Simple mode** limits the view to local quota checks and forecasts.
2. In **Subscriptions**, use **Show** to choose the visible quotas. The Workbench sidebar initially hides Claude, Copilot and Antigravity. Hiding a quota leaves collection enabled.
3. **Check online** is optional. The [full macOS install](../README.md#set-up-another-mac) enables it for Codex and Cursor, preserving any choice already saved for each provider. Press **R** in the dashboard to refresh. The Agents panel can still supply Cursor readings while its CLI is running.
4. If **Additional sources** lists a second Codex reading, link it to Codex only after confirming both readings use the same account. Links depend on the host and login.

The collector keeps history and caches in `~/.local/state/herdr-usage`. Herdr stores preferences and recent readings in its own profile. The installer includes only the initial preferences in the layout. It leaves account links, usage data and API credentials on the machine.

---

[Back to the README](../README.md)
