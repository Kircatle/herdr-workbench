# Status Bar

Check the branch of the focused file or terminal at the bottom of the window. On the right, choose the [language server](#language-server) and [Python environment](#python-environment) for the project. Click **commands** to open the command palette.

<img src="screenshots/mod-code-status.png" alt="Select Python environment dialog listing Automatic and the project's .venv, above the status bar showing This computer, branch main, 3 agents with 1 needing you, LSP BasedPyright, and Python 3.13.0 (.venv)." width="680">

| Indicator | What it shows |
| --- | --- |
| **Machine** | The space’s machine. In a [local space mapped to SSH](remote.md), this reads **This computer** while the branch and language tools can refer to the remote project. |
| **Branch** | The Git branch of the focused file or terminal, or `HEAD @` and a short commit ID when detached. Herdr checks it every four seconds while the window is visible. |
| **Agents** | The number of agents and how many are waiting for you. |
| **LSP** | The active language server for a supported file. In a Python project you can also open this picker from a terminal. |
| **Python** | The detected or selected virtual environment. Hover for its interpreter path. |
| **Commands** | Your current global shortcut for the command palette, if assigned. |

In a [review comparison](tab-bar.md#review-tabs), **Review snapshot** identifies the reviewed branch and revision. The pickers stay hidden. Open an editable file in the worktree to see its live branch and available language tools.

## Language server

Click **LSP** or choose **Select Language Server** in the command palette. Type part of a server name or command to filter the list. Pick a row or use the arrow keys and **Enter**. If a server says **Not installed**, install it on the machine holding the project.

The choice applies immediately to open files of the same language in this project on this machine. It controls completions, hover, definitions, [references](editor.md#find-all-references) and semantic highlighting where the server supports them. Choose **Automatic** to restore the [default server order](editor.md#language-servers).

## Python environment

Click the Python version or **Select Python environment**, or choose **Python: Select Environment** in the command palette. Pick a virtual environment in the project, enter its folder or interpreter path, or use **Browse folders…** on a local machine. For SSH projects, enter a path on the remote machine. The environment must contain `pyvenv.cfg` and a Python interpreter.

The editor remembers your choice per project and machine and uses the environment’s installed packages for language features. **Automatic** uses the project’s `.venv` or the configured server default. The picker leaves existing terminal sessions unchanged.

The [Editor recipe](../packages/editor/RECIPE.md#built-from) explains where to place `code-status`. Keep `files-code` installed for the language server picker, Python helper and icons.

---

[Back to the README](../README.md)
