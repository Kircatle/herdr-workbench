// Executed where Skillshare is running, including remote Herdr machines. The Git
// root must be the skills source itself, never an enclosing workspace.
const REPOSITORY = `
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES GIT_PREFIX GIT_NAMESPACE
export GIT_TERMINAL_PROMPT=0 GIT_OPTIONAL_LOCKS=0 LC_ALL=C
is_source() {
  { [ -d .git ] || [ -f .git ]; } &&
    [ "$(git rev-parse --is-inside-work-tree 2>/dev/null)" = true ] &&
    [ -z "$(git rev-parse --show-prefix)" ]
}
destination() {
  ref=$(git symbolic-ref -q HEAD) || return 1
  remote=$(git for-each-ref --format='%(upstream:remotename)' "$ref") || return 1
  dest=$(git for-each-ref --format='%(upstream:remoteref)' "$ref") || return 1
  case "$remote" in ''|.|-*|*'\n'*) return 1;; esac
  case "$dest" in refs/heads/*) ;; *) return 1;; esac
  url=$(git remote get-url --push --all "$remote" 2>/dev/null) || return 1
  case "$url" in ''|*'\n'*) return 1;; esac
  upstream=$(git rev-parse --verify '@{upstream}' 2>/dev/null) || return 1
  [ "$(git config --bool --get "remote.$remote.mirror")" != true ]
}
`;

// Only a display name crosses the process boundary. Strip HTTPS credentials,
// SSH hosts, query strings and local parent directories before printing it.
export const SOURCE_STATUS = REPOSITORY + `
cd "$1" 2>/dev/null && is_source || { echo norepo; exit 0; }
printf 'top %s\\n' "$(git rev-parse --show-toplevel)"
if destination; then
  if [ "$2" = fetch ]; then git fetch -q -- "$remote" 2>/dev/null || echo fetch-failed; fi
  slug=$(printf '%s\\n' "$url" | sed -E 's/[?#].*$//; s|^[a-zA-Z0-9+.-]+://[^/]*/?||; s|^[^/]*:||; s|/$||; s|[.]git$||; s|^.*/([^/]+/[^/]+)$|\\1|')
  case "$slug" in ''|*@*|*:*|*' '*) slug=$remote;; esac
  printf 'remote-branch %s\\n' "\${dest#refs/heads/}"
  printf 'auto %s\\n' "$slug"
fi
git status --porcelain=v1 --branch --untracked-files=all
`;

export function changesSource(args) {
  return (args.includes("-g") || args.includes("-p")) && !args.includes("--dry-run") && !args.includes("-n")
    && ["install", "update", "uninstall", "enable", "disable", "sync", "move", "new", "link", "unlink", "collect", "restore", "trash"].includes(args[0])
    && !(["update", "uninstall", "sync"].includes(args[0]) && ["agents", "plugins"].includes(args[1]))
    && !(args.includes("--kind") && args[args.indexOf("--kind") + 1] === "agent");
}

// START_SCRIPT passes cwd, the source reported by 'status', then the original
// argv. Keep the mutation and publication in ONE detached process. An overlay
// can disappear while installing; the view's JS cannot finish a dropped job.
// Do not pipe Git output through the CLI JSON stream.
export const AUTO_PUSH = `
cwd=$1; src=$2; shift 2
if [ -n "$cwd" ]; then cd "$cwd" || exit 1; else cd || exit 1; fi
d=$HERDR_JOB_DIR
unset HERDR_JOB_DIR
warn() { printf '%s\\n' "$1" >"$d/git-warning"; }
` + REPOSITORY + `
# Use Git's quoted path records throughout, including pathspec-from-file.
# Sorting them as whole lines handles tabs, newlines and spaces in filenames.
changed() {
  git -c core.quotePath=false ls-files --modified --others --exclude-standard >"$d/tree" &&
  git -c core.quotePath=false diff --cached --name-only --no-renames >"$d/index" &&
  sort -u "$d/tree" "$d/index" >"$1"
}
snapshot() (
  cd "$src" && is_source && destination || exit 1
  gitdir=$(git rev-parse --absolute-git-dir) || exit 1
  for state in MERGE_HEAD CHERRY_PICK_HEAD REVERT_HEAD rebase-apply rebase-merge sequencer; do
    [ ! -e "$gitdir/$state" ] || exit 1
  done
  [ -z "$(git ls-files -u)" ] || exit 1
  printf '%s\\n' "$ref" "$remote" "$dest" "$url" "$(git rev-parse HEAD)" | git hash-object --stdin
)
publish() (
  cd "$src" && destination || exit 1
  head=$(git rev-parse HEAD) || exit 1
  # Bind a pending commit to one local branch and one push destination.
  target=$(printf '%s\\n' "$ref" "$remote" "$dest" "$url" | git hash-object --stdin) || exit 1
  pending="refs/herdr/skillshare/$target"
  previous=$(git rev-parse --verify "$pending" 2>/dev/null) || previous=
  changed "$d/after" && comm -13 "$d/before" "$d/after" >"$d/new" || exit 1
  # A metadata file that was already dirty must not be sent with someone else's edits.
  if [ -f "$d/metadata" ] && ! cmp -s "$d/metadata" .metadata.json; then
    warn 'Existing skill metadata changed. Review your local edits before pushing.'; exit 0
  fi
  # Keep pre-existing edits, staged files and unrelated top-level documents local.
  awk 'FILENAME==ARGV[1] { staged[$0]=1; next }
       !($0 in staged) && !/^"?[.]/ && /\\// && !/\\/$/ { print; next }
       !($0 in staged) && /^\\.(metadata\\.json|skillignore|gitignore)$/ { print }' "$d/index" "$d/new" >"$d/paths" || exit 1
  if [ -s "$d/paths" ]; then
    if grep -Eq '(^|/)([.]env([.]local)?|id_rsa|id_ed25519)$' "$d/paths"; then
      warn 'Sensitive file found. Review local changes before pushing.'; exit 0
    fi
    # Build subjects from changed skills, never from an installation URL.
    names=$(awk -F/ 'NF>1 && !seen[$1]++ { if (++n<=3) names=names (n>1?", ":"") $1 }
      END { if(n) print " " names (n>3?" +" (n-3):"") }' "$d/paths" | cut -c 1-100)
    git --literal-pathspecs add -A --pathspec-from-file="$d/paths" &&
    git --literal-pathspecs commit --only -q -m "Skillshare: $action$names from Herdr" --pathspec-from-file="$d/paths" || exit 1
    sha=$(git rev-parse HEAD) || exit 1
    if [ "$(git rev-parse HEAD^)" != "$head" ] || { [ "$head" != "$previous" ] && [ -n "$(git rev-list -1 "$upstream..$head")" ]; }; then
      warn 'Saved locally. Review earlier commits before pushing.'; exit 0
    fi
    git update-ref "$pending" "$sha" || exit 1
  elif [ "$head" = "$previous" ]; then
    sha=$head
  else
    exit 0
  fi
  if [ "$sha" = "$upstream" ] || git push --no-follow-tags -- "$remote" "$sha:$dest"; then
    git update-ref -d "$pending" "$sha"
  else
    warn 'Push failed. Commit saved locally. Check the source repository.'
  fi
)
action=$1
[ "$1" != update ] || [ "$2" != --all ] || action="update all"
if [ -z "$src" ] || [ -z "$d" ]; then exec skillshare "$@"; fi
# Bypass publication when the source lacks its own configured upstream.
key=$(snapshot 2>/dev/null) || exec skillshare "$@"
if ! (cd "$src" && changed "$d/before" &&
  { ! grep -Fxq .metadata.json "$d/before" || cp .metadata.json "$d/metadata"; }) 2>/dev/null; then
  warn 'Git status failed. Check local changes.'
  exec skillshare "$@"
fi
skillshare "$@"
result=$?
if [ "$key" != "$(snapshot 2>/dev/null)" ]; then
  warn 'Repository changed during the operation. Review local changes.'
elif ! publish >/dev/null 2>&1; then
  warn 'Auto-commit failed. Review local changes in the source repository.'
fi
exit "$result"
`;
