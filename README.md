# Herdr Workbench

A [Herdr Desktop](https://herdr.dev) layout for local and SSH projects. Open a file from an agent’s reply, edit it above a running terminal and review the result in Git. Workbench keeps your project tree, other sessions and usage forecasts in view.

[Install](#install) · [Screenshot tour](#screenshot-tour) · [All 15 mods](#mod-packages) · [Shortcuts](#keys) · [Update](docs/install.md#update-or-switch-back) · [Layout recipe](RECIPE.md)

![Herdr Workbench showing planner.py above three passing tests. Files and the activity bar are on the left. Usage forecasts, the Trailhead project with a nested review and three agents are on the right.](preview.png)

*The screenshots use demo projects, requests, sessions and usage data. Skillshare starts open. Click its icon on the left to hide it as shown above.*

## Screenshot tour

Click a screenshot to open it at full size. The left activity bar switches between Files and Changes, opens OpenSpec in the center and toggles Skillshare independently. Git reviews appears for a supported `origin`.

| [Search and edit](docs/editor.md#project-search) | [Review a pull or merge request](packages/gitverse/RECIPE.md#review-in-workbench) |
| --- | --- |
| [![Six matches across four files, a proposed rename and an inline Git change in planner.py](packages/editor/preview.png)](packages/editor/preview.png) | [![PR 42 with its changed files and a split diff of the trail time calculation](packages/gitverse/preview.png)](packages/gitverse/preview.png) |
| Preview replacements, jump to a match and [stage one block](docs/editor.md#source-control). | Compare revisions, queue comments and run tests in a separate worktree. |

| [Work from an OpenSpec change](docs/editor.md#openspec-reader) | [Manage skills](docs/skillshare.md) |
| --- | --- |
| [![OpenSpec Design with an offline map diagram, storage table and Python example](docs/screenshots/mod-openspec-design.png)](docs/screenshots/mod-openspec-design.png) | [![Skillshare showing pending updates for Codex and Cursor beside an editable Markdown guide](packages/skillshare/preview.png)](packages/skillshare/preview.png) |
| Read the design, [compare requirements](docs/editor.md#review-a-git-diff) and send a task to an agent. | Inspect skills and sync them to your tools. Publish the library to Git separately. |

| [Organize spaces and worktrees](docs/spaces.md) | [Track agent usage](docs/agents.md#agent-usage) |
| --- | --- |
| [![Worktree copy and link settings beside the editor, with PR 42 grouped under Trailhead in Spaces](packages/spaces/preview.png)](packages/spaces/preview.png) | [![Codex and Cursor forecasts, GigaCode activity and a seven-day report by project and model](packages/agent-usage/preview.png)](packages/agent-usage/preview.png) |
| Group checkouts and reviews by folder. In an [SSH project](docs/remote.md), choose where the terminal or agent runs. | The dashboard forecasts usage. Hover over a Codex or Cursor session in [Agents](docs/agents.md#usage-limits) to see how much quota is left. |

## Mod packages

The [code-files layout](layouts/code-files.json) combines **15 mods in five packages**. Click a package for setup and dependencies, or a mod ID for its source. Herdr supplies the pane headers and sidebar footer.

| Package | Mod | What it does |
| --- | --- | --- |
| [Editor](packages/editor/RECIPE.md) | [`files-code`](packages/editor/mods/files-code) | [Browse and edit files](docs/editor.md), follow terminal links, preview images and stage Git changes. |
| | [`markdown-editor`](packages/editor/mods/markdown-editor) | Edit [formatted Markdown](docs/editor.md#markdown) and tables, render Mermaid diagrams offline and load images. |
| | [`project-search`](packages/editor/mods/project-search) | [Search and replace](docs/editor.md#project-search) across a local or remote project. |
| | [`openspec-reader`](packages/editor/mods/openspec-reader) | Read [specs and checklists](docs/editor.md#openspec-reader), compare changes and start or link an agent. |
| | [`code-tabs`](packages/editor/mods/code-tabs) | Manage [tabs and the activity bar](docs/tab-bar.md), including the selected panel in each space. |
| | [`new-menu-code`](packages/editor/mods/new-menu-code) | Start a terminal, agent, space or worktree from the [**+** menu](docs/tab-bar.md#new-tab-menu). |
| | [`code-status`](packages/editor/mods/code-status) | Show the branch and agent counts and [choose a language server or Python environment](docs/status-bar.md). |
| [Spaces](packages/spaces/RECIPE.md) | [`spaces-sidebar`](packages/spaces/mods/spaces-sidebar) | Group [spaces](docs/spaces.md), nest worktrees and control containers. |
| | [`space-new`](packages/spaces/mods/space-new) | [Open or create a local folder](docs/remote.md#new-space) in a new space. |
| | [`remote`](packages/spaces/mods/remote) | Browse [SSH folders](docs/remote.md#remote-machines) and choose where to run tools. |
| | [`worktree-code`](packages/spaces/mods/worktree-code) | Create worktrees and configure [which files to copy or link](packages/spaces/RECIPE.md#worktree-settings). |
| [Agent Usage](packages/agent-usage/RECIPE.md) | [`agents-limits`](packages/agent-usage/mods/agents-limits) | Prioritize [agents and replies](docs/agents.md), show task lists and provide the terminal menu. |
| | [`agent-usage`](packages/agent-usage/mods/agent-usage) | Forecast quotas and compare [activity and costs](docs/agents.md#what-each-provider-reports) across machines, projects and models. |
| [Git reviews](packages/gitverse/RECIPE.md) | [`gitverse`](packages/gitverse/mods/gitverse) | Review requests and manage branches on GitHub, GitLab, Bitbucket Cloud, Bitbucket Data Center and GitVerse. |
| [Skillshare](packages/skillshare/RECIPE.md) | [`skillshare`](packages/skillshare/mods/skillshare) | Inspect and [sync skills](docs/skillshare.md), agents, MCP servers, plugins, hooks and extras. |

To reuse a package, [clone a layout and add the required blocks](docs/install.md#install-individual-mods). For the full layout, merge the [root keymap](keys.json) only once.

**Optional integrations** live outside the five packages. Add [Cursor CLI status](docs/cursor-status.md), the [GigaCode launcher and hooks](docs/gigacode.md) or [task helpers for Codex and OMP](docs/agents.md#optional-task-helpers) separately. A regular clone works without the GigaCode submodule.

## Install

Read the [file and network access notes](#before-you-open-a-project), then launch [Herdr Desktop](https://github.com/herdrdev/herdr-app#install) and leave it open. For a first install with Git and Python 3, run the following in a terminal.

```sh
git clone https://github.com/Kircatle/herdr-workbench.git
cd herdr-workbench
python3 install.py --add
```

On Windows use `py -3 install.py --add`. The installer adds the layout, five packages and free shortcuts. It reports occupied shortcuts, stops on name conflicts and leaves your settings and CLI hooks alone. **Running without `--add` can replace existing files and shortcuts.**

[Check the installed mods](docs/install.md#verify-and-activate), then switch layouts.

```sh
herdr-app do layout.switch --name code-files
herdr-app status
```

Open a project and try the magnifier in **Files**. Project Search needs ripgrep (`rg`) on the machine holding the files. Click a match to open it, then **×** to clear the search and return to Files.

[Manual installation](docs/install.md#manual-installation) · [Requirements by feature](docs/install.md#requirements-by-feature) · [Full macOS setup](docs/install.md#setting-up-another-mac) · [Update or switch back](docs/install.md#update-or-switch-back)

### Install with a coding agent

Give this prompt to an agent on the computer running Herdr. Adjust the profile path if needed.

```text
Read ~/.config/herdr-app/AGENTS.md, then add https://github.com/Kircatle/herdr-workbench/tree/main using the repository’s AGENTS.md. Explain access first, keep existing shortcuts and check all installed mods.
```

### Before you open a project

- **Files and commands.** Mods read and edit projects, run programs and inspect local agent history. Remote operations run through Herdr on the project machine. Spaces checks for containers. Starting them can download images and run project code.
- **Accounts and network.** For eligible local sessions, the Agents list can use macOS Keychain to query Cursor. The dashboard’s online checks are separate and optional. Skillshare checks for updates. Git reviews calls provider APIs and stores tokens, saved lists and review data **unencrypted** in the local profile. [Access details](RECIPE.md#watch-out)
- **Git reviews.** **Refresh** fetches known connected origins on project machines, updates discussions and cached diffs, and can fast-forward clean review worktrees. Selecting a historical GitVerse comparison can fetch missing commits. Publishing feedback, merging and changing remote branches use the provider account. GitVerse can also push a confirmed merge with Git credentials.

> **Before opening untrusted code**, go to **Settings → Look → Worktree settings**. Clear **Copy** to skip copying the untracked root `.env` and **Symbolic links** to skip linking `.venv` and `venv`, then **Save**. The defaults let code read copied secrets and modify shared environments. These rules apply to [new worktrees](docs/spaces.md#create-a-worktree) across the profile, including reviews that start a shell automatically.

## Keys

| In Workbench on macOS | Shortcut |
| --- | --- |
| New space / work on a machine | `Cmd+N` / `Cmd+Shift+N` |
| New terminal in the current space | `Cmd+T` |
| Toggle Project Search / visit matches | `Cmd+Shift+F` / `F4` or `Shift+F4` |
| OpenSpec / Git reviews | `Cmd+Option+O` / `Cmd+Option+G` |
| Next agent needing attention / agent by position | `Cmd+Option+P` / `Cmd+Option+1–9` |
| Agent Usage dashboard | `Cmd+Shift+U` |

[Full shortcut reference and Linux/Windows examples](docs/keys.md) · [Editor commands](docs/editor.md#keys-and-commands)

## Contributing

The [layout recipe](RECIPE.md) maps the window to its mods. Herdr runs installed copies from its profile. Edit sources under `packages/<feature>/mods/<id>/`. See [installation and backups](docs/install.md#python-installer) and [checks for contributors](AGENTS.md#editing-the-repository).

<details>
<summary>Publishing to the Herdr gallery</summary>

Each layout or package has a `RECIPE.md` and `preview.png`. Keep the [Settings preview](packages/editor/mods/code-tabs/workbench.svg) in sync with the main screenshot. Run the [repository checks](AGENTS.md#editing-the-repository) before publishing. Keep account files, review caches and private project data out of previews and commits.

The [Herdr gallery](https://herdr.dev/gallery/) uses the GitHub topic `herdr-layout` for layouts and `herdr-mod` for individual mod packages. Forks should point the install prompt and clone commands at their own repository.

</details>

## License and credits

Several mods adapt [Herdr](third-party/Herdr-LICENSE.txt). Workbench includes [Lucide icons](third-party/LICENSE-Lucide.txt), [vscode-icons](packages/editor/mods/files-code/assets/vscode-icons/NOTICE.txt), [Codicons](packages/editor/mods/files-code/assets/codicons/NOTICE.txt) and the [Mermaid renderer](packages/editor/mods/markdown-editor/assets/mermaid/NOTICE.txt).

| Component | Upstream | License and changes |
| --- | --- | --- |
| Files menu | [Stefano Ginella’s Herdr Power Tools](https://github.com/stefanoginella/herdr-powertools/tree/1453adf04e4aeb2508a10035209891725ee2da5e/packages/file-explorer) | [Apache 2.0](packages/editor/mods/files-code/LICENSE.txt) · [Changes](packages/editor/mods/files-code/NOTICE.txt) |
| Project Search | [Stefano Ginella’s Herdr Power Tools](https://github.com/stefanoginella/herdr-powertools/tree/304c7c7d6f9b4fb9772396ab18140cfa9ca62032/packages/project-search) | [Apache 2.0](packages/editor/mods/project-search/LICENSE.txt) · [Changes](packages/editor/mods/project-search/NOTICE.txt) |
| Spaces Sidebar | [Stefano Ginella’s Herdr Power Tools](https://github.com/stefanoginella/herdr-powertools/tree/1453adf04e4aeb2508a10035209891725ee2da5e/packages/spaces-sidebar) | [Apache 2.0](packages/spaces/mods/spaces-sidebar/LICENSE.txt) · [Changes](packages/spaces/mods/spaces-sidebar/NOTICE.txt) |
| Agents list | [Stefano Ginella’s Herdr Power Tools](https://github.com/stefanoginella/herdr-powertools/tree/1453adf04e4aeb2508a10035209891725ee2da5e/packages/mark-agents-unread) | [Apache 2.0](packages/agent-usage/mods/agents-limits/LICENSE.txt) · [Changes](packages/agent-usage/mods/agents-limits/NOTICE.txt) |
| Agent Usage | [Stefano Ginella’s Herdr Power Tools](https://github.com/stefanoginella/herdr-powertools/tree/fa24e0063a10eaad9db0af7bad263479c0edd4d4/packages/agent-usage) | [Apache 2.0](packages/agent-usage/mods/agent-usage/LICENSE.txt) · [Changes](packages/agent-usage/mods/agent-usage/NOTICE.txt) |
| OpenSpec Reader | [sergigp/openspec-reader](https://github.com/sergigp/openspec-reader/tree/7755c354a69c2c6b285002cde878bb86e298956f) | [MIT](packages/editor/mods/openspec-reader/LICENSE.txt) · [Changes](packages/editor/mods/openspec-reader/NOTICE.txt) |
| Skillshare panel | [runkids/skillshare](https://github.com/runkids/skillshare/tree/41be242745a2a1005016de427991a5e517f3ea0d/herdr/skillshare-mod) | [MIT](packages/skillshare/mods/skillshare/LICENSE.txt) |
