import { exec as nativeExec } from "herdr";

// The macOS app can start without the Node installation selected by nvm.
// Load the default only for the local collector, keeping its arguments intact.
const nvmNode = `
export NVM_DIR="$HOME/.nvm"
. "$NVM_DIR/nvm.sh" --no-use || exit 1
nvm use --silent default >/dev/null || exit 1
exec node "$@"
`;

export function exec(command, args, options) {
  const result = nativeExec(command, args, options);
  if (command !== "node" || options?.on) return result;
  return result.catch(error => {
    // Retry only a missing executable. Never repeat a timed-out collection.
    if (!String(error).includes("(os error 2)")) throw error;
    return nativeExec("sh", ["-c", nvmNode, "sh", ...args], options);
  });
}
