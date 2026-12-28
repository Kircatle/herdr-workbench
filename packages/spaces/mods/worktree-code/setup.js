import { appHome, exec, readTextFile } from "herdr";
import { rules } from "./rules.js";

// Use the same isolated helper as PR creation. Only code and relative names
// travel to the project machine. No file contents enter the editor process.
export async function setupWorktree(sourceRoot, target, on) {
  const config = rules();
  if (!config.copy.length && !config.link.length) return "";
  const warning = "Some worktree files could not be prepared. Check Python 3, permissions and Worktree settings.";
  try {
    const helper = await readTextFile(appHome() + "/mods/worktree-code/setup.py");
    if (!helper) return warning;
    const result = await exec("python3", ["-I", "-B", "-S", "-c", helper + "\nsetup_regular()",
      target, JSON.stringify(config)], { cwd: sourceRoot, on, timeout: 120000 });
    return result.code === 0 ? "" : warning;
  } catch { return warning; }
}
