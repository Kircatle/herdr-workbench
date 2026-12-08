import { appHome, exec, readTextFile } from "herdr";

import { withInput, helperCall } from "./input.js";

const JS_FILE = /\.(?:[cm]?[jt]s|[jt]sx)$/i;
export const canResolve = path => JS_FILE.test(path) || /\.(?:py[wi]?|go|rs|swift|lua|c|cc|cpp|cxx|h|hh|hpp|hxx)$/i.test(path);

export function absolute(root, path) {
  return /^(?:\/|[A-Za-z]:[\\/]|\\\\)/.test(path) ? path : root.replace(/[\\/]$/, "") + "/" + path;
}

export function cursorPosition(text, offset) {
  const prefix = text.slice(0, offset);
  return { line: prefix.split("\n").length - 1, character: offset - prefix.lastIndexOf("\n") - 1 };
}

async function analyze(args, root, on, timeout, buffer) {
  if (buffer != null) {
    const json = await withInput(buffer, stage => helperCall([
      "analyze", stage, on ?? "", root, String(timeout / 1000), ...args
    ], timeout + 2000));
    return JSON.parse(json);
  }
  const result = await exec("python3", args, { cwd: root, on, timeout });
  if (result.code !== 0) throw new Error(result.stderr.trim().split("\n").pop() || "Source analysis failed");
  return JSON.parse(result.stdout);
}

export async function definition(root, on, path, pos, line, hover = false, buffer = null) {
  const folder = appHome() + "/mods/files-code";
  const args = [root, absolute(root, path), String(pos.line), String(pos.character), line];
  if (hover) args.unshift("--hover");
  if (buffer != null) args.unshift("--buffer");
  let command;
  if (on) {
    // Resolve against the remote filesystem and its installed language tools.
    command = ["-IB", "-c", await readTextFile(folder + "/definition.py"), ...args];
    if (JS_FILE.test(path)) command.push(await readTextFile(folder + "/typescript.cjs"));
  } else {
    command = ["-IB", folder + "/definition.py", ...args];
  }
  return analyze(command, root, on, 30000, buffer);
}

export async function sourceTokens(root, on, path, source, dark, dirty) {
  const folder = appHome() + "/mods/files-code", file = absolute(root, path);
  const py = /\.py[wi]?$/i.test(path), size = String(source.length);
  const buffer = dirty ? source : null;
  let args;
  if (py && on) {
    const provider = (await readTextFile(folder + "/definition.py")).split('if __name__ == "__main__":')[0];
    const lexer = (await readTextFile(folder + "/python_colors.py")).replace(
      /    sys\.path\.insert\(0, str\(Path\(__file__\)\.parent\)\)\n    from definition import python_script\n/, "");
    args = ["-c", provider + "\n" + lexer, file, root, size];
  } else if (py) {
    args = [folder + "/python_colors.py", file, root, size];
  } else {
    // Herdr's GUI can have a shorter PATH than the login shell.
    const launcher = 'import os,sys,shutil; from pathlib import Path; nodes=sorted((Path.home()/".nvm/versions/node").glob("*/bin/node"),key=lambda p:p.stat().st_mtime,reverse=True); node=shutil.which("node") or (str(nodes[0]) if nodes else "node"); os.execvp(node,[node,*sys.argv[1:]])';
    args = ["-c", launcher, folder + "/textmate.cjs", file, size, dark ? "dark" : "light"];
    // The grammars live with the desktop app. A remote file is already in the editor buffer.
    if (on) return analyze(["-IB", ...args, "--buffer"], folder, null, 12000, source);
  }
  if (buffer != null) args.push("--buffer");
  return analyze(["-IB", ...args], root, on, 12000, buffer);
}
