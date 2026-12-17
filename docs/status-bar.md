# Status Bar

`code-status` runs along the bottom of the window. It describes the focused file or terminal, and opens the pickers for the language server and the Python environment.

<img src="screenshots/mod-code-status.png" alt="Select Python environment dialog listing Automatic and the project's .venv, above the status bar showing This computer, branch main, 3 agents with 1 needing you, LSP BasedPyright, and Python 3.13.0 (.venv)." width="680">

*The Python environment picker, and the status bar with the middle left out.*

- **Machine:** **This computer**, or the machine the space lives on.
- **Branch:** the Git branch of the focused file or terminal, or `HEAD @` and a commit when detached. It updates every few seconds while the window is visible.
- **Agents:** how many there are, and how many need you.
- **LSP:** the language server of the focused source file. Click it for the picker.
- **Python:** the interpreter and environment of the focused Python project. Click it for the picker.
- **Commands:** the key that opens the command palette, as you have it bound.

## Language server

Click the **LSP** indicator at the bottom right of a source file, or use **Select Language Server** in the command palette. The choice applies at once to open files of the same language in the same project, on the same machine. It controls completions, hover, definitions, [references](editor.md#find-all-references) and semantic highlighting where the server supports them. The picker marks missing executables as **Not installed**. Choose **Automatic** to restore the project's default. The servers and the order of **Automatic** are described in [Editor](editor.md#language-servers).

## Python environment

In a Python project, click the Python version and environment name at the bottom right, or **Select Python environment** if nothing is selected, or use **Python: Select Environment** in the command palette. Pick a virtual environment from the project folder, browse to another folder, or enter its path. For SSH projects, enter the path on the remote machine. The editor remembers your choice per project and machine, and uses its installed packages for completions, hover, highlighting, definitions and references. Choose **Automatic** to return to the project's `.venv` or the configured server default.

To install the status bar on its own, see [Dependencies and layout placement](../README.md#dependencies-and-layout-placement). The language server picker belongs to `files-code`, so install that too.

---

[Back to the README](../README.md)
