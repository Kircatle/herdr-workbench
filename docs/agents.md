# Agents and Limits

`agents-limits` lists the agents of every space in the right sidebar: the terminals whose program reports its status to Herdr. It started as Herdr's Agents panel and adds the usage left for Codex and Cursor.

<img src="screenshots/mod-agents-limits.png" alt="Agents panel with three groups: Needs you for a Claude Code agent in trail-map, Done for a Cursor session in elevation-profile, and Working for a Codex agent in Trailhead." width="360">

*Three agents in three states. The agents in the pictures are demo terminals that report status the way agent CLIs do.*

- **By urgency.** Agents are grouped under **Needs you**, **Done**, **Working** and **Idle**, the most urgent first. Done means an agent finished while you weren't looking, and it turns idle once you look.
- **By space.** The sort button at the top, a clock while grouped by urgency, offers grouping by space instead (По пространствам).
- **A row.** The program's icon, the space and the agent's task or tab name, the time since its state last changed, and its status: **Needs you**, a dot when done, a spinner while working, a ring when idle.
- **Sub-agents** an agent started with `hc run` sit under it on tree lines, and fold to a count in the color of the most urgent one.
- **Pinned agents** stay in a group of their own at the top. Pins are kept with the terminal, so every Herdr window shows them.
- **Jump.** Click an agent to show its terminal. A sub-agent without a pane opens as a peek over the tab.
- **Close.** Right-click an agent or a group heading to close those agents. The menu's items are in Russian.
- **The rail.** **»** at the top folds the sidebar to a narrow rail and back to its width.

## Usage limits

Hover over a Codex or Cursor entry to see each limit window: how much is left, as a percentage, and when it resets. Old figures say when they were read. The details are in Russian, for example `осталось 42%` (42% left) and `сброс` (reset).

- **Codex** limits come from the log of the session itself, read every 30 seconds, on macOS or Linux, also for a session on another machine. Sessions that share one Codex app server work too. Sessions of the same account share the latest figures.
- **Cursor** limits come from Cursor's API with the token in the macOS Keychain, every two minutes. Sessions on other machines and sessions started with their own API key or endpoint are skipped.

The lookup runs `limits.py` with `python3`. It prints only what the tooltip shows.

To install the panel on its own, see [Dependencies and layout placement](../README.md#dependencies-and-layout-placement). Folding reads and resizes the layout node `sidebar`.

---

[Back to the README](../README.md)
