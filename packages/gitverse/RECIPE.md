# Git reviews

Read pull requests from GitHub, Bitbucket and GitVerse or merge requests from GitLab. Compare commits, queue line comments and submit feedback in Herdr. In Workbench, open a separate review space to run tests or edit the branch while the diff stays on the reviewed revision.

![GitHub PR 42 in Changes with the review and worktree tabs, a split diff and controls to edit or start a review](preview.png)

## What you see

- **Activity bar.** In Workbench a 40 px block below Skillshare shows a pull request icon and **GH**, **GL**, **BB** or **GV** when the project’s origin matches a supported site. Hover for the provider, repository and last origin update. Right-click to edit accounts.
- **Review dialog.** The window is 1,180 px wide and uses 90% of the app height. Above the 284 px request or branch list and the detail pane, show the repository, last update and **Refresh**. Select a request for **Discussion**, **Diff**, **Commits** and available merge actions. Use the Herdr theme, 13 px text and the terminal font for code. Show deletions in red, additions in green and an accent dot on the selected line.
- **Workbench.** **Open in Files** shows the reviewed tree and full file. **Open in Changes** shows a changed-file list and split diff. A request number before the tabs identifies the review. The optional account editor opens beside Files at 380 px wide.
- **Standalone.** Read files, compare commits and comment directly in the dialog. The shortcut and command palette work even when there is no activity bar button.

## How it behaves

### Connect an account

1. Press **Cmd+Option+G** or choose **Git reviews** in the command palette, then **Accounts…**. In Workbench, **Settings → Look → Git accounts** also opens an editor beside the project.
2. Choose a provider. For a company server, enter its HTTPS site including any installation path. If the API uses a different address, enter the complete HTTPS API root. For an SSH clone URL with a different hostname, enter the SSH alias and optional port.
3. Verify the addresses before entering a token. **Save account** stores one account per site across all spaces in this profile, including SSH projects. **Tokens, saved lists and cached review content are unencrypted on this computer.**
4. A recognized origin selects its repository and credentials automatically. For an unknown host, choose **Add server…**. Use **Change…** to select a remote or enter a repository path or clone URL.

| Provider | Site and login |
|---|---|
| GitHub | `https://github.com` uses `https://api.github.com`. For GitHub Enterprise Server the default API root is the site plus `/api/v3`. |
| GitLab | Use `https://gitlab.com` or a self-managed site. The default API root ends in `/api/v4`. Repository paths can include subgroups, such as `team/mobile/client`. |
| Bitbucket Cloud | Use `https://bitbucket.org` and `workspace/repository`. Enter your [Atlassian account email with an API token](https://support.atlassian.com/bitbucket-cloud/docs/using-api-tokens/). Leave the email blank for a bearer token. |
| Bitbucket Data Center | Enter the site URL, including its context path. The default API root ends in `/rest`. The user slug identifies the reviewer. HTTPS clone URLs can include `scm/` before the project key. |
| GitVerse | Use a [GitVerse token](https://gitverse.ru/docs/collaborative/authentification/tokens). The public site uses `https://api.gitverse.ru`. For a private installation, check the server’s API root with its administrator. |

### Review in Workbench

Choose **Open** or **Closed**. GitLab also has **Merged**. Selecting a request shows the summary immediately. The first visit loads the list from the provider and reads missing details in the background. Switching back to a recent page restores its selection and discussion. A saved list restores the last selection and timestamp without a provider call. Use **Load discussion** for missing comments or [Refresh](#refresh-all-connected-projects) to check for updates.

> **Before opening untrusted requests**, check [Worktree settings](../spaces/RECIPE.md#worktree-settings). Opening a review in Files or Changes normally creates a separate checkout and starts a shell on the project machine, including on SSH hosts. [Disable the default rules](#use-a-development-env-file) to prevent copying the untracked root `.env` and linking existing `.venv` and `venv` directories.

1. Choose **Open in Files** to browse the reviewed tree, including removed files. **Open in Changes** lists changed files and opens a side-by-side comparison.
2. In **File**, read changes in context. In **Split**, compare old and new versions. Use **F7** or **Shift+F7** to move between changes. These views follow the reviewed commit even while you [edit or test the working copy](#run-the-app-from-a-review).
3. Click any line in **File**, including lines outside the diff or in unchanged files. In **Split**, choose the old line on the left or the new line on the right. Check the path and number, then choose **Send comment** or [Start review](#collect-comments-before-publishing) to save it for later.
4. Click **Review…** to read the discussion, reply, approve, request changes or merge. Herdr checks the source and target revisions with the provider before publishing feedback or merging. **Approve** and **Request changes** ask for confirmation. Describe requested changes in the message field.

**Read published feedback.** After a refresh, the request list and both review panels show available line comment counts. Click the count in the comparison header to jump to the next comment. Herdr switches to **File** for comments outside the diff. Click a comment or reply to collapse or expand it.

If the server rejects a comment, Herdr keeps your draft. Some servers restrict comments to changed lines. After a 400 or 422 rejection, **Post in discussion** adds the file, line, side and short commit ID to a general comment. Herdr never reposts automatically. If delivery is uncertain, check the discussion before retrying.

### Review in the dialog

Choose **Diff** to read a patch in the dialog. The file extension selects the syntax colors. Very long or densely highlighted lines fall back to plain text. To pan horizontally, swipe on the code, hold **Shift** while scrolling or drag the scrollbar below the diff. Line numbers and change markers stay fixed. In a standalone install, click a line or its number and choose **Send line comment**. **×** beside the target returns to a general comment.

**Discussion** separates the description from comments and reviews. Both **Discussion** and the **Finish review** preview render Markdown tables, checklists, links and highlighted code blocks. Use **Copy** to copy a block. Editing a draft shows its source. In Files and Changes, **View media** opens a full comment or reply from its compact form.

With the [Workbench Editor](../editor/RECIPE.md) installed, the dialog can also show images and diagrams.

- **Diagrams.** Mermaid and mmd fences render locally. **Source** shows the code. After eight diagrams, use **Render diagram** for more. If rendering fails, keep the error and source visible.
- **Images.** Show PNG, JPEG, GIF, WebP and SVG from Markdown or HTML image tags. Keep other HTML disabled. Resolve relative paths at the repository root in the request’s head commit. Accept small embedded base64 images. Load up to eight local images automatically, then offer **Load image**. Use **Expand** and **Fit** for large previews.
- **Web images.** Always wait for **Load image** and show the destination host. Send no Git account credentials. **Open request** takes you to the provider if an attachment needs a browser login or its address is missing.

### Compare commits and updates

While you read **Discussion** in a local project, Herdr can prepare the full diff and the most recent update using commits already on this computer. This background step skips SSH projects and never fetches commits or calls the provider. You can switch requests while a diff loads.

For all providers, Herdr compares saved commits on the project machine when the repository matches a project remote. With the necessary Git objects, the diff needs no API request or fetch. If the full comparison is unavailable, Herdr requests the diff from the provider and verifies the revision.

- **Diff** opens **All changes** from the merge base with the target branch to the reviewed head. Filter the file list by path, including the old path of a renamed file. For paginated provider results, the filter applies to the current page.
- **Commits** lists commits reachable from the source and absent from the target, including commits from merged branches. On GitVerse, if the target already contains a merged PR or local history is unavailable, Herdr reads the [request’s commit list](https://gitverse.ru/docs/developers/public-api/pull-and-issues_2/pulls/api-get-repos-pulls-commits) and verifies the revision. Click a row or choose a commit from the **Diff** dropdown to see its changes relative to its first parent.
- In **Discussion**, **View changes** on GitVerse and **View diff** on other providers compare the previous and next source commits of one update. A squash or rebase that preserves the file tree shows **No changes to display**. **Show all changes** returns to the full request.
- **Refresh** records distinct source revisions for all connected repositories. Bitbucket Server and Data Center also supply earlier updates from the activity feed. GitVerse uses push events from the [request timeline](https://gitverse.ru/docs/developers/public-api/pull-and-issues_2/general-methods/api-get-issues-index-timeline) when available. **Changes since review** compares a submitted GitVerse review’s commit with the current PR head. The two comparisons can differ after a force push. On hosts without push events, several pushes between refreshes can appear together.
- **Open in Files** and **Open in Changes** carry the selection into the editor. The PR section of **Changes** also has **Diff**, **Commits** and an **All changes** selector. Historical comparisons are read-only. Return to **All changes** for inline comments, pending reviews and editing, or use **Worktree** to edit the working copy. Choosing another comparison never checks out a commit or resets a branch.
- History uses the matching repository on the project machine. If an object is missing, try **Refresh**. For GitVerse, explicitly selecting a comparison can fetch missing commit IDs from the matching origin using the project machine’s Git credentials, without moving branches or recording a fetch head. For Bitbucket Server and Data Center an explicit comparison or commit list can also read the exact revisions through the configured API. Show an error when a revision is missing.

### Collect comments before publishing

1. In **File** or **Split**, choose **Start review** in the header or while writing your first line comment to queue it. Use **Add to review** for subsequent comments.
2. In the **Git reviews** request dialog, start or continue the review with general comments and replies. Standalone installs also support line comments in the dialog.
3. Choose **Finish review (N)** to preview, edit or remove queued comments. **Discard review** asks for confirmation if the queue contains comments.
4. Choose **Submit review (N)** to publish the comments. Use **Approve** or **Request changes** separately after submission.

Herdr keeps the queue in memory for this account, project and request revision. Restarting Herdr clears unsent comments.

GitHub receives inline comments in one [`COMMENT` review](https://docs.github.com/en/rest/pulls/reviews#create-a-review-for-a-pull-request). You can edit the GitHub review summary in the preview. It defaults to the number of inline comments. General comments and replies go separately. GitVerse, GitLab and Bitbucket receive one comment at a time from the same click. Submission stops at the first error and keeps only unconfirmed comments. Check the server before retrying to avoid duplicates.

If the server rejects an inline comment with HTTP 400 or 422, choose **Move to discussion** on that comment and submit again. This keeps the text and adds the file, line, side and short commit ID. Herdr never moves or resends a comment automatically.

### Run the app from a review

**Open in Files** and **Open in Changes** open a separate Herdr space for the request. The tab bar shows **PR #42** or **MR #42** across tabs. Hover over the number for the source branch, short commit ID and worktree path.

1. Herdr creates a separate Git worktree and a local branch from the request’s source commit. The branch name is `herdr/pr-<number>-<short-sha>-<id>` or `herdr/mr-<number>-<short-sha>-<id>` on GitLab. The short SHA identifies the initial commit. After a fast-forward, hover over the request number to see the updated commit. Your original branch, index and working files stay unchanged.
2. The new space starts with a terminal in that worktree. It runs on the project machine, including for SSH projects opened through a local folder. Choose **+ → Terminal** or press **Cmd+T** to open another shell.
3. Check the [copied .env and shared virtual environments](#use-a-development-env-file) and review the project’s scripts before running them. Start the app or tests yourself. The review tabs keep showing the saved commit even if you change files in the worktree.
4. Click **Edit** in the comparison or double-click a line in **File** to open the working file when available. Click **PR #42** or **MR #42** in the editor to return to the full comparison. In both Files and Changes, switch from the request number to **Worktree** for normal file operations and local commits. Project Search finds and replaces text in the working copy from either view. Herdr does not push the review branch.
5. To leave the review, select your original space in **Spaces**. The review space keeps its tabs, running processes, local branch and worktree. Stop any services you no longer need.

**Resume a review.** Select its space in **Spaces** or open the same revision again. The sidebar groups worktrees under their checkout when both spaces are open on the same machine. Local edits and commits stay in place. Use [Refresh](#refresh-all-connected-projects) to update a clean review worktree in the same folder.

**If the worktree is unavailable**, Herdr keeps the available diff open for reading in the original space without starting a review terminal. In the original space, **Local** in Files returns to your project tree. Hover over the request number for the reason preparation failed. If a commit is missing, use **Refresh**. Choose **+ → Terminal** or press **Cmd+T** to try preparing the worktree again. A fork’s branch may need a separate fetch on the project machine.

### Use a development .env file

**Code you run from a PR can read copied secrets and modify linked environments.** By default, new review worktrees get a private copy of the untracked root `.env` and symbolic links to existing `.venv` and `venv` directories. Installing packages there changes the original environment. Use development credentials only and keep the copy out of Git.

Go to [**Settings → Look → Worktree settings**](../spaces/RECIPE.md#worktree-settings). Clear **Copy** to disable copying or **Symbolic links** to disable linking. Clear both before opening untrusted requests. Click **Save**. Rules apply across the profile to new worktrees only.

| Control | What happens |
|---|---|
| **Files → Copy… → Copy once** | Copy an available root `.env` into this existing worktree without changing the rules. |
| **Worktree settings…** | Edit the rules for future worktrees. |
| **Edit .env** | Open the worktree copy from **Files**. Click **Save** or press **Cmd+S** in the dialog to save changes to the copy. |

On Linux and macOS, Herdr copies the file on the project machine with owner-only read and write permissions (`0600`). Copying skips tracked files and links and never overwrites an existing file. Only a private, untracked regular `.env` in the worktree can be edited.

Search skips symbolic links, the root `.env` and its temporary files even when searching ignored files. **Changes → Worktree** excludes these environment files from staging and blocks commits if they are already in the index. Terminal commands and other Git clients can still stage them. Check the staged files before committing outside Herdr.

### Refresh all connected projects

**Refresh** in Git reviews and the refresh icon beside **Review…** in Changes update **all known connected projects**. This can include repositories on other machines and providers. Workbench shows progress and keeps the job running if you close the dialog.

| What changes | What Herdr does |
|---|---|
| Git remotes | Reread remotes on the project machines, discard inactive missing local folders and fetch branches from connected origins. Linked worktrees share a fetch. Independent clones each get their own. |
| Requests | Update **Open** lists, discussions and available inline comments for repositories known from saved lists, active reviews and matching origins. Warn on failures, repeated pages or more than 150 pages per repository. In **Branches**, also reload the current branch page. |
| Archives | Load **Closed** and GitLab’s **Merged** on selection. Refresh still updates **Open** while you browse archives. It skips archived requests and their worktrees. |
| Review worktrees | After a successful fetch, check the revision. Fast-forward a clean review branch when the new source commit descends from the reviewed commit. Preserve the space, directory, branch name and setup files. |
| Review cache | For repositories with a space and a saved account, prepare full diffs for open requests in the background. Reuse unchanged patches. Read individual commits and earlier updates on demand. |

**Check the timestamps.** **Origin checked** records discovery. **Last fetch** appears after a successful fetch. **Never** means the first read has yet to succeed. **Saved list** shows the age of the last successful Open or branch page. Use local time in day.month.year and 24-hour format. Reopening it, even after a restart, makes no provider call. A failed refresh leaves the previous page and time visible.

**Check Git credentials on each project machine.** Fetch runs without prompts and needs a known SSH host for SSH remotes. It updates remote-tracking branches. The original branch, index and working files stay unchanged. Provider API calls use the account saved on this computer.

**If a worktree stays on the previous revision**, read the warning. Local edits, staged changes, local commits, a pending draft, another Git operation or rewritten history can block the update. Herdr also stops before overwriting an untracked or ignored file. Check local changes and drafts before retrying. Refresh never forces a reset or pushes a review branch.

On GitVerse.ru, Herdr checks [recent events](https://gitverse.ru/docs/developers/public-api/pull-and-issues_2/general-methods/api-get-issues-index-timeline) even for requests with no discussion. An approval can arrive without a new commit. Herdr reuses comments only when the timeline, decisions and metadata still agree. Missing or inconsistent data triggers a full read.

**Local review cache.** A complete refresh drops obsolete revisions and closed requests. The cache holds descriptions, the first discussion page, available published line comments and full diffs on this computer, including for SSH projects. **It is unencrypted and can contain private code.** Unsent drafts, working files and environment setup files stay out of it.

The compressed cache is limited to **256 MiB per repository** and **1 GiB in total**. Older patches can be evicted. Large or incomplete diffs can still load on demand. Clones and worktrees share one copy per saved account. Closing the last associated space clears the cache once Herdr can verify the space list. Disconnected SSH machines wait for reconnection. Saved lists and origin history are separate.

### Merge and manage branches

- **Merge** shows the source and target. Check both before confirming. GitHub, GitLab and Bitbucket use the server’s merge API. A queued merge may take time. Check its status on the site before retrying.
- On GitVerse, open the request in your browser to complete the merge and click **Refresh**. For an unprotected target in the same repository, **Merge via Git** can create a merge commit and push it directly using local SSH or HTTPS credentials.
- In **Branches**, type part of a name and press Enter or **Find**. Select a source to create a remote branch at the displayed commit or open a request against a different branch. Deletion requires the exact branch name and confirmation. Hide deletion for the default branch and any branch the server identifies as protected.

## Built from

### Install the mod

Read the active profile’s instructions and review the access below. Copy [`mods/gitverse`](mods/gitverse) directly into the profile’s `mods/` when the name is free. Merge **Cmd+Option+G** from [keys.json](keys.json) if available. Run `herdr-app check` on the installed folder. Open **Git reviews** from the palette or run `herdr-app do mod.open --name gitverse`. The dialog works on its own.

| Workbench feature | Mod or block |
|---|---|
| Review button and background jobs | In [code-files](../../layouts/code-files.json), keep `panel-tools` at 120 px. After `skillshare-toggle`, mount `git-reviews` at 40 px with `{"mod":"gitverse","props":{"rail":true}}`. Keep it mounted even when the button is absent. It handles the `gitverse.accounts` and `gitverse.exit_review` commands. |
| Account editor | Put hidden `git-accounts` between `panel` and `work-center` with `{"mod":"gitverse","props":{"accounts":true,"sidebar":true}}`. Give it a 340 px minimum. The `git_accounts` switch reveals it. |
| Review tabs and editor | Keep the [Editor package](../editor/RECIPE.md#built-from) and its `search-editor` listener mounted. `files-code` opens comparisons in Files and Changes. `code-tabs` shows the request number and opens review terminals. |
| Discussion media | Keep `markdown-editor/media.py` for images. For offline Mermaid previews, mount `markdown-editor` and the `files-code` listener. |
| Worktree setup | Install [`worktree-code`](../spaces/mods/worktree-code) from Spaces with its `setup.py` helper. It shares copy and link rules with **New worktree**. If the helper is missing, warn that automatic setup is unavailable and keep a usable review shell open. |

### Resolve repositories and compare revisions

- `rail.js` and `project.js` follow the focused terminal, document and mapped SSH folders. `origins.js` shares one `git config --local` read per machine and folder. Keep the last 128 results in `git-reviews.origins`, including empty results. Store machine, folder, timestamps and parsed remotes. Strip credentials. Resolve the first `origin` fetch URL against public sites and saved accounts. Hide the button on an ambiguous match.
- On **Refresh**, reread remotes and fetch `refs/heads/*` into `refs/remotes/origin/*` atomically, including force pushes. Skip tags, pruning, submodules and `FETCH_HEAD`. Ignore custom mappings and reject URL rewrites, custom remote helpers and project-specific credential helpers.
- `gitverse-diff.js` compares the merge base to the reviewed head for every provider. Use GitLab’s `diff_refs.base_sha` where available. If the GitVerse target tip is missing, the [comparison API](https://gitverse.ru/docs/developers/public-api/repositories/api-get-repos-compare-basehead) can supply the merge base. Disable lazy fetching, external diff programs and text conversion.
- `comparisons.js` reads up to 5,000 incoming commits with `git log`, checks IDs with `git rev-list` and uses `git diff-tree --root` for an initial commit. `updates.js` keeps up to 32 comparisons per request, 512 requests and 768 comparisons overall. Save only opaque request keys, commit IDs and timestamps in `git-reviews.versions`.
- `review-source.js` reads the tree and file text with `git ls-tree` and `git cat-file` on the project machine. Deleted files come from the merge base or the earlier commit for a historical comparison. Skip submodules and symlinks. These reads leave the checkout and index unchanged.

### Manage review spaces and drafts

- `workspace.js` shares sessions and comparisons between the dialog and editor. Match the machine, space, account and revision. Identify patches by review ID in tab props. `batch.js` holds queued comments in memory. Keep drafts out of saved pages, tabs and restored spaces.
- `review-mode.js` tracks the original view. The mounted activity bar runs background jobs. `review-worktree.js` runs Python 3 and Git on the project machine to create a linked worktree with its own branch, index and files. Before reuse, verify the repository, worktree and branch. Its tip must be the reviewed commit or a descendant. Start the first shell with the new space. For a fast-forward, verify the original branch and commit, check for local work and require a descendant commit.
- `review-restore.js` uses space IDs, project and worktree paths, repository, request number and revisions in `git-reviews.spaces`. Check the saved account and remote before reading the cached revision or rebuilding the diff from Git objects. Keep tokens, comments, drafts, patches and file contents out of this record.

### Keep credentials and cached data local

- `main.js` and `ui.js` use native GPUI inputs, lists and `cx.open_url`. `hosts.js` resolves sites and SSH aliases. `provider.js` and `review.js` recheck revisions before comments, reviews and merges. `api.js` calls the selected HTTPS API locally, including for SSH projects. The provider receives credentials, repository paths, review text, decisions and branch operations.
- `accounts.js` saves servers in `git-hosts.json`. Local Python 3 runs `credentials.py` to manage token files. The helper receives only file identifiers. Each plaintext token has mode `0600` in `git-hosts-private/` with mode `0700`. Keep tokens out of layouts, shared state and keys. A legacy `gitverse.token` is a read-only fallback for the public GitVerse connection.
- Keep up to eight additional request pages in memory. `snapshots.js` saves the latest Open or branch page for up to 16 repositories per saved account in `git-hosts-private/reviews.<slot>.json`, subject to a size limit. Keep titles, authors, branches, status, revisions and list settings. Omit descriptions, comments, diffs, drafts and tokens. Legacy connections keep pages in memory only.
- `review-cache.js` queues up to two repositories at a time. `cache-owners.js` checks spaces and worktrees. `cache-data.js` selects published fields. `cache-store.js` and local Python 3 in `cache_store.py` write owner-only `open.<slot>.*.json.gz` files atomically in `git-hosts-private/`. Each entry is limited to 24 MiB before compression. Removing or replacing a token retires its caches and saved pages.
- `review-media.js` runs the local Python 3 helper from the Editor package. Read regular image files up to 8 MiB from the reviewed commit with Git and Python 3 on the project machine, via `hc exec` over SSH. The commit must already be available. Web images use local HTTP or HTTPS without Git credentials. Mermaid requires local Node.js 20+ and the bundled library. Store previews, including draft media, in private temporary folders under `cache/markdown-editor/`. Remove them on close and clean up abandoned folders older than 24 hours on the next media preview.
- For GitVerse direct pushes, `merge.py` uses local Python 3 and Git 2.38+. Fetch both branches into a temporary bare repository, check the tips and create a two-parent commit with `git merge-tree` and `git commit-tree`. Verify the parents and push only to the reviewed base with an explicit lease. This needs a configured Git name and email, a known SSH host and key or saved HTTPS credentials. Leave the checkout and source branch untouched.

## Watch out

### Local and SSH projects

- Worktree preparation needs a matching Git remote, the reviewed commit, Python 3 and Git with `--no-lazy-fetch` on the project machine. It registers the worktree in the repository and writes the checkout under the configured `worktrees.directory` (default `~/.herdr/worktrees` on that machine). Choose a writable directory outside the project checkouts. Run `git worktree list` in the project to see the retained copies. Herdr never deletes them automatically.
- Preparation runs without a network fetch or project code. It skips hooks, checkout filters and submodule initialization. Projects using Git LFS or submodules may need additional setup. Check `git status` before running a reused worktree, which can include local changes.
- After a restart, select the review in **Spaces**. Herdr restores the association with the request and revision from local data without contacting the provider. SSH projects still need a connection to the project machine to read the Git objects. If the revision is unavailable, reopen the request in **Git reviews**. If it changed, refresh and select the line again before commenting.
- The tree needs the reviewed commit on the project machine. Herdr never fetches it automatically. For a missing folder, try **Refresh**, then **Retry** in the Files panel. Use **Split** to read an available patch. **File** supports UTF-8 text up to 2 million characters, 50,000 lines and 12,000 characters per line. A complete patch can supply a newly added or deleted file.
- Terminal commands can stage a copied `.env` even in review spaces. Check `git diff --cached --name-only` before committing outside Herdr.

### Accounts and provider limits

- For GitVerse, Changes checks the fallback file list against the PR’s file count and keeps both sides of a replacement. If the list disagrees with the PR, try **Refresh** and reopen the request. A fork’s source branch may be absent from `origin`. In that case, inspect it on GitVerse.
- Saved tokens require a local POSIX environment for ownership and permission checks. Keep them out of shared folders and backups you publish. Changing a provider, site, API root or login requires entering a token again. Removing a saved account deletes the local credential. Revoke tokens with the provider.
- The public GitVerse API accepts inline comments but cannot list them by file and line. Refresh reads discussion comments, reviews and push history. When a review includes code comments, click its count to open GitVerse. Herdr keeps confirmed inline comments you posted through the app and can save them at the next **Refresh** for that revision. Private GitVerse servers with a listing endpoint can also return published line comments.
- The [public GitVerse API](https://gitverse.ru/docs/developers/public-api/) exposes merge status. A direct push bypasses the website’s review flow and may leave the request open. Use the browser for forks, protected targets, squash, rebase and required checks.
- [GitHub branch search](https://docs.github.com/en/rest/branches/branches) filters the current page of up to 100 branches. Try the next page if it has no matches. A general reply mentions the author.
- This mod requires GitLab 19.7 or later for **Request changes** so it can select [draft notes](https://docs.gitlab.com/api/draft_notes/) safely. Finish pending draft reviews on GitLab first.
- On Bitbucket, the server enforces branch deletion restrictions. Review text and the reviewer decision can take separate requests. A posted comment can remain visible if the decision fails. [Bitbucket Cloud](https://developer.atlassian.com/cloud/bitbucket/rest/api-group-pullrequests/) can queue a merge.
- Refresh after a branch moves. The mod rechecks the tip before deletion, but some providers cannot make that check atomic. After a connection failure, check the server before retrying any write. Open the website for a binary file or a missing patch.

## Done when

Use a test repository and dummy environment values for these checks.

- Switch between a public project, a corporate SSH project and an unsupported `origin`. Check the button, repository and provider. Verify that the shortcut still opens the dialog for manual entry.
- Reopen a known test project and check that Git discovery stays idle. Change its remote and use **Refresh**. Verify that the button, `origin/*` and **Last fetch** update.
- Refresh from Git reviews and from Changes. Check a second repository and a request on a later page. Verify that Files and Changes show the same published counts and that comments expand and collapse under the right lines.
- With the commits available, reopen a saved request in Changes and verify that loading the diff makes no API call. Click **Edit**, make a change and check **Changes → Worktree**. Stage and commit on the local review branch. Click the request number in the editor and verify that **File** and **Split** still show the reviewed revision. Check that the original checkout and index stay unchanged. In a standalone install, verify the same request opens under **Diff**.
- Open a test request locally and over SSH. Verify that each new review space starts with one shell and `git rev-parse HEAD` matches the reviewed commit. Hover over the request number to check the revision. Select the original space in **Spaces** and check that the previous view returns. Reopen the same revision and check that the review tabs and shell remain. Advance the source branch and use **Refresh**. Verify that HEAD and the review diff update in the existing space and folder. Repeat with a local edit, draft or divergent history and verify that the worktree stays on its previous commit.
- Restart Herdr and resume the review from **Spaces** without a provider request. Test an unavailable worktree and check that the read-only diff remains in the original space without a new shell. Correct the problem and press **Cmd+T** to retry worktree preparation.
- In a trusted test project with dummy values, check that a new review worktree gets a private `.env` copy and links to existing virtual environments by default. Edit the copy and reopen the same revision. Verify that the edit remains and the source file is unchanged. Clear both lists and save. Open a different request in a new worktree and check **Files → Copy… → Copy once**. Verify that a tracked file or symlink blocks copying.
- Configure an account once and use it in a second space. Confirm that saving another account leaves the first intact and that tokens stay out of the layout and `git-hosts.json`.
- With Workbench Editor installed, open a discussion with code, a diagram, an image from the reviewed commit and a web image. Check that the web image waits for **Load image**.
- Check that line comments target the selected side of the diff and a confirmation submits one approval. Move the source branch and verify that approval of the previous revision stops.
- Queue a line comment and a reply, edit the preview and check that submission leaves the approval state unchanged. Simulate a failed second post and verify that only unconfirmed comments remain.
- Create a remote branch and a request, then check the merge result on the server. Verify that deletion requires the exact name and rejects a changed tip or default branch.
