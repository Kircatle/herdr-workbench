# Local setup notes

## Terminal tabs in the code-files layout

Cmd-T, the Terminal item in the + menu and New tab in a tab's context menu
use `code-tabs.new_terminal`. From an editor, the new shell inherits the last
terminal directory in that space. A space without a remembered directory
uses the editor's project folder when it belongs to the same machine.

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
  Wired from `cmd-n` (keys.json), `spaces-code` (clone of `spaces`, used by the
  code-files layout: the Spaces header + and This computer's + open space-new;
  another machine's + and New space there open `remote` for that machine with
  `there: true`) and `new-menu-code` (clone of `new-menu`, opened by code-tabs' +).
- Codex's sandbox blocks `hc` (it talks to the local herdr-core): approve it when
  Codex asks, or run that Codex without the sandbox.

## Skillshare

The Workbench copy of `mods/skillshare` adds automatic commit and push to
the Skillshare panel. Keep the stock Skillshare CLI on PATH. Changes made
through the panel use the Git repository in each skills source, on the
machine where the action runs. The current branch needs its own upstream
and a single push URL. An enclosing project's repository is ignored.
The Git row opens source details and flags pending changes. Update the
mod from Workbench to keep this integration.
