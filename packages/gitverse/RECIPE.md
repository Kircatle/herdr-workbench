# Git reviews

Review pull requests on GitHub, GitVerse and Bitbucket or merge requests on GitLab. Read a diff, send a line comment and approve or request changes in Herdr. The same dialog lets you search and manage remote branches, open a request and merge it.

![A GitVerse pull request in Changes beside its side-by-side diff in the editor](preview.png)

## What you see

The left icon bar shows a pull request symbol and a two-letter provider mark below Skillshare when the active project’s `origin` matches a supported server. Hover for the provider, repository and last origin update. The 1180 px dialog uses 90% of the window height. A 284 px list on the left shows requests or branches. The main area shows discussion, a diff, incoming commits, merge options or branch details. Workbench opens reviews in **Files** or **Changes**. Standalone installs show the file list and diff in the dialog.

Use the current Herdr theme, 13 px text and the terminal font for code. Show deletions in red and additions in green. Mark the selected line with an accent dot. The optional account editor opens beside Files, initially 380 px wide.

## How it behaves

### Connect an account

1. In Workbench, turn on **Settings → Look → Git accounts** to show the editor. You can also choose **Git accounts** in the command palette, right-click the review button or choose **Accounts…** in the review dialog.
2. Select a provider. For a company server, enter its HTTPS site URL, including the installation path if applicable, such as `https://code.example.org/gitlab`. If the service uses a different API address, enter its complete HTTPS API root. For SSH clone URLs with a different hostname, enter the SSH alias and optional port, such as `code-work:7999`.
3. Check the addresses, enter a token with the permissions you need and click **Save account**. Save one account per site. It works across all spaces in this Herdr profile, including SSH projects.
4. Click the review button or press **Cmd+Option+G**. A recognized `origin` opens automatically with its saved credentials. If a token is missing, save it and open the repository. For an unknown host, use **Git reviews** in the palette or the shortcut and choose **Add server…**. To switch repositories, click **Change…**, select a remote or enter a repository path or clone URL.

| Provider | Site and login |
|---|---|
| GitHub | `https://github.com` uses `https://api.github.com`. For GitHub Enterprise Server the default API root is the site plus `/api/v3`. |
| GitLab | Use `https://gitlab.com` or a self-managed site. The default API root ends in `/api/v4`. Repository paths can include subgroups, such as `team/mobile/client`. |
| Bitbucket Cloud | Use `https://bitbucket.org` and `workspace/repository`. Enter your [Atlassian account email with an API token](https://support.atlassian.com/bitbucket-cloud/docs/using-api-tokens/). Leave the email blank for a bearer token. |
| Bitbucket Data Center | Enter the site URL, including its context path. The default API root ends in `/rest`. The user slug identifies the reviewer. HTTPS clone URLs can include `scm/` before the project key. |
| GitVerse | Use a [GitVerse token](https://gitverse.ru/docs/collaborative/authentification/tokens). The public site uses `https://api.gitverse.ru`. For a private installation, check the server’s API root with its administrator. |

### Refresh all connected projects

The dialog shows the last successful updates in local time as `DD.MM.YYYY HH:mm`. **Origin checked** records remote discovery. **Last fetch** appears after a successful fetch. **Never** means the first read has yet to succeed.

Click **Refresh** in Git reviews or the refresh icon beside **Review…** in Changes. Both update all known connected projects. Use this after a remote changes, a project machine reconnects or a new commit lands. The dialog stays interactive and shows the repository and request counts as the refresh progresses. You can switch requests or close the dialog while the other repositories finish. **Cmd+Option+G** opens Git reviews even if the button is missing.

1. Herdr drops cached local folders that no longer exist unless they are active or linked to a review. It rereads Git remotes and fetches branches from connected `origin` remotes on the project machines. Linked worktrees share one fetch. Independent clones each get their own fetch.
2. While Git fetches, Herdr starts reading request lists for known repositories. It checks open requests, their discussions and inline comments. In **Branches**, it also reloads the current branch page. Herdr warns if the provider fails, repeats a page or returns more than 150 pages of open requests for one repository.
3. After a successful fetch, Herdr checks whether the new request commit descends from the reviewed commit. If the review worktree is clean and its branch can fast-forward, Herdr updates it in place. The space, folder and branch name stay the same. Copy and link rules do not run again.

Click **Closed** or GitLab’s **Merged** to load that list. Select a row to load its discussion. **Refresh** updates **Open** even while you are browsing an archive. It skips archived requests, including those with a review worktree.

During the same session, Herdr checks [recent events](https://gitverse.ru/docs/developers/public-api/pull-and-issues_2/general-methods/api-get-issues-index-timeline) for requests with no discussion. Matching commit IDs alone cannot rule out a new approval. For active discussions, Herdr checks the timeline and review decisions and reuses comments only when their content and metadata still match. Missing or inconsistent data triggers a full read.

**If a worktree stays on the previous revision**, check the warning. Local edits, staged changes, local commits, a pending draft, another Git operation or rewritten history can block the update. Herdr also stops if an incoming change would overwrite an untracked or ignored file. Review your changes and drafts before retrying. Refresh never forces a reset or pushes a review branch.

Herdr discovers remotes once for a new combination of machine and folder. It remembers the last 128 results across launches, including folders with no remote. Switching tabs or changing accounts reuses those addresses. A failed read or fetch preserves the last successful result.

**Git credentials.** Configure Git on each project machine, including SSH hosts. Fetch runs without prompts and needs a known SSH host for SSH remotes. It updates `origin/*` and leaves the original branch, index and working files alone. Only the separate review checkout can fast-forward. Herdr uses the token in **Git accounts** for API calls from the local app.

Git reviews loads a page from the provider on the first visit. Reopening the same repository uses its last saved **Open** or branch page, including the selection and timestamp. **Saved list** shows the age of the page beside **Refresh**. No automatic refresh runs on opening, even after a restart. If a refresh fails, the old list and timestamp stay visible.

**Local review cache.** With a saved account, **Refresh** prepares full diffs for all open requests in repositories with a space, even from **Closed**, **Branches** or **Changes**. Preparation continues in the background after the list appears. Herdr reads available commits on the project machine and can request missing patches from the provider. Repeated refreshes reuse patches for the same source and target revisions while checking for new discussion activity. Individual commits and earlier updates load on demand.

Herdr saves descriptions, the first discussion page, available published line comments and full diffs in compressed files under `git-hosts-private/` on this computer, including for SSH projects. **This cache is unencrypted.** It can contain private code or sensitive text included in a request. Unsent drafts, working files and environment setup files stay out of the cache. Opening a saved request uses the available data without a provider call. If a discussion is missing, click **Load discussion**.

The compressed cache is limited to **256 MiB per repository** and **1 GiB in total**. Older patches can be evicted. Very large or incomplete diffs can still load through the usual review commands. A complete refresh drops obsolete revisions and closed requests from this cache. A repository keeps one copy per saved account across clones and worktrees. Closing the last associated space clears the cache once Herdr can verify the space list. Disconnected SSH machines wait for reconnection. The small last-page snapshot and origin history are separate.

### Compare commits and updates

While you read **Discussion** in a local project, Herdr can prepare the full diff and the most recent update using commits already on this computer. This background step skips SSH projects and never fetches commits or calls the provider. You can switch requests while a diff loads.

The dialog and editor share a bounded in-memory cache of recent comparisons. Reopening a comparison for the same revisions can reuse it until the cache fills or Herdr reloads. Reviews on another machine, in another space or under another account have separate entries.

- **Diff** opens **All changes** from the merge base with the target branch to the reviewed head. Filter the file list by path, including the old path of a renamed file. For paginated provider results, the filter applies to the current page.
- **Commits** lists commits reachable from the source and absent from the target, including commits from merged branches. If the target already contains a merged GitVerse PR or the local history is unavailable, Herdr reads the [request’s commit list](https://gitverse.ru/docs/developers/public-api/pull-and-issues_2/pulls/api-get-repos-pulls-commits) and verifies the revision. Click a row or choose a commit from the **Diff** dropdown to see its changes relative to its first parent.
- In **Discussion**, **View changes** on GitVerse and **View diff** on other providers compare the previous and next source commits of one update. A squash or rebase that preserves the file tree shows **No changes to display**. **Show all changes** returns to the full request.
- **Refresh** records distinct source revisions for all connected repositories. Bitbucket Server and Data Center also supply earlier updates from the activity feed. GitVerse uses push events from the [request timeline](https://gitverse.ru/docs/developers/public-api/pull-and-issues_2/general-methods/api-get-issues-index-timeline) when available. **Changes since review** compares a submitted GitVerse review’s commit with the current PR head. The two comparisons can differ after a force push. On hosts without push events, several pushes between refreshes can appear together.
- **Open in Files** and **Open in Changes** carry the selection into the editor. The PR section of **Changes** also has **Diff**, **Commits** and an **All changes** selector. Historical comparisons are read-only. Return to **All changes** for inline comments, pending reviews and editing, or use **Worktree** to edit the working copy. Choosing another comparison never checks out a commit or resets a branch.
- History uses the matching repository on the project machine. If an object is missing, try **Refresh**. For GitVerse, explicitly selecting a comparison can fetch missing commit IDs from the matching origin on the project machine. This uses its Git credentials, without moving branches or writing `FETCH_HEAD`. For Bitbucket Server and Data Center an explicit comparison or commit list can also read the exact revisions through the configured API. A missing version produces an error rather than an empty diff.

### Review in Workbench

**Discussion** separates the request description from comments and reviews. Both sections and the **Finish review** preview render Markdown, including tables, checklists and links. Add a language such as `python` after the opening code fence for syntax highlighting. Use **Copy** to copy a block or scroll sideways to read long lines. Editing a draft shows its Markdown source.

With the Workbench Editor installed, a fenced `mermaid` or `mmd` block renders locally using Python 3, Node.js 20+ and the bundled Mermaid library. **Source** shows the code. After eight diagrams, click **Render diagram** for additional previews. If a diagram cannot render, Herdr shows the error and the original code. Comments beside code in **Files** and **Changes** use a compact format. Click **View media** to open the full comment or reply.

Markdown images and HTML `<img src="…">` tags support PNG, JPEG, GIF, WebP and SVG up to 8 MiB. Other HTML stays disabled. Relative paths point to regular files at the request's head commit, starting at the repository root. Python 3 reads them with Git on the project machine, through `hc exec` for SSH projects. The commit must already be there. Herdr also accepts small embedded base64 images. It loads up to eight local images automatically and offers **Load image** for the rest.

Web images always require **Load image**. The button names the site. The local helper makes the HTTP or HTTPS request without Git account credentials. Use **Open request** if an attachment requires a browser login or the provider omitted its address. Only HTTP and HTTPS links open in the browser.

Preview files, including rendered draft media, use a private temporary folder under `cache/markdown-editor/` in the local profile. These files are separate from the compressed review cache. Herdr removes the folder when the preview closes. After an interrupted session, opening another media preview cleans up folders more than 24 hours old.

Selecting a request shows its summary immediately. On a freshly loaded page, the discussion and any missing details load in the background. Herdr keeps up to eight other pages in memory, including each page’s selection and loaded discussions. Switching back to **Open**, **Closed** or GitLab’s **Merged** reuses that page. A first visit can take longer. The current page stays usable while the new one loads. The timestamp shows when Herdr fetched that page.

Reopening a saved **Open** list works offline. During **Refresh**, Herdr waits for the current **Open** list before reading discussions. On GitVerse.ru it checks the revision, status, update time and comment counts to reuse unchanged discussions. Even a request with no comments gets a fresh timeline check for review activity.

1. Choose **Open** or **Closed**. GitLab also has **Merged**. Select a request and choose **Open in Files** for the reviewed tree. It shows file status, includes removed files and highlights the selection. **Open in Changes** lists changed files and opens a side-by-side diff.
2. Select a changed file in the review tree. **File** shows additions and deletions among the unchanged lines of the full file. Switch to **Split** to compare both sides. Press **F7** for the next change or **Shift+F7** for the previous one.
3. In **File**, click any line, including lines outside the diff or in unchanged files. In **Split**, click the left side for the old version or the right side for the new version. Check the path and line number. **Send comment** verifies the revision and tries to attach the comment to the selected line. Local edits do not change the target.
4. Click **Review…** in the comparison tab or Changes to read the discussion, reply, approve, request changes or merge. **Approve** and **Request changes** ask for confirmation. Describe the requested changes in the message field.

**Read inline discussions.** Use [**Refresh**](#refresh-all-connected-projects) to load published line comments and replies. The request list shows the total for each PR. Files and Changes show a speech bubble and count beside each file with comments. In **File** or **Split**, click the count in the comparison header to jump to the next comment. Herdr switches to **File** for comments outside the diff. Click a comment or reply to collapse or expand it.

Some servers restrict inline comments to the diff. If the server rejects the comment with HTTP 400 or 422, Herdr keeps your draft. Choose **Post in discussion** to publish it as a general comment with `file:line`, the old or new side and the short SHA of the reviewed head. Herdr never reposts automatically. If a network error leaves delivery uncertain, this option stays hidden. Check the discussion before retrying.

For all supported providers, both views compare the saved commits on the project machine when the repository matches a project remote. With the required Git objects available, the diff needs no API request or fetch. If Herdr cannot build the comparison, it requests the diff from the provider and verifies the revision. Before posting any comment or reply, submitting a review or merging, Herdr checks the source and target revisions with the provider.

Standalone Git reviews provides **Diff** in the dialog. Full diffs, individual commits and updates use the same syntax highlighting as Files. The file extension selects the language. Very long or densely tokenized lines fall back to plain text.

Long lines stay on one row. Swipe sideways on the code, hold **Shift** while scrolling, or drag the scrollbar at the bottom of the diff. Vertical swipes keep the code at its horizontal position. Line numbers and change markers stay on the left. Click a diff line or its number and choose **Send line comment** to publish. The **×** beside the target returns to a general comment.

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

Before opening an untrusted request, check [Worktree settings](../spaces/RECIPE.md#worktree-settings). Clear **Copy** and **Symbolic links** and click **Save** to disable both. Rules apply across the profile to new worktrees only.

| Control | What happens |
|---|---|
| **Files → Copy… → Copy once** | Copy an available root `.env` into this existing worktree without changing the rules. |
| **Worktree settings…** | Edit the rules for future worktrees. |
| **Edit .env** | Open the worktree copy from **Files**. Click **Save** or press **Cmd+S** in the dialog to save changes to the copy. |

On Linux and macOS, Herdr copies the file on the project machine with owner-only read and write permissions (`0600`). Copying skips tracked files and links and never overwrites an existing file. Only a private, untracked regular `.env` in the worktree can be edited.

Search skips symbolic links, the root `.env` and its temporary files even when searching ignored files. **Changes → Worktree** excludes these environment files from staging and blocks commits if they are already in the index. Terminal commands and other Git clients can still stage them. Check `git diff --cached --name-only` before committing outside Herdr.

### Merge and manage branches

- **Merge** shows the source and target. Check both before confirming. GitHub, GitLab and Bitbucket use the server’s merge API. A queued merge may take time. Check its status on the site before retrying.
- On GitVerse, open the request in your browser to complete the merge and click **Refresh**. For an unprotected target in the same repository, **Merge via Git** can create a merge commit and push it directly using local SSH or HTTPS credentials.
- In **Branches**, type part of a name and press Enter or **Find**. Select a source to create a remote branch at the displayed commit or open a request against a different branch. Deletion requires the exact branch name and confirmation. Hide deletion for the default branch and any branch the server identifies as protected.

## Built from

Copy `mods/gitverse` into the profile’s `mods/`, merge the free shortcut from `keys.json` and run `herdr-app check` on the installed folder. Keep the mod ID `gitverse` for existing bindings. The **Git reviews** palette item and `herdr-app do mod.open --name gitverse` work independently of Workbench.

For review worktrees, also install [`worktree-code`](../spaces/mods/worktree-code) from the Spaces package. `review-worktree.js` uses its `setup.py` helper and the same copy and link rules as **New worktree**.

- In `code-files`, keep `panel-tools` at 120 px with `{"rail":"panels"}` for `code-tabs`. Insert a separate 40 px `git-reviews` block after `skillshare-toggle`, with content `{"mod":"gitverse","props":{"rail":true}}`. Keep the block mounted even when the button is absent. It receives `gitverse.accounts` for the **Git accounts** palette command.
- Put the hidden `git-accounts` block between `panel` and `work-center`, with content `{"mod":"gitverse","props":{"accounts":true,"sidebar":true}}`. Give it a 340 px minimum width. The `git_accounts` layout switch reveals it. Keep credentials out of layout props, shared state and key bindings.
- `rail.js` and `project.js` follow the focused terminal, editor document and mapped SSH folders. `origins.js` shares one `git config --local` read on the project machine between the button and dialog. Store the machine, folder, time and parsed remote names, hosts, protocols and paths in `git-reviews.origins`. Discard embedded credentials. Match the first fetch URL for `origin` against public sites and saved accounts. Hide the button when no account matches unambiguously.
- On **Refresh**, `origins.js` checks the configured origins on their project machines and shares a fetch across linked worktrees. `project.js` fetches `refs/heads/*` into `refs/remotes/origin/*` atomically, including force-pushed updates. It skips tags, pruning, submodules and `FETCH_HEAD`. It ignores custom fetch mappings and rejects URL rewrites, custom remote helpers and project-specific credential helpers.
- `workspace.js` connects the review button and dialog to the [Workbench Editor](../editor/RECIPE.md#built-from). Keep its `search-editor` block mounted so it can open comparisons. Keep active sessions and drafts by revision in memory. Use a review ID in tab props to find the corresponding patches.
- `batch.js` shares the pending review between the editor and the request dialog. Keep queued comments out of saved lists, tab props and restored spaces.
- `review-mode.js` tracks the original space and view and associates the review space with the request and revision. The mounted rail owns the background work. `review-worktree.js` runs Python 3 and Git on the project machine to create a local branch and linked worktree with its own index and files. Before reuse, verify the repository, worktree and branch. Its tip must be the reviewed commit or a descendant. Start the first shell when creating the space. For a fast-forward, verify the original branch and reviewed commit, check for local work and require a descendant commit. Keep the existing directory and branch name.
- `review-restore.js` uses the space IDs, project and worktree paths, repository, request number and revisions saved in `git-reviews.spaces`. Check the saved account and remote before reading the exact cached revision or rebuilding the diff from Git objects on the project machine. Keep tokens, comments, drafts, patches and file contents out of this record.
- `snapshots.js` stores the latest Open or branch page for up to 16 repositories per saved account in `git-hosts-private/reviews.<slot>.json`, bounded by file size. This local file contains titles, authors, branch names, status, revisions and list settings. Descriptions, comments, diffs, drafts and tokens stay out of the snapshot. Removing or replacing the account token removes its saved pages. A legacy `gitverse.token` connection keeps pages in memory only.
- `review-cache.js` queues up to two repositories at a time. `cache-owners.js` checks live spaces and linked worktrees. `cache-data.js` selects published fields. `cache-store.js` and local Python 3 in `cache_store.py` write owner-only `open.<slot>.*.json.gz` files atomically. Each entry is limited to 24 MiB before compression. Removing or replacing the token retires the cache for its slot.
- `gitverse-diff.js` compares the merge base with the reviewed head for all providers. It uses GitLab’s `diff_refs.base_sha` when available. If the GitVerse target tip is missing, the [comparison API](https://gitverse.ru/docs/developers/public-api/repositories/api-get-repos-compare-basehead) can supply the merge base. Git runs with lazy fetching, external diff programs and text conversion disabled. Reading the diff leaves the checkout, index and remote refs untouched.
- `comparisons.js` reads up to 5,000 incoming commits with `git log` and checks the exact Git IDs with `git rev-list`. A commit with no parent uses `git diff-tree --root`. `updates.js` keeps up to 32 recent comparisons per request, bounded to 512 requests and 768 comparisons in total. The shared value `git-reviews.versions` contains opaque request keys, commit IDs and timestamps. Authors, messages, file contents and tokens stay out of that value.
- `review-source.js` uses `git ls-tree` and `git cat-file` on the project machine for the reviewed tree and the full text in the review diff. Deleted files come from the merge base for the full PR or the old commit for a historical comparison. These reads skip submodules, never follow symlinks and leave the working files and index untouched.
- `main.js` and `ui.js` use native GPUI inputs, lists and `cx.open_url`. `hosts.js` resolves server paths and SSH aliases. `provider.js` and `review.js` recheck revisions before comments, reviews and merges. `api.js` calls the selected HTTPS API locally, including for SSH projects. The API receives credentials, repository paths, review text, decisions and branch operations.
- `accounts.js` saves server settings in `git-hosts.json` under the local Herdr profile. `credentials.py` uses local Python 3 to allocate, check and remove private token files. Each plain text file has mode `0600` in `git-hosts-private/` with mode `0700`. Herdr reads and writes the secrets locally. The helper receives file identifiers only. The existing `gitverse.token` is a read-only fallback for the default public GitVerse connection.
- For GitVerse direct pushes, `merge.py` uses local Python 3 and Git 2.38+. Fetch both branches into a temporary bare repository, check the tips and create a two-parent commit with `git merge-tree` and `git commit-tree`. Verify the parents and push only to the reviewed base with an explicit lease. This needs a configured Git name and email, a known SSH host and key or saved HTTPS credentials. Leave the checkout and source branch untouched.

## Watch out

- Worktree preparation needs a matching Git remote, the reviewed commit, Python 3 and Git with `--no-lazy-fetch` on the project machine. It registers the worktree in the repository and writes the checkout under the configured `worktrees.directory` (default `~/.herdr/worktrees` on that machine). Choose a writable directory outside the project checkouts. Run `git worktree list` in the project to see the retained copies. Herdr never deletes them automatically.
- Preparation runs without a network fetch or project code. It skips hooks, checkout filters and submodule initialization. Projects using Git LFS or submodules may need additional setup. Check `git status` before running a reused worktree, which can include local changes.
- After a restart, select the review in **Spaces**. Herdr restores the association with the request and revision from local data without contacting the provider. SSH projects still need a connection to the project machine to read the Git objects. If the revision is unavailable, reopen the request in **Git reviews**. If it changed, refresh and select the line again before commenting.
- The tree needs the reviewed commit on the project machine. Herdr never fetches it automatically. For a missing folder, try **Refresh**, then **Retry** in the Files panel. Use **Split** to read an available patch. **File** supports UTF-8 text up to 2 million characters, 50,000 lines and 12,000 characters per line. A complete patch can supply a newly added or deleted file.
- For GitVerse, Changes checks the fallback file list against the PR’s file count and keeps both sides of a replacement. If the list disagrees with the PR, try **Refresh** and reopen the request. A fork’s source branch may be absent from `origin`. In that case, inspect it on GitVerse.
- Saved tokens require a local POSIX environment for ownership and permission checks. Keep them out of shared folders and backups you publish. Changing a provider, site, API root or login requires entering a token again. Removing a saved account deletes the local credential. Revoke tokens with the provider.
- The public GitVerse API accepts inline comments but cannot list them by file and line. Refresh reads discussion comments, reviews and push history. When a review includes code comments, click its count to open GitVerse. Herdr keeps confirmed inline comments you posted through the app and can save them at the next **Refresh** for that revision. Private GitVerse servers with a listing endpoint can also return published line comments.
- The [public GitVerse API](https://gitverse.ru/docs/developers/public-api/) exposes merge status. A direct push bypasses the website’s review flow and may leave the request open. Use the browser for forks, protected targets, squash, rebase and required checks.
- [GitHub branch search](https://docs.github.com/en/rest/branches/branches) filters the current page of up to 100 branches. Try the next page if it has no matches. A general reply mentions the author.
- This mod requires GitLab 19.7 or later for **Request changes** so it can select [draft notes](https://docs.gitlab.com/api/draft_notes/) safely. Finish pending draft reviews on GitLab first.
- On Bitbucket, the server enforces branch deletion restrictions. Review text and the reviewer decision can take separate requests. A posted comment can remain visible if the decision fails. [Bitbucket Cloud](https://developer.atlassian.com/cloud/bitbucket/rest/api-group-pullrequests/) can queue a merge.
- Refresh after a branch moves. The mod rechecks the tip before deletion, but some providers cannot make that check atomic. After a connection failure, check the server before retrying any write. Open the website for a binary file or a missing patch.

## Done when

- Switch between a public project, a corporate SSH project and an unsupported `origin`. Check the button, repository and provider. Verify that the shortcut still opens the dialog for manual entry.
- Reopen a known test project and check that Git discovery stays idle. Change its remote and use **Refresh**. Verify that the button, `origin/*` and **Last fetch** update.
- Refresh from Git reviews and from Changes. Check a second repository and a request on a later page. Verify that Files and Changes show the same published counts and that comments expand and collapse under the right lines.
- With the commits available, reopen a saved request in Changes and verify that loading the diff makes no API call. Click **Edit**, make a change and check **Changes → Worktree**. Stage and commit on the local review branch. Click the request number in the editor and verify that **File** and **Split** still show the reviewed revision. Check that the original checkout and index stay unchanged. In a standalone install, verify the same request opens under **Diff**.
- Open a test request locally and over SSH. Verify that each new review space starts with one shell and `git rev-parse HEAD` matches the reviewed commit. Hover over the request number to check the revision. Select the original space in **Spaces** and check that the previous view returns. Reopen the same revision and check that the review tabs and shell remain. Advance the source branch and use **Refresh**. Verify that HEAD and the review diff update in the existing space and folder. Repeat with a local edit, draft or divergent history and verify that the worktree stays on its previous commit.
- Restart Herdr and resume the review from **Spaces** without a provider request. Test an unavailable worktree and check that the read-only diff remains in the original space without a new shell. Correct the problem and press **Cmd+T** to retry worktree preparation.
- In a trusted test project with dummy values, check that a new review worktree gets a private `.env` copy and links to existing virtual environments by default. Edit the copy and reopen the same revision. Verify that the edit remains and the source file is unchanged. Clear both lists and save. Open a different request in a new worktree and check **Files → Copy… → Copy once**. Verify that a tracked file or symlink blocks copying.
- Configure an account once and use it in a second space. Confirm that saving another account leaves the first intact and that tokens stay out of the layout and `git-hosts.json`.
- In a test repository, check that line comments target the selected side of the diff and a confirmation submits one approval. Move the source branch and verify that approval of the previous revision stops.
- Queue a line comment and a reply, edit the preview and check that submission leaves the approval state unchanged. Simulate a failed second post and verify that only unconfirmed comments remain.
- Create a remote branch and a request, then check the merge result on the server. Verify that deletion requires the exact name and rejects a changed tip or default branch.
