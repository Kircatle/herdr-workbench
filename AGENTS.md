# Herdr Workbench

This checkout contains one layout and four mod packages. Herdr runs copies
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
   OpenSpec Reader scans saved Markdown on the project machine. Ask reads
   the clipboard and Send uses `hc send`. Optional `mmdc` runs locally.
   Start agent passes a task to a new tab on the project machine or to
   a local agent working over SSH through `hc`. The agent can edit files
   and send project content to its provider. Link agent sends no message.
   Spaces runs Git, shell commands, Docker and DDEV discovery on project
   machines. Starting containers can download images and run project code.
2. Copy all thirteen mod directories from `packages/*/mods/*` directly into
   the profile’s `mods/`. Keep their contents together, including
   `files-code/assets/`. Add `layouts/code-files.json`, then merge the
   root `keys.json` once. Leave existing shortcuts in place unless the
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
