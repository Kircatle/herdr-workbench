import { appHome, checking, exec, readTextFile, setShared } from "herdr";

function provider(agent) {
  const key = String(agent.app || agent.report?.app || agent.program?.key || "").toLowerCase();
  if (key === "codex") return "Codex";
  if (["cursor", "cursor-agent", "cursor-cli"].includes(key)) return "Cursor";
  return agent.program?.name || agent.app || "Agent";
}

function source(agent, terminal) {
  const split = agent.address.lastIndexOf("/");
  const machine = split < 0 ? null : agent.address.slice(0, split);
  const address = agent.address.slice(split + 1);
  const name = provider(agent);
  if (name === "Cursor") {
    if (machine) return null;
    const args = terminal?.foreground?.argv || [];
    if (args.some(arg => /^(?:--(?:api-key|endpoint|header)(?:=|$)|-H|-e$)/.test(arg))) return null;
    return { key: "cursor", args: ["cursor"], interval: 120000 };
  }
  if (name === "Codex") {
    const pid = terminal?.foreground?.pid || 0;
    return { key: `codex/${agent.address}/${pid}`, args: ["codex", address, String(pid)], machine, interval: 30000 };
  }
  return null;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function dateText(seconds) {
  const date = new Date(seconds * 1000);
  const two = n => String(n).padStart(2, "0");
  return `${MONTHS[date.getMonth()]} ${date.getDate()}, ${two(date.getHours())}:${two(date.getMinutes())}`;
}

function percent(left) {
  if (left > 0 && left < 1) return "<1%";
  return `${Math.floor(left)}%`;
}

export class AgentLimits {
  constructor() {
    this.cache = new Map();
    this.byAddress = new Map();
  }

  update(agents, terminals, cx) {
    const byAddress = new Map(terminals.map(t => [t.address, t]));
    const active = new Map(agents.map(a => [a.address, a]));
    for (const terminal of terminals) {
      if (terminal.parent && terminal.state === "live" && !active.has(terminal.address)) active.set(terminal.address, terminal);
    }
    this.byAddress.clear();
    const needed = new Set();
    for (const agent of active.values()) {
      const query = source(agent, byAddress.get(agent.address));
      if (!query) continue;
      needed.add(query.key);
      this.byAddress.set(agent.address, query.key);
      if (checking()) continue;
      const entry = this.cache.get(query.key) || { next: 0 };
      if (entry.busy || entry.next > Date.now()) continue;
      entry.busy = true;
      this.cache.set(query.key, entry);
      cx.spawn(async ctx => {
        try {
          const path = appHome() + "/mods/agents-limits/limits.py";
          let script = [path];
          if (query.machine) {
            this.reader ||= await readTextFile(path);
            if (!this.reader) throw Error();
            script = ["-c", this.reader];
          }
          const r = await exec("python3", ["-IB", ...script, ...query.args], { on: query.machine || null, timeout: 16000 });
          if (r.code !== 0) throw Error();
          entry.data = JSON.parse(r.stdout);
          // Let Agent Usage reuse this local check even when its own polling is off.
          if (query.key === "cursor" && (entry.data.windows?.length || entry.data.teamSpend)) {
            const { at, windows, start, teamSpend, teamKey, teamUnavailable } = entry.data;
            // A plan-only fallback must not overwrite the last team report.
            setShared(teamUnavailable ? "agents-limits.cursorPartial" : "agents-limits.cursor",
              { at, windows, start: start ?? null, teamSpend: teamSpend ?? null, teamKey: teamKey ?? null });
          }
        } catch {
          entry.data = { message: "Could not refresh limits" };
        } finally {
          entry.next = Date.now() + query.interval;
          entry.busy = false;
          ctx.notify();
        }
      });
    }
    for (const key of this.cache.keys()) if (!needed.has(key)) this.cache.delete(key);
  }

  tooltip(agent, now) {
    const name = provider(agent);
    const key = this.byAddress.get(agent.address);
    let data = this.cache.get(key)?.data;
    // Sessions of the same account can report minutes apart. Match the user,
    // workspace and quota pool before using the more recent observation.
    if (data?.group) {
      for (const entry of this.cache.values()) {
        if (entry.data?.group === data.group && entry.data.at > data.at) data = entry.data;
      }
    }
    const windows = (data?.windows || []).filter(w => Number.isFinite(w.left) && (!w.reset || w.reset * 1000 > now));
    if (!windows.length && !data?.teamSpend) {
      let reason = "No limit data";
      if (key) reason = data?.message || (data ? "Waiting for the next reset" : "Loading limits…");
      return [`${name} · ${reason}`, data?.extra].filter(Boolean).join("\n");
    }
    return [
      name === "Cursor" ? name : `${name} · ${data.scope}`,
      ...windows.map(w => `${w.label} · ${percent(w.left)} left${w.reset ? " · Resets " + dateText(w.reset) : ""}`),
      data.extra, data.at && now / 1000 - data.at > 300 && "Last updated " + dateText(data.at),
    ].filter(Boolean).join("\n");
  }
}
