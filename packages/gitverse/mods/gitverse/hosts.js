// Only a local account can supply an API endpoint. A clone URL supplies a
// repository path and selects an account; it never supplies credentials.
export const services = {
  github: { name: "GitHub", mark: "GH", site: "https://github.com", api: "https://api.github.com", suffix: "/api/v3" },
  gitlab: { name: "GitLab", mark: "GL", site: "https://gitlab.com", suffix: "/api/v4" },
  bitbucket: { name: "Bitbucket Cloud", mark: "BB", site: "https://bitbucket.org", api: "https://api.bitbucket.org/2.0" },
  server: { name: "Bitbucket Data Center", mark: "BB", suffix: "/rest" },
  gitverse: { name: "GitVerse", mark: "GV", site: "https://gitverse.ru", api: "https://api.gitverse.ru" },
};

const hostPattern = /^(?:[a-z0-9_][a-z0-9._-]*|\[[0-9a-f:]+\])(?::([1-9]\d{0,4}))?$/i;
function validHost(value) {
  const m = hostPattern.exec(value);
  return !!m && (!m[1] || Number(m[1]) <= 65535);
}

function validPart(value) {
  return /^[\p{L}\p{N}~._-]+$/u.test(value) && !/^\.+$/.test(value);
}

function endpoint(value) {
  const m = /^https:\/\/([^\/?#\\]+)(?:\/(.*))?$/i.exec(value.trim().replace(/\/+$/, ""));
  if (!m || !validHost(m[1]) || (m[2] && !m[2].split("/").every(validPart)))
    throw new Error("Use an HTTPS server URL without credentials, query or fragment.");
  return "https://" + m[1].toLowerCase().replace(/:443$/, "") + (m[2] ? "/" + m[2] : "");
}

export function defaultApi(kind, site) {
  const service = services[kind];
  return site === service.site && service.api ? service.api : site + (service.suffix || "");
}

export function account({ kind, site, api = "", ssh = "", username = "", slot }) {
  if (!Object.hasOwn(services, kind)) throw new Error("Choose a provider.");
  site = endpoint(site);
  if (kind === "bitbucket" && site !== services.bitbucket.site)
    throw new Error("For a corporate Bitbucket server choose Bitbucket Data Center.");
  for (const [id, service] of Object.entries(services)) {
    if (site === service.site && kind !== id) throw new Error("Select " + service.name + " for this host.");
  }
  api = api.trim() ? endpoint(api) : defaultApi(kind, site);
  ssh = ssh.trim().toLowerCase();
  if (ssh && !validHost(ssh)) throw new Error("Enter an SSH hostname with an optional port.");
  username = username.trim();
  if (/[\s:\x00-\x1f]/.test(username)) throw new Error("Invalid login.");
  if (slot != null && !/^[a-z0-9_-]{8,64}$/.test(slot)) throw new Error("Invalid credential reference.");
  return { kind, site, api, ssh, username, slot };
}

export function hosts(saved) {
  const defaults = Object.entries(services).filter(([, s]) => s.site && !saved.some(a => a.site === s.site))
    .map(([kind, s]) => account({ kind, site: s.site }));
  return [...saved, ...defaults];
}

export function parseRemote(value) {
  if (typeof value !== "string") return null;
  const url = value.trim();
  const normal = /^(https?|ssh):\/\/(?:[^\s\/?#@\\]+@)?([^\/?#\\]+)\/(.+)$/i.exec(url);
  const scp = !normal && /^(?:[a-z0-9._-]+@)?([a-z0-9._-]+):(.+)$/i.exec(url);
  if (!normal && !scp) return null;
  const scheme = normal ? normal[1].toLowerCase() : "ssh";
  let host = (normal ? normal[2] : scp[1]).toLowerCase();
  if (!validHost(host)) return null;
  if (scheme === "https") host = host.replace(/:443$/, "");
  const path = (normal ? normal[3] : scp[2]).replace(/\/$/, "").replace(/\.git$/i, "");
  let parts;
  try { parts = path.split("/").map(decodeURIComponent); }
  catch { return null; }
  if (parts.length < 2 || !parts.every(validPart)) return null;
  return { host, scheme, parts };
}

export function repository(parts, profile) {
  if (!parts || parts.length < 2 || !parts.every(validPart)) return null;
  if (profile.kind !== "gitlab" && parts.length !== 2) return null;
  return { owner: parts.slice(0, -1).join("/"), repo: parts.at(-1), username: profile.username, profile };
}

export function resolveRemote(remote, saved) {
  if (!remote?.parts) return null;
  const { host, scheme, parts } = remote;
  const matches = [];
  for (const profile of hosts(saved)) {
    const [domain, ...prefix] = profile.site.slice(8).split("/");
    let path = parts, score = 0;
    if (scheme === "ssh") {
      const alias = profile.ssh;
      const base = host.replace(/:\d+$/, "");
      if (alias && (host === alias || base === alias)) score = 1000;
      else if (base !== domain.replace(/:\d+$/, "") &&
        !(profile.site === services.github.site && base === "ssh.github.com") &&
        !(profile.site === services.bitbucket.site && base === "altssh.bitbucket.org")) continue;
    } else if (domain !== host) continue;
    if (prefix.every((part, i) => parts[i] === part)) {
      path = parts.slice(prefix.length);
      score += prefix.length;
    } else if (scheme !== "ssh") continue;
    if (profile.kind === "server" && path[0]?.toLowerCase() === "scm" && path.length === 3)
      path = path.slice(1);
    const repo = repository(path, profile);
    if (repo) matches.push({ score, repo });
  }
  matches.sort((a, b) => b.score - a.score);
  // Two web installations can share one SSH hostname. Do not guess.
  if (!matches.length || matches[1]?.score === matches[0].score) return null;
  return { ...matches[0].repo, remote: remote.remote };
}

export function manualRepo(value, profile, saved) {
  const parsed = parseRemote(value);
  if (parsed) return resolveRemote(parsed, saved);
  const parts = value.trim().replace(/\/$/, "").replace(/\.git$/i, "").split("/");
  return repository(parts, profile);
}

export function webUrl({ owner, repo, profile }, pr) {
  const enc = encodeURIComponent, n = pr?.number;
  const path = owner.split("/").map(enc).join("/") + "/" + enc(repo);
  const root = profile.site + "/" + path;
  const valid = Number.isSafeInteger(n) && n > 0;
  if (profile.kind === "server") {
    const project = owner.startsWith("~") ? "users/" + enc(owner.slice(1)) : "projects/" + enc(owner);
    return profile.site + "/" + project + "/repos/" + enc(repo) + (valid ? "/pull-requests/" + n + "/overview" : "/browse");
  }
  if (!valid) return root;
  if (profile.kind === "gitlab") return root + "/-/merge_requests/" + n;
  if (profile.kind === "bitbucket") return root + "/pull-requests/" + n;
  if (profile.kind === "gitverse" && pr.html_url !== root + "/pull/" + n) return root + "/pulls/" + n;
  return root + "/pull/" + n;
}
