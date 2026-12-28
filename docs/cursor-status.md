# Cursor CLI Status

The optional [Cursor hook](../integrations/cursor) reports CLI session events to Herdr. A session gets a Cursor icon in the tab bar and the [Agents list](agents.md). A spinner marks work in progress. If you switch away before the reply arrives, Herdr can show a notification and a **Done** dot.

<img src="screenshots/integration-cursor.png" alt="A Cursor session listed under Done and a notification that Cursor finished in elevation-profile" width="360">

| Cursor hook event | Status sent to Herdr |
| --- | --- |
| `sessionStart` | Idle |
| `beforeSubmitPrompt` | Working |
| `stop`, completed | Done |
| `stop`, aborted | Idle |
| `stop`, error | Error |
| `sessionEnd` | Cleared |

## Install

For **just the hook** on macOS, make sure `python3` and `hc` are on PATH.

1. Copy [herdr-status.py](../integrations/cursor/herdr-status.py) to `~/.cursor/herdr-status.py`.
2. Add the four commands from [hooks.json](../integrations/cursor/hooks.json) to the matching event lists in `~/.cursor/hooks.json`. Keep existing entries and skip duplicates. If you have no hooks file yet, copy the supplied file as is.
3. Start a new Cursor CLI session in Herdr. Send a prompt and check that the row shows **Working**. Switch tabs, wait for the reply and return to the agent from **Done**.

If you are also installing or updating Workbench, `python3 install.py --cursor` copies the script and merges the hook entries. **This command also installs Workbench and can replace matching mods, the layout and shortcuts.** The gallery installer’s `--add` mode leaves Cursor untouched.

## What the hook accesses

- **Session status.** The script looks for `HC_TERMINAL_ID` and ignores background agents and subagents. It writes the status to the session’s terminal. For a detached hook, it checks the parent processes for a macOS terminal name such as `ttys001`. It returns an empty result to Cursor.
- **Queued prompts.** The script records terminal, session and generation identifiers and the latest state in `~/.cursor/herdr-state/turns.sqlite3`. Prompt text stays out of this database. If a previous turn finishes while a new prompt is queued, the status stays **Working**. To detect a follow-up removed from the queue, the script can read the current terminal screen with `hc read`.
- **Quota checks.** The hook itself only reports status. Independently, the [Agents list](agents.md#usage-limits) can read the signed-in Cursor token from macOS Keychain and query Cursor’s API for eligible local sessions. This can happen even with **Check online** turned off in the [Agent Usage dashboard](agents.md#agent-usage).

---

[Back to the README](../README.md)
