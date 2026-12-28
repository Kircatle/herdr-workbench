# Herdr Workbench

This checkout contains one layout and five mod packages. Herdr runs copies
in its app home. Read that profile’s `AGENTS.md` and, if present, its
`AGENTS.local.md`. Resolve the home from `HERDR_APP_HOME`, then
`XDG_CONFIG_HOME/herdr-app`, then `~/.config/herdr-app`.

## Adding the layout from a GitHub link

1. Read [the layout recipe](RECIPE.md), the package recipes and the files
   to be installed. Explain file access, commands, remote execution and
   network use before installing. In particular, the Agents list can read
   Cursor credentials from macOS Keychain and query Cursor for active local
   sessions. Skillshare checks for updates. The dashboard’s online checks
   are separate and optional. Project Search runs Git, a shell and
   ripgrep (`rg`) on the project machine, reads saved files and writes
   replacements there. It uses Herdr’s connection for remote projects.
   Git reviews reads remotes and compares saved commits on the project
   machine. Entering PR mode runs Python 3 and Git there to create a
   local branch and a separate worktree from the reviewed commit. It
   uses existing objects without fetching or running project code. Herdr
   opens a separate space for the request and starts the
   first shell there automatically, including on SSH hosts. Files and
   Search can edit this copy. Changes can stage and commit local edits
   on request without pushing the branch. If the worktree is
   unavailable, the review stays read-only in the original
   space without starting a shell. By default, new worktrees from
   Spaces, the **+** menu and Git reviews get a private copy of the
   untracked root `.env` and symbolic links to existing `.venv` and
   `venv` directories. Setup uses Python 3 on the Linux or macOS project
   machine. Code run there can read copied secrets and change shared
   environments. Explain how to disable either list in
   **Settings → Look → Worktree settings** before opening untrusted requests. The rules
   apply across this profile to new worktrees only. **Copy once** remains
   available for an existing review. Review search and staging exclude
   the root `.env` and its temporary files. Terminal commands can still
   stage them. Keep development secrets out of Git. Exiting returns to
   the original space and keeps the review space, tabs, processes,
   local branch, worktree and any copied `.env`. **Refresh** runs
   `git fetch` for known connected origins using the Git credentials
   on each project machine. It updates requests and discussions across
   repositories. Herdr can then fast-forward a clean review worktree
   in the same space. Local edits, drafts, local commits and rewritten
   history can prevent that update. The original checkout stays in place.
   Herdr calls the provider’s HTTPS API locally to refresh lists, retrieve
   missing diffs, verify revisions, publish feedback, merge requests and
   change remote branches. The profile stores unencrypted tokens, saved lists
   and a compressed, unencrypted cache of open request descriptions,
   published discussions and full diffs. Refresh preloads these for repositories
   with a space. Local Python 3 manages cache files and token access. Keep
   these files out of layouts.
   GitVerse can also push a confirmed merge using local Git credentials.
   OpenSpec Reader scans saved Markdown on the project machine. Ask reads
   the clipboard and Send uses `hc send`. Optional `mmdc` runs locally.
   Start agent passes a task to a new tab on the project machine or to
   a local agent working over SSH through `hc`. The agent can edit files
   and send project content to its provider. Link agent sends no message.
   Spaces runs Git, shell commands, Docker and DDEV discovery on project
   machines. Starting containers can download images and run project code.
2. Copy all fifteen mod directories from `packages/*/mods/*` directly into
   the profile’s `mods/`. Keep their contents together, including
   `files-code/assets/` and `worktree-code/setup.py` from Spaces. Add
   `layouts/code-files.json`, then merge the root `keys.json` once.
   Leave existing shortcuts in place unless the
   user agrees to change them. The package key files are subsets for
   individual installs.
3. After review, `python3 install.py --add` can perform step 2. It reports
   occupied keys and stops before writing if a layout or mod name is
   taken. In that case follow Herdr’s rename instructions on the incoming
   copy, including mod IDs, commands, paths, preview and layout key section.
   Plain `install.py` can replace existing files and bindings. Keep settings,
   hooks, account links and integrations out of a gallery install.
4. Run `herdr-app check` on each installed mod directory. Switch with
   `herdr-app do layout.switch --name code-files` using the installed name.
   Verify `herdr-app status` and report any skipped shortcuts. Check the
   Files magnifier, opening a match and returning to Files with **×**.

## Editing the repository

Edit sources in `packages/<feature>/mods/<id>/`. Keep the root keymap and
the package snippets consistent. Run `python3 -m unittest discover -s tests`
for gallery and installation checks. The Node tests run with
`node --test packages/agent-usage/mods/agent-usage/*.test.mjs tests/*.test.mjs`.
Use a separate Herdr profile for installation tests.
