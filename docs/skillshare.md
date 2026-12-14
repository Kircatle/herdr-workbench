# Skillshare in Herdr

Open **Skillshare** on the tab bar. **Overview** shows which agents have
the latest skills. **Library** lets you install a skill with **+**, update
one or all, enable, disable or uninstall. **Sync** applies the library to
your agent folders.

A row under the tabs shows the Git repository and destination branch for
each connected library. Select it to see the source folder and local
changes. Green **Auto-push** means the working tree is clean and the
branch matches its last known upstream. Amber shows local changes, commits
waiting to go out, changes to pull or a failed fetch. Agent sync and Git
status are independent.

## When the panel publishes changes

Workbench includes the panel in the `code-files` layout. Install and
configure [Skillshare](https://github.com/runkids/skillshare) on each
machine where you manage skills. The panel uses that machine's CLI, Git
identity and credentials. It needs no wrapper, background service or Git
hook. Test coverage uses Skillshare 0.38.6 and Git 2.50 on macOS.

For auto-push, use a **dedicated Git checkout in the skills source folder**
with a local branch tracking a remote branch and one push URL for that
remote. A standard clone provides this setup. Check the repository shown
in the row before installing anything private. New skills and their
metadata will be published to that repository.

- Global and project sources are checked separately. A repository in the
  parent directory does not count. Without a configured upstream, panel
  operations still work and skip auto-push.
- Each panel command that changes skill files, ignore rules or installation
  metadata creates a commit and pushes it. The install job continues if
  you close its dialog. An update with no changes creates no commit.
- Existing drafts and staged files stay separate. Avoid editing the same
  skill while it updates. The panel leaves earlier manual commits for you
  to review. Direct CLI commands and editor saves do not trigger auto-push.
- If a push fails, the commit stays local. The next library operation
  retries against the same destination. Check the Git row before using
  manual **Sync both ways**, which can include other local changes.

## Installation and updates

The [Workbench installer](../README.md#python-installer) copies the mod
and layout together. The panel starts closed on a fresh profile. To add it
to a custom layout, copy [the mod folder](../herdr-app/mods/skillshare)
into the profile's `mods` directory. Copy the `skillshare-toggle` and
`skillshare-panel` nodes from [code-files.json](../herdr-app/layouts/code-files.json)
after your tab bar and before the right sidebar respectively.

Update this panel through Workbench. The standalone upstream panel updater
is disabled in this build so it cannot replace the Git integration.
Skillshare CLI upgrades remain available on **Machines**.

Run the integration tests from the repository root with
`node --test tests/skillshare-git.test.mjs`. They use temporary local Git
repositories with a simulated Skillshare CLI and require no GitHub access.
