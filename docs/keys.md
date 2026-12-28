# Keyboard shortcuts

The [root keymap](../keys.json) combines the bindings from each package. They use macOS key names. A first install with `--add` keeps existing assignments, so check the installer output for skipped shortcuts. Some keys, including F7 and F12, are handled by the open view.

| Action | Shortcut | Binding or context |
|---|---|---|
| New space | <kbd>Cmd</kbd>+<kbd>N</kbd> | `"cmd-n": "mod.open:space-new"` in `global` |
| Work on a machine | <kbd>Cmd</kbd>+<kbd>Shift</kbd>+<kbd>N</kbd> | `"cmd-shift-n": "mod.open:remote"` in `global` |
| Agent Usage | <kbd>Cmd</kbd>+<kbd>Shift</kbd>+<kbd>U</kbd> | `"cmd-shift-u": "mod.open:agent-usage"` in `global` |
| Open Git reviews | <kbd>Cmd</kbd>+<kbd>Option</kbd>+<kbd>G</kbd> | `"cmd-alt-g": "mod.open:gitverse"` in `global` |
| Toggle OpenSpec in the center | <kbd>Cmd</kbd>+<kbd>Option</kbd>+<kbd>O</kbd> | `"cmd-alt-o": "code-tabs.openspec"` in `layout:code-files` |
| Open the floating OpenSpec reader in other layouts | <kbd>Cmd</kbd>+<kbd>Option</kbd>+<kbd>O</kbd> | `cmd-alt-o` in `global` |
| Close OpenSpec or cancel its agent form | <kbd>Cmd</kbd>+<kbd>W</kbd> | `cmd-w` in `mod:openspec-reader` |
| Next agent needing attention | <kbd>Cmd</kbd>+<kbd>Option</kbd>+<kbd>P</kbd> | `"cmd-alt-p": "agents-limits.next-attention"` in `layout:code-files` |
| Agent by position | <kbd>Cmd</kbd>+<kbd>Option</kbd>+<kbd>1–9</kbd> | `"cmd-alt-1": "agent.select:1"` through `"cmd-alt-9": "agent.select:9"` in `layout:code-files` |
| New terminal tab | <kbd>Cmd</kbd>+<kbd>T</kbd> | `cmd-t` in `layout:code-files` |
| Undo or redo in a GigaCode prompt | <kbd>Cmd</kbd>+<kbd>Z</kbd> or <kbd>Cmd</kbd>+<kbd>Shift</kbd>+<kbd>Z</kbd> | [Terminal bindings](tab-bar.md#keys-and-commands) in `layout:code-files` |
| Close the other tabs | <kbd>Cmd</kbd>+<kbd>Alt</kbd>+<kbd>T</kbd> | `cmd-alt-t` in `layout:code-files` |
| Close every tab in the space | <kbd>Cmd</kbd>+<kbd>K</kbd>, <kbd>Cmd</kbd>+<kbd>W</kbd> | `cmd-k cmd-w` in `layout:code-files` |
| Save | <kbd>Cmd</kbd>+<kbd>S</kbd>, <kbd>Ctrl</kbd>+<kbd>S</kbd> | `cmd-s` and `ctrl-s` in `mod:files-code` |
| Find in file | <kbd>Cmd</kbd>+<kbd>F</kbd>, <kbd>Ctrl</kbd>+<kbd>F</kbd> | `cmd-f` and `ctrl-f` in `mod:files-code` and `mod:files-code > Input` |
| Replace in file | <kbd>Cmd</kbd>+<kbd>Option</kbd>+<kbd>F</kbd>, <kbd>Ctrl</kbd>+<kbd>H</kbd> | `cmd-alt-f` and `ctrl-h` in `mod:files-code` and `mod:files-code > Input` |
| Toggle Search and Files | <kbd>Cmd</kbd>+<kbd>Shift</kbd>+<kbd>F</kbd> | `cmd-shift-f` in `global`, `mod:files-code` and both `> Input` sections |
| Next and previous match | <kbd>F4</kbd>, <kbd>Shift</kbd>+<kbd>F4</kbd> | `f4` and `shift-f4` in `global` |
| Older and newer queries | <kbd>Alt</kbd>+<kbd>↑</kbd>, <kbd>Alt</kbd>+<kbd>↓</kbd> | `alt-up` and `alt-down` in `mod:project-search` |
| Move to results or between fields | <kbd>↓</kbd>, <kbd>Tab</kbd>, <kbd>Shift</kbd>+<kbd>Tab</kbd> | `down`, `tab` and `shift-tab` in `mod:project-search > Input` |
| Back from a definition or reference | <kbd>Ctrl</kbd>+<kbd>-</kbd> | `ctrl--` in `mod:files-code` |
| Next and previous change | <kbd>Alt</kbd>+<kbd>F3</kbd>, <kbd>Shift</kbd>+<kbd>Alt</kbd>+<kbd>F3</kbd> | `alt-f3` and `alt-shift-f3` in `mod:files-code` |
| Next and previous change in a split diff | <kbd>F7</kbd>, <kbd>Shift</kbd>+<kbd>F7</kbd> | Handled by the comparison tab |

The editor handles <kbd>F12</kbd>, <kbd>Shift</kbd>+<kbd>F12</kbd>, <kbd>Alt</kbd>+<kbd>Left</kbd> and <kbd>Ctrl</kbd>+<kbd>Space</kbd> itself. On Linux and Windows you can use, for example, `"ctrl-shift-n": "mod.open:space-new"` under `global` and `"ctrl-shift-t": "code-tabs.new_terminal"` under `layout:code-files`. These reuse Herdr's familiar new-space and new-tab keys, and the **+** menus offer both actions too. Herdr splits a pane with <kbd>Cmd</kbd>+<kbd>D</kbd> and <kbd>Cmd</kbd>+<kbd>Shift</kbd>+<kbd>D</kbd> on macOS, and with <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>O</kbd> and <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>E</kbd> on Linux and Windows ([default keys](https://github.com/herdrdev/herdr-app/blob/v0.1.21/defaults/keys.json)).

Commands without a key are in the command palette, <kbd>Cmd</kbd>+<kbd>Shift</kbd>+<kbd>P</kbd>, and listed on each feature's page.

[Back to Workbench](../README.md)
