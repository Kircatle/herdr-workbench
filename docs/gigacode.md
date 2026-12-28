# GigaCode CLI in Workbench

The [herdr-gigacode](https://github.com/Kircatle/herdr-gigacode) submodule adds **GigaCode** to the **+** menu. The Agents panel shows when the CLI is working, needs approval or has finished. The same hooks work when you type `gigacode` in a Herdr terminal.

To add GigaCode to an existing Herdr setup, you can [paste one line into your coding agent](https://github.com/Kircatle/herdr-gigacode#install-with-a-coding-agent). This keeps your current layout and shortcuts.

See [a sample GigaCode session](https://github.com/Kircatle/herdr-gigacode/blob/main/docs/screenshots/workspace.png) in the standalone integration and [GigaCode activity in Workbench](agents.md#agent-usage).

The launcher runs the `gigacode` command on the machine’s PATH. Run `command -v gigacode` in Herdr to see which command your shell finds. The submodule pins the integration code only. Updating GigaCode itself needs no reinstall if its settings directory stays the same.

To show the GigaCode name and icon while Node.js loads, make sure `~/.local/bin` is on PATH before installing. On macOS and Linux the installer adds `~/.local/bin/herdr-gigacode` when it finds `gigacode` and the launcher name is free. **+ → GigaCode** uses this command to identify the tab before the first hook runs. You can also type `herdr-gigacode` in a terminal. A direct `gigacode` launch can show Node until the first hook.

The GigaCode integration uses JavaScript. Its installer and hooks use the Node.js runtime bundled with GigaCode or look for `node` on PATH. No npm packages are needed. Live status depends on the events your CLI supports.

**Already using Workbench?** To add just GigaCode on macOS or Linux, run these commands from the Workbench checkout. Add `--desktop-only` to the last command for a CLI without hooks.

```sh
git submodule update --init integrations/gigacode
cd integrations/gigacode/mods/herdr-gigacode
sh run-node install.js
```

**Installing Workbench and GigaCode together?** Start Herdr Desktop once, then run these commands from the Workbench root. This [full installation](install.md#python-installer) can replace matching mods, the layout and key bindings. The Workbench installer itself uses Python 3.

```sh
git submodule update --init integrations/gigacode
python3 install.py --gigacode
herdr-app do layout.switch --name code-files
```

A fresh `git clone --recurse-submodules` includes the submodule. GitHub ZIP downloads omit it, so ZIP users can follow the [standalone setup](https://github.com/Kircatle/herdr-gigacode#installation).

The integration adds a launcher to `programs.json` in Herdr's profile and merges command hooks into `~/.gigacode/settings.json`. It prints backup paths for files it replaces. Start a new session from **+ → GigaCode** and check for its entry in **Agents**. If the menu doesn't list it, check `command -v gigacode` in that space and reopen the menu after a minute. See [GigaCode activity and estimates](agents.md#gigacode-activity-and-estimates) for session totals, tool performance and estimated costs. GigaCode does not report a subscription quota to this panel.

**Running GigaCode over SSH?** Install the Desktop menu locally and the hooks on the remote machine.

| Machine | Working directory | Command |
| --- | --- | --- |
| Local | `integrations/gigacode/mods/herdr-gigacode` in Workbench | `sh run-node install.js --desktop-only` |
| Remote | `mods/herdr-gigacode` in a [standalone checkout](https://github.com/Kircatle/herdr-gigacode) | `sh run-node install.js --hooks-only` |

The remote installation includes the launcher. If the local menu uses `herdr-gigacode`, check `command -v herdr-gigacode` on the remote machine too. After updating Workbench, update the local submodule and remote checkout, then repeat the installation on both machines.

[Back to Workbench](../README.md)
