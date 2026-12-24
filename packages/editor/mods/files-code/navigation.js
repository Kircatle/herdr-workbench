import { appHome, exec, readTextFile } from "herdr";

import { withInput, helperCall } from "./input.js";
import { language } from "./syntax.js";

const JS_FILE = /\.(?:[cm]?[jt]s|[jt]sx)$/i;
export const canResolve = path => JS_FILE.test(path) || /\.(?:py[wi]?|go|rs|swift|lua|c|cc|cpp|cxx|h|hh|hpp|hxx)$/i.test(path);

export async function pythonProject(root, on, file) {
  const helper = appHome() + "/mods/files-code/assets/python_env.py";
  const script = on ? ["-c", await readTextFile(helper)] : [helper];
  const result = await exec("python3", ["-IB", ...script, "project", root, file], { cwd: root, on, timeout: 8000 });
  if (result.code !== 0) throw new Error(result.stderr.trim() || "Could not locate the Python project.");
  return JSON.parse(result.stdout)?.root ?? null;
}

export async function configuredServers(path) {
  const dir = appHome();
  const raw = await readTextFile(dir + "/language-servers.json") ?? await readTextFile(dir + "/completion-servers.json");
  if (raw == null) return [];
  const servers = JSON.parse(raw);
  if (!Array.isArray(servers)) throw new Error("Expected a list of language servers in the Herdr profile.");
  const suffix = path.split(".").pop().toLowerCase();
  const matches = servers.filter(s => s?.extensions?.some(ext => ext.toLowerCase() === suffix));
  for (const server of matches) {
    if (!server.languageId || typeof server.languageId !== "string" || !Array.isArray(server.command) ||
        !server.command.length || !server.command.every(arg => typeof arg === "string" && arg.length))
      throw new Error("Expected languageId and command for ." + suffix + " in the language server configuration.");
  }
  return matches;
}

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


// Herdr cannot pipe a buffer into a running process. The worker lives on the
// project machine; only local documents use an in-process HTTP client.
const relay = `import http.client,json,sys
port,route=sys.argv[1:]
message=json.load(sys.stdin.buffer)
body=json.dumps(message["packet"]).encode() if route=="query" else b""
conn=http.client.HTTPConnection("127.0.0.1",int(port),timeout=32)
conn.request("POST","/"+route,body,{"Authorization":"Bearer "+message["token"]})
reply=conn.getresponse()
if reply.status!=200: sys.exit("Language service unavailable")
sys.stdout.buffer.write(reply.read())`;

class LanguageConnection {
  constructor(root, on, path, config) {
    this.root = root; this.on = on; this.path = path; this.config = config;
    this.lastUse = 0;
  }

  async start() {
    const folder = appHome() + "/mods/files-code";
    const args = [this.root, this.path, JSON.stringify(this.config)];
    let command = [folder + "/language_service.py", "start", ...args];
    if (this.on) {
      const [provider, service] = await Promise.all(["definition.py", "language_service.py"].map(file => readTextFile(folder + "/" + file)));
      const program = provider.split('if __name__ == "__main__":')[0] + "\n" + service;
      command = ["-c", "import sys; REMOTE_PROGRAM=sys.argv.pop(1); exec(REMOTE_PROGRAM)", program, "remote-start", ...args];
      if (JS_FILE.test(this.path)) command.push(await readTextFile(folder + "/typescript.cjs"));
    }
    const result = await exec("python3", ["-IB", ...command], { on: this.on, cwd: this.root, timeout: 10000 });
    if (result.code !== 0) throw new Error(result.stderr.trim() || "Could not start the language service.");
    return JSON.parse(result.stdout);
  }

  async send(endpoint, action, packet) {
    if (!this.on) {
      const response = await fetch(endpoint.url + "/" + action, { method: "POST",
        headers: { Authorization: "Bearer " + endpoint.token, "Content-Type": "application/json" },
        body: packet ? JSON.stringify(packet) : "" });
      if (!response.ok) throw new Error("Language service unavailable");
      return response.json();
    }
    const args = ["-IB", "-c", relay, endpoint.url.split(":").pop(), action];
    return analyze(args, this.root, this.on, 34000, JSON.stringify({ token: endpoint.token, packet }));
  }

  async query(packet) {
    if (Date.now() < this.retryAt) return this.oneShot(packet);
    for (let attempt = 0; attempt < 2; attempt++) {
      if (this.closed) throw new Error("Document closed");
      if (Date.now() - this.lastUse >= 175000) this.endpoint = null;
      this.lastUse = Date.now();
      const pending = this.endpoint ??= this.start();
      let reply;
      try {
        const endpoint = await pending;
        if (this.closed) throw new Error("Document closed");
        reply = await this.send(endpoint, "query", packet);
      } catch (error) {
        if (this.endpoint === pending) this.endpoint = null;
        if (this.closed) throw error;
        if (attempt) {
          this.retryAt = Date.now() + 30000;
          return this.oneShot(packet);
        }
        continue;
      }
      if (reply.error != null) throw new Error(reply.error);
      return reply.result;
    }
  }

  async oneShot(packet) {
    const folder = appHome() + "/mods/files-code";
    const script = this.on ? ["-c", await readTextFile(folder + "/definition.py")] : [folder + "/definition.py"];
    const args = ["-IB", ...script, "--query", this.root, packet.path, JSON.stringify(this.config)];
    if (this.on && JS_FILE.test(packet.path)) args.push(await readTextFile(folder + "/typescript.cjs"));
    return analyze(args, this.root, this.on, 32000, JSON.stringify(packet));
  }

  keepWarm() {
    if (!this.endpoint || Date.now() - this.lastUse < 60000) return;
    const pending = this.endpoint;
    this.lastUse = Date.now();
    pending.then(endpoint => this.send(endpoint, "keep")).catch(() => {
      if (this.endpoint === pending) this.endpoint = null;
    });
  }

  close() {
    this.closed = true;
    this.endpoint?.then(endpoint => this.send(endpoint, "close")).catch(() => {});
    this.endpoint = null;
  }
}

// Python project discovery supplies the same canonical root to every file in
// a project, including library sources reached through Go to Definition.
const pythonConnections = new Map();

export class LanguageService {
  constructor(root, on, path, config) {
    this.path = path;
    for (const [key, connection] of pythonConnections) {
      if (!connection.users.size && (Date.now() - connection.lastUse > 175000 || pythonConnections.size > 6)) {
        connection.close(); pythonConnections.delete(key);
      }
    }
    this.key = config?.pythonProject && (!config.languageId || config.languageId === "python")
      ? JSON.stringify([on ?? null, config.pythonProject, config]) : null;
    this.connection = this.key && pythonConnections.get(this.key);
    if (!this.connection) {
      this.connection = new LanguageConnection(this.key ? config.pythonProject : root, on, path, config);
      this.connection.users = new Map();
      if (this.key) pythonConnections.set(this.key, this.connection);
    }
    const users = this.connection.users;
    users.set(path, (users.get(path) ?? 0) + 1);
  }

  query(packet) { return this.connection.query({ ...packet, path: this.path }); }
  keepWarm() { this.connection?.keepWarm(); }

  close() {
    const connection = this.connection;
    if (!connection) return;
    this.connection = null;
    const remaining = connection.users.get(this.path) - 1;
    if (remaining) { connection.users.set(this.path, remaining); return; }
    connection.users.delete(this.path);
    if (this.key || connection.users.size) {
      connection.endpoint?.then(endpoint => connection.send(endpoint, "query", { mode: "closeDocument", path: this.path })).catch(() => {});
    } else {
      connection.close();
    }
  }
}

export function definition(service, pos, line, hover, buffer) {
  return service.query({ mode: hover ? "hover" : "definition", ...pos, sourceLine: line, text: buffer });
}

export function complete(service, pos, buffer, context) {
  return service.query({ mode: "completion", ...pos, text: buffer, context });
}

// Herdr's GUI can have a shorter PATH than the login shell.
const nodeLauncher = 'import os,sys,shutil; from pathlib import Path; nodes=sorted((Path.home()/".nvm/versions/node").glob("*/bin/node"),key=lambda p:p.stat().st_mtime,reverse=True); node=shutil.which("node") or (str(nodes[0]) if nodes else "node"); os.execvp(node,[node,*sys.argv[1:]])';

export async function renderMermaid(payload, local, ranges) {
  const folder = appHome() + "/mods/markdown-editor";
  const args = ["-IB", "-c", nodeLauncher, folder + "/mermaid.cjs"];
  // A clean local file needs no private buffer transfer. The helper checks
  // each range against the open buffer's digest before rendering anything.
  if (local) {
    const query = JSON.stringify({ dark: payload.dark, ranges });
    const result = await analyze([...args, local, query], folder, null, 22000);
    if (result) return result;
  }
  return analyze(args, folder, null, 22000, JSON.stringify(payload));
}

export async function grammarTokens(root, on, path, source, dark, dirty, server) {
  // The stock ignore grammar paints globs as plain text. Keep the local
  // pattern colors instead of launching Node and losing them a frame later.
  if (["ignore", "attributes"].includes(language(path))) return null;
  const folder = appHome() + "/mods/files-code", file = absolute(root, path);
  const py = /\.py[wi]?$/i.test(path), size = String(source.length);
  const buffer = dirty ? source : null;
  let args;
  if (py && on) {
    const provider = (await readTextFile(folder + "/definition.py")).split('if __name__ == "__main__":')[0];
    const lexer = (await readTextFile(folder + "/python_colors.py")).replace(
      /    sys\.path\.insert\(0, str\(Path\(__file__\)\.parent\)\)\n    from definition import python_script\n/, "");
    args = ["-c", provider + "\n" + lexer, file, server?.pythonProject ?? root, size];
  } else if (py) {
    args = [folder + "/python_colors.py", file, server?.pythonProject ?? root, size];
  } else {
    args = ["-c", nodeLauncher, folder + "/textmate.cjs", file, size, dark ? "dark" : "light"];
    // The grammars live with the desktop app. A remote file is already in the editor buffer.
    if (on) return analyze(["-IB", ...args, "--buffer"], folder, null, 12000, source);
  }
  if (py && server?.pythonProject) args.push("--project");
  if (py && server?.pythonInterpreter) args.push("--interpreter", server.pythonInterpreter);
  if (buffer != null) args.push("--buffer");
  return analyze(["-IB", ...args], root, on, 12000, buffer);
}
