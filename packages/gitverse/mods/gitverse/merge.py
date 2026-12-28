"""Create and push a reviewed merge without touching the user's checkout."""

import os
import re
import subprocess
import sys
import tempfile


class MergeError(Exception):
    pass


def server(value):
    match = re.fullmatch(r"([a-z0-9_][a-z0-9._-]*|\[[0-9a-f:]+\])(?::([1-9]\d{0,4}))?",
                         value, re.ASCII | re.IGNORECASE)
    if not match or (match[2] and int(match[2]) > 65535):
        raise MergeError("Invalid GitVerse server or port.")
    return match[1].lower(), match[2]


def valid_part(name):
    return re.fullmatch(r"[\w~.-]+", name) and name.strip(".")


def remote_url(owner, repo, transport, site="https://gitverse.ru", ssh=""):
    if not all(valid_part(name) for name in (owner, repo)):
        raise MergeError("Invalid GitVerse repository.")
    if not site.startswith("https://"):
        raise MergeError("Invalid GitVerse HTTPS site.")
    domain, *prefix = site[8:].rstrip("/").split("/")
    host, _ = server(domain)
    if not all(valid_part(part) for part in prefix):
        raise MergeError("Invalid GitVerse site path.")
    # Only HTTPS uses the web site's port and installation prefix.
    ssh_host, ssh_port = server(ssh or host)
    path = f"{owner}/{repo}.git"
    if transport == "https":
        return site.rstrip("/") + "/" + path
    if transport == "ssh":
        if ssh_port:
            return f"ssh://git@{ssh_host}:{ssh_port}/{path}"
        return f"git@{ssh_host}:{path}"
    raise MergeError("Choose SSH or HTTPS for GitVerse.")


def merge(owner, repo, number, base, base_sha, head, head_sha, transport, site="https://gitverse.ru", ssh=""):
    url = remote_url(owner, repo, transport, site, ssh)
    if (not re.fullmatch(r"[1-9][0-9]*", number) or base == head or len(base_sha) != len(head_sha)
            or not all(re.fullmatch(r"(?:[a-f0-9]{40}|[a-f0-9]{64})", sha)
                       for sha in (base_sha, head_sha))):
        raise MergeError("Invalid pull request, branches or commit IDs.")

    # Never inherit a checkout's GIT_DIR, index, object store or config overrides.
    env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")
           and k != "GITVERSE_TOKEN"}
    env.update(GIT_TERMINAL_PROMPT="0", GCM_INTERACTIVE="never", GIT_ASKPASS="false",
               GIT_ALLOW_PROTOCOL=os.environ.get("GIT_ALLOW_PROTOCOL", transport),
               GIT_SSH_COMMAND="ssh -o BatchMode=yes -o StrictHostKeyChecking=yes")
    with tempfile.TemporaryDirectory(prefix="herdr-gitverse-") as directory:
        def git(*args, error="Git failed. Check the local Git installation."):
            # No external merge drivers from user config for untrusted .gitattributes.
            options = env
            if args[0] == "merge-tree":
                options = dict(env, GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=os.devnull)
            result = subprocess.run(
                ["git", "-c", "core.hooksPath=" + os.devnull, "-c", "http.followRedirects=false",
                 "-c", "gc.auto=0", *args], cwd=directory, env=options, stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=120)
            if result.returncode:
                # Git diagnostics can contain credential helper output and private URLs.
                raise MergeError(error)
            return result.stdout.decode("utf-8", errors="replace").rstrip("\n")

        fmt = "sha1" if len(base_sha) == 40 else "sha256"
        git("init", "--bare", "--template=", "--object-format=" + fmt)
        for name in (base, head):
            if name.startswith("-") or name == "HEAD":
                raise MergeError("Invalid branch name.")
            git("check-ref-format", "refs/heads/" + name, error="Invalid branch name.")

        # Refuse URL rewrites (including a different push destination).
        git("remote", "add", "origin", url)
        if (git("remote", "get-url", "--all", "origin") != url or
                git("remote", "get-url", "--push", "--all", "origin") != url):
            raise MergeError("Git rewrites the GitVerse URL. Check your Git configuration.")

        target, source = "refs/heads/" + base, "refs/heads/" + head
        git("fetch", "--no-tags", "--no-recurse-submodules", "origin",
            target + ":refs/review/base", source + ":refs/review/head",
            error="Fetch failed. Check both branches and local Git credentials for GitVerse.")
        stale = "A branch changed. Refresh the pull request and review the new commits."
        if git("rev-parse", "refs/review/base", "refs/review/head").splitlines() != [base_sha, head_sha]:
            raise MergeError(stale)
        if git("merge-base", base_sha, head_sha, error="No common merge base.") == head_sha:
            raise MergeError("The target already contains the reviewed commit.")

        tree = git("merge-tree", "--write-tree", base_sha, head_sha,
                   error="Merge failed. Check for conflicts and use Git 2.38 or newer.")
        commit = git("commit-tree", tree, "-p", base_sha, "-p", head_sha,
                     "-m", f"Merge pull request #{number} from {owner}/{head}",
                     error="Cannot create merge commit. Check your global Git name and email.")
        if git("rev-list", "--parents", "-1", commit).split() != [commit, base_sha, head_sha]:
            raise MergeError("Could not verify the merge parents.")

        # Only push a direct descendant of the reviewed target. The explicit lease
        # also rejects a target reset or deletion between our fetch and push.
        if git("ls-remote", "--refs", "origin", source, error=stale) != head_sha + "\t" + source:
            raise MergeError(stale)
        git("push", "--no-follow-tags", "--recurse-submodules=no",
            "--force-with-lease=" + target + ":" + base_sha, "origin", commit + ":" + target,
            error="Push failed. Refresh the target and check Git credentials and branch rules.")
        return commit


if __name__ == "__main__":
    if len(sys.argv) not in (9, 10, 11):
        sys.exit("Invalid merge arguments.")
    try:
        print(merge(*sys.argv[1:]))
    except MergeError as error:
        sys.exit(str(error))
    except (OSError, subprocess.TimeoutExpired):
        sys.exit("Git could not finish. Check GitVerse before retrying the merge.")
