// The app owns the recursive watch. No polling process or recurring Node
// launch between edits. The ordinary minute poll reconciles missed events.
import { home, appHome, watchFolder, window as app } from "herdr";
import { exec } from "./exec.js";

const DELAY = 3000;
const normalize = path => path.replace(/\\/g, "/").replace(/\/$/, "");
export function gigaChange(root, path) {
  const name = normalize(path);
  return name === normalize(root) || /(^|\/)usage_record\.jsonl$/.test(name)
    || (/\/chats(?:\/[^/]+\.jsonl)?$/.test(name) && !name.endsWith(".ledger.jsonl"));
}

export function watchGiga(cx, folder, node, enabled, receive) {
  const root = folder === true ? home() + "/.gigacode" : folder;
  let closed = false, pending, queued = false, running = false;
  const watch = {
    folder, node,
    cancel() { closed = true; pending?.cancel(); },
  };
  const current = () => !closed && enabled();
  function schedule(cx) {
    queued = true;
    if (running) return;
    running = true;
    cx.spawn(async task => {
      try {
        while (queued && current()) {
          await task.sleep(DELAY);
          if (!current() || app()?.active === false) return;
          queued = false;
          // Reuse the executable found by the last local poll. GUI launches
          // may otherwise have to initialize nvm for each new reply.
          const r = await exec(node, [appHome() + "/mods/agent-usage/collect.mjs", "--gigacode-live"], { timeout: 20000 });
          if (current() && r.code === 0) receive(JSON.parse(r.stdout), task);
        }
      } catch { /* Keep the previous reading until the next successful scan. */ }
      finally { running = false; }
    });
  }
  cx.spawn(async task => {
    try {
      while (current()) {
        const paths = await (pending = watchFolder(root));
        if (!paths.length || !current()) break;
        if (paths.some(path => gigaChange(root, path))) schedule(task);
      }
    } catch { /* Unavailable root or watch capacity. Retry on the next poll. */ }
    finally { watch.ended = true; }
  });
  return watch;
}
