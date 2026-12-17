import { exec as nativeExec } from "herdr";

// Finder can start Herdr with a minimal PATH. Keep the collector's arguments
// separate from the script and expose the selected bin to its child processes.
const localNode = `
root=$1
shift
export NVM_DIR="$HOME/.nvm"
if [ -r "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh" --no-use >/dev/null &&
   nvm use --silent default >/dev/null 2>&1 && command -v node >/dev/null; then
  exec node "$@"
fi

# Managed macOS packages can nest the distribution under a version folder.
# Check only installation bins, never descend into node_modules.
for bin in "$root"/bin "$root"/*/bin "$root"/*/*/bin /opt/homebrew/bin /usr/local/bin; do
  [ -f "$bin/node" ] && [ -x "$bin/node" ] || continue
  version=$("$bin/node" --version 2>/dev/null) || continue
  major=\${version#v}
  [ "\${major%%.*}" -ge 18 ] 2>/dev/null || continue
  export PATH="$bin:$PATH"
  exec "$bin/node" "$@"
done
echo "Node.js 18+ not found. Check Herdr's PATH, nvm or $root." >&2
exit 127
`;

export function exec(command, args, options) {
  const result = nativeExec(command, args, options);
  if (command !== "node" || options?.on) return result;
  return result.catch(error => {
    // Retry only a missing executable. Never repeat a timed-out collection.
    if (error?.code !== "ENOENT" && !String(error).includes("(os error 2)")) throw error;
    return nativeExec("sh", ["-c", localNode, "sh", "/Applications/Node.js/ARM", ...args], options);
  });
}
