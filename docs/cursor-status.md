# Cursor CLI Status

Herdr lists an agent once its program reports its status. Cursor CLI doesn't, so its sessions stay ordinary terminals. The hook script in `integrations/cursor` reports for it, from the hook events Cursor sends.

<img src="screenshots/integration-cursor.png" alt="A Cursor session listed under Done in the Agents panel, and Herdr's notification that Cursor finished in elevation-profile." width="360">

*A Cursor session that finished while you were elsewhere, and the notice Herdr shows for it.*

| Cursor hook event | Herdr status |
| --- | --- |
| `sessionStart` | idle |
| `beforeSubmitPrompt` | working |
| `stop`, completed | done |
| `stop`, aborted | idle |
| `stop`, error | error |
| `sessionEnd` | cleared |

With the status, the session gets the Cursor icon in the Agents panel and the tab bar, a spinner while it works, and Herdr's notice when it finishes. The panel's [usage limits](agents.md#usage-limits) then cover Cursor too.

- **Only in Herdr.** The script acts only in a terminal that herdr-core started, and does nothing elsewhere.
- **The main session.** Background agents and subagents are ignored, so they don't change the session's status.
- **Queued prompts.** A follow-up queued while Cursor works keeps the session working until the last prompt finishes. The script remembers each terminal's latest prompt in `~/.cursor/herdr-state/turns.sqlite3` and skips the `stop` of an earlier one. Removing a follow-up from the queue sends no event, so before skipping, the script reads the screen with `hc read` and reports the `stop` when Cursor waits for input with nothing queued.
- **Where it writes.** The status goes to the session's terminal. When Cursor runs the hook without one, the script finds the terminal of the Cursor process that started it.
- **Quiet.** It answers Cursor with an empty result and ignores its own errors, so a hook never stops Cursor.

## Install

On macOS, run `python3 install.py --cursor` from the repository folder. It copies the script and adds the hooks to `~/.cursor/hooks.json`, keeping the hooks you have.

To install by hand, copy [herdr-status.py](../integrations/cursor/herdr-status.py) to `~/.cursor/`, and append the four entries from [hooks.json](../integrations/cursor/hooks.json) to their matching event lists in `~/.cursor/hooks.json`. If you have no hooks file yet, copy the supplied one as is.

Cursor CLI sessions started afterwards use the hooks. The script needs `python3`. Its way of finding a detached session's terminal looks for macOS terminal names (`ttys…`).

---ыавыавыа

[Back to the README](../README.md)
