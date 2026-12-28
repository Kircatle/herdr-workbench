# Local setup notes

## Terminal tabs in the code-files layout

Cmd-T, the Terminal item in the + menu and New tab in a tab's context menu
use `code-tabs.new_terminal`. From an editor, the new shell inherits the last
terminal directory in that space. A space without a remembered directory
uses the editor's project folder when it belongs to the same machine.

## OpenSpec Reader

In `code-files`, keep `main` and `openspec-reader` (center true) in the
`work-center` stack. The OpenSpec button and Cmd-Option-O use `code-tabs`
to switch between the reader and the active tab. Keep Files independent.
Open file uses the Search editor bridge. The reader follows editor tabs via
`files-code.documents` and remote projects via `remote.folders`.
Keep the agent launcher in the center. Start agent uses `knownAgents()`
and `tab.new` with `task`. In mapped SSH spaces, start locally and direct
the agent to use `hc`. Link agent stores a pane ID without sending text.
The upstream revision and local changes are in `mods/openspec-reader/NOTICE.txt`.

## Project Search

The magnifier in Files opens Search for the project on the tree’s machine.
Esc in Search or the header’s × clears the query and returns to Files. Cmd-Shift-F
toggles the panels without clearing. F4 and Shift-F4 select matches in
`files-code`. Install ripgrep (`rg`) on the machine with the project.

When updating, keep the `search` child of `panel-body` and the zero-height
`search-commands` row with `search-keys` and `search-editor`. Keep the
`searchBridge` and `search-focus` handlers in `files-code/main.js` and both
`> Input` sections in `keys.json`. Keep `project-icons.js` in sync across
`project-search`, `files-code` and `code-tabs`. All three read file icons
from `mods/files-code/assets/vscode-icons/`.

## Agents on this Mac working on another machine (`mods/remote`)

- "Work on a machine…" (`mod.open remote`, cmd-shift-n; props `{ machine, there }`):
  pick an `hc machine`, a folder there (Home, Open folder… or New folder…, with
  an inline remote folder browser), where terminals run (This computer by
  default, or the machine itself), then Terminal or an agent. Every start makes
  a new space, like local New space.
- This computer: writes a stand-in `~/.herdr/remote/<machine>` (home) or
  `~/.herdr/remote/<machine>@<folder-slug>` with `AGENTS.md` (`CLAUDE.md` and
  `GEMINI.md` import it) telling agents to act on the machine through
  `hc exec|run|file --on <machine>` in that folder, records
  `shared("remote.folders")[standIn] = { machine, root }` and opens a local space
  there. The machine itself: `space.new { machine, folder }`.
- In an SSH space, Files starts on the remote machine. “This computer” shows
  the local stand-in containing `AGENTS.md`. A space running on the machine
  itself uses the matching stand-in if available, otherwise the local home.
  The folder button picks another local directory and the home button returns
  to the starting folder. Files remembers the host and directory per space.
  Tree drags from the remote side of a stand-in use `on: null` so local agents
  receive the remote path as text.
- New space on this computer asks where (`mods/space-new`): Home (Enter),
  Open folder…, New folder…, Folder for a remote machine… (opens `remote`).
  Wired from `cmd-n` (keys.json), `spaces-sidebar` (used by the
  code-files layout: the Spaces header + and This computer's + open space-new;
  another machine's + and New space there open `remote` for that machine with
  `there: true`) and `new-menu-code` (clone of `new-menu`, opened by code-tabs' +).
- Codex's sandbox blocks `hc` (it talks to the local herdr-core): approve it when
  Codex asks, or run that Codex without the sandbox.

## Spaces Sidebar

The `spaces` block uses `spaces-sidebar` from Herdr Power Tools. Keep
`newSpace(machine)` in `menu.js` and its calls in the menu and `main.js`
when updating. A folder’s + and **New space here** use `newSpaceIn` to
file the returned space ID. Keep `agents-limits` as the separate Agents
list so it handles task discovery and publishes the agent order.

## Agent Usage

The `code-files` layout shows `usage-side` above Spaces. Cmd-Shift-U opens
the dashboard. Installed from `stefanoginella/herdr-powertools` at
`fa24e0063a10eaad9db0af7bad263479c0edd4d4`, package `packages/agent-usage`.
The macOS app may start without Node on its PATH. On updates, keep the local
`mods/agent-usage/exec.js` fallback and its imports in `main.js` and
`glance.js`. When Node is missing from PATH, local collection tries the nvm
default, managed packages under `/Applications/Node.js/ARM`, then
`/opt/homebrew/bin` and `/usr/local/bin`.

Cursor is a local addition to Agent Usage. `mods/agents-limits/limits.js`
shares the CLI's remaining percentage and reset time in `agents-limits.cursor`.
`mods/agent-usage/cursor.js` converts it to percentage used. The optional
Cursor switch under Settings → Subscriptions uses the same `limits.py`
helper on this Mac every five minutes while Herdr is active. If the report
omits the start of the period, the forecast uses the previous monthly billing
date. Cursor has no per-project token data in these reports.

Cursor plan and Cursor budget are separate. The budget row uses the active
team member's spending and cap in cents from `teamSpend`, with the team's
own cycle dates. It covers all paid models together. Keep the cap dynamic
and exclude this account total from project cost estimates.

The budget history comes from the signed-in member’s GetFilteredUsageEvents
for the active team cycle. Use only usage-based chargedCents and reconcile
the sum of all pages with teamSpend before publishing hourly totals and model
summaries. No event IDs, emails, prompts or conversation IDs go to shared
state. If history is incomplete, keep the balance and forecast but omit
unverified past spending. Hover the spending line for daily amounts and
the cycle totals for models.

The lower dashboard counts paid Cursor usage once per account. Match
each session by a cycle-specific hash against CLI metadata in
`~/.cursor/chats/*/*/meta.json` on each connected machine. Use the host
where the CLI ran and its working directory for the existing Machines
and Projects rows. A CLI launched in a local stand-in folder still ran
on this Mac. Group home and scratch folders as usual. The project bars,
project filters and Biggest sessions use the same attribution. Keep
unmatched usage in account totals and Models. Never invent a project or
host. Show actual Cursor charges separately from API estimates. Only
the current paid cycle is covered. The history revision invalidates
cached totals when these aggregates change.

Agent Usage bases the forecast on the full quota window, with 08:00 to
midnight local time counted for pacing and a one-day minimum for new
weeks. Actual usage at night still appears in the totals and the history.
Keep the forecast independent of the daily breakdown. Codex day entries
are the last observed weekly percentage for each date. Keep resets and
unlinked accounts separate. The tooltip shows changes for consecutive
readings in one window.

The Agent Usage sidebar shows a separate forecast for each quota window.
`glance.js` restores the latest measurements from `agent-usage.pollSources`
and `agent-usage.limits` before the first poll. Keep the original reading
times and reset dates when no agent is running. The list of working agents
only supplies the count in the header. Online checks still follow each
provider's switch in Settings.

The layout's `usage-side` props supply initial subscription visibility.
The installer's `--usage-online` flag adds `checkOnline` for Codex and Cursor.
Keep existing choices in Subscriptions, including explicit opt-outs. Link
sources only after confirming the same account on the new machine.

Click the **Agent usage** header to fold the sidebar block to 30 px. Herdr saves
the fold state and any manual height in `agent-usage.sidebarLimitsFold`.
The dashboard's Hide limits and Show limits button uses a separate
preference, `agent-usage.dashboardLimitsHidden`. Both preferences persist
across launches. Keep usage collection and forecasting active when folded.

## Skillshare

`mods/skillshare` is the original Herdr panel from `runkids/skillshare`.
It uses the Skillshare CLI on the current space's machine. Library changes
and Sync do not commit or push automatically. Open the source repository
in the footer to review changes before choosing Commit and push or Sync
both ways. When updating the panel, keep the existing `skillshare-toggle`
and `skillshare-panel` nodes in the `code-files` layout.

In `code-files`, `skillshare-toggle` uses `code-tabs` in the left
`activity-bar`. It toggles `skillshare-panel` between `work-center`
and `sidebar` independently of Files. The library is
`~/.config/skillshare/skills`. It uses merge mode with three targets,
Codex (`~/.agents/skills`), Cursor (`~/.cursor/skills`) and Claude Code
(`~/.claude/skills`). Use Sync after adding or removing skills. Cursor
also scans Codex and Claude folders, so doctor may report overlap.
