import test from "node:test";
import assert from "node:assert/strict";
import { functionsFrom } from "./mod-view.mjs";
import { account, parseRemote, resolveRemote } from "../packages/gitverse/mods/gitverse/hosts.js";
import { syncRepository } from "../packages/gitverse/mods/gitverse/sync.js";

const url = new URL("../packages/gitverse/mods/gitverse/refresh.js", import.meta.url);
const github = account({ kind: "github", site: "https://github.com", slot: "github-01" });
const gitlab = account({ kind: "gitlab", site: "https://git.example.org", slot: "gitlab-02" });
const repo = (name, profile = github, owner = "team") => ({ owner, repo: name, profile });
const origin = (url, remote = "origin") => ({ remotes: [{ ...parseRemote(url), remote }] });
const state = (name, number, profile) => ({ repo: repo(name, profile), pr: { number } });
const tick = () => new Promise(resolve => setImmediate(resolve));

function fixture() {
  const app = {
    saved: [github, gitlab], snapshots: [], known: [], current: state("app", 10),
    shared: { "git-accounts.changed": 1, "git-reviews.origins": [] },
    credentials: [], providers: [], info: [], pulls: [], details: [], applied: [], writes: [], progress: [],
    async credential(profile) { return profile.slot; },
    async list(project) {
      const number = project.repo !== "app" ? 1 : project.profile.kind === "gitlab" ? 2 : 10;
      return { items: [{ number }] };
    },
    async read(pr) { return { pr, discussion: { comments: ["reply to " + pr.number] } }; },
    async savePage(project) { app.writes.push(project.repo); },
  };
  function request(project) {
    return {
      repo: project,
      async info() {
        app.info.push(project.repo);
        return { full_name: project.owner + "/" + project.repo };
      },
      async pulls(filter, page) {
        app.pulls.push([project.repo, filter, page]);
        return app.list(project);
      },
    };
  }
  const { refreshRepositories, remoteKey } = functionsFrom(url, {
    syncRepository, resolveRemote, shared: key => app.shared[key],
    readAccounts: async () => ({ saved: app.saved }),
    savedRepositories: async profiles => {
      assert.equal(profiles, app.saved);
      return app.snapshots;
    },
    credential(profile) {
      app.credentials.push(profile);
      return app.credential(profile);
    },
    provider(project, token) {
      app.providers.push([project, token]);
      return request(project);
    },
    savePage: (...args) => app.savePage(...args),
  }, ["refreshRepositories", "remoteKey"]);
  app.remoteKey = remoteKey;
  app.run = () => refreshRepositories(app.current, request(app.current.repo), app.known,
    (project, api, previous) => {
      assert.equal(api.repo, project);
      app.details.push([project.repo, previous.number]);
      return app.read(previous, project);
    }, data => app.applied.push(data), (...values) => app.progress.push(values));
  return app;
}

test("Global refresh deduplicates clones, sessions, saved pages and origins and requests only PRs still listed as open", async () => {
  const app = fixture();
  app.current.info = { full_name: "team/app" };
  app.known = [state("app", 11), state("app", 11), { ...state("editor", 20), restoredOnly: true }];
  app.snapshots = [
    { repo: repo("app"), state: { pr: { number: 12 }, filter: "closed", page: 2 } },
    { repo: repo("saved"), state: { info: { full_name: "team/saved" }, filter: "merged", page: 3 } },
  ];
  app.shared["git-reviews.origins"] = [
    origin("git@github.com:team/app.git"), origin("https://github.com/team/saved"),
    origin("git@git.example.org:team/sub/remote.git"), origin("https://git.example.org/team/sub/remote"),
    origin("https://github.com/team/upstream", "upstream"), origin("https://bitbucket.org/team/unconfigured"),
    null, { remotes: [{ remote: "origin", host: "github.com", parts: ["team", null] }] },
  ];
  const result = await app.run();
  assert.equal(result.total, 4);
  assert.equal(result.warning, undefined);
  assert.equal(result.repo, app.current.repo);
  assert.equal(result.pr.number, 10);
  assert.deepEqual(result.discussion.comments, ["reply to 10"]);
  assert.deepEqual([...result.cards.keys()].sort((a, b) => a - b), [10]);
  assert.equal(app.details.length, 4);
  assert.deepEqual(app.info.sort(), ["editor", "remote", "saved"]);
  assert.deepEqual(app.pulls.sort(), [["app", "open", 1], ["editor", "open", 1], ["remote", "open", 1],
    ["saved", "open", 1]]);
  assert.deepEqual(app.writes.sort(), ["app", "remote", "saved"]);
  assert.deepEqual(app.applied.map(data => data.repo.repo).sort(), ["app", "editor", "remote", "saved"]);
  assert.deepEqual(app.credentials, [github, gitlab]);
  assert.deepEqual(app.providers.map(([project, token]) => [project.owner, project.repo, token]).sort(),
    [["team", "editor", github.slot], ["team", "saved", github.slot], ["team/sub", "remote", gitlab.slot]]);
  assert.deepEqual(app.progress, [[0, 4], [1, 4], [2, 4], [3, 4], [4, 4]]);
});

test("Two repositories run concurrently and one failing server does not block later projects", async () => {
  const app = fixture();
  app.known = ["offline", "docs", "tests", "web"].map(name => state(name, 1));
  let active = 0, peak = 0;
  app.list = async project => {
    peak = Math.max(peak, ++active);
    await tick();
    active--;
    if (project.repo === "offline") throw new Error("No access");
    return { items: [{ number: 1 }] };
  };
  const result = await app.run();
  assert.equal(peak, 2);
  assert.equal(result.total, 5);
  assert.match(result.warning, /team\/offline.*No access/);
  assert.deepEqual(app.credentials, [github]);
  assert.deepEqual(app.writes.sort(), ["app", "docs", "tests", "web"]);
  assert.deepEqual(app.applied.map(data => data.repo.repo).sort(), app.writes);
});

test("An active failure is raised after other repositories finish, even with missing credentials", async () => {
  const app = fixture();
  app.known = [state("missing", 1, gitlab), state("healthy", 1)];
  app.credential = async profile => profile === gitlab ? null : profile.slot;
  app.read = async (pr, project) => {
    if (project.repo === "app" && pr.number === 10) throw new Error("Selected PR unavailable");
    await tick();
    return { pr };
  };
  await assert.rejects(app.run(), /Selected PR unavailable/);
  assert.deepEqual(app.providers.map(([project]) => project.repo), ["healthy"]);
  assert.deepEqual(app.writes, ["healthy"]);
  assert.deepEqual(app.progress.at(-1), [3, 3]);
});

test("A snapshot write failure warns without discarding the refreshed active result", async () => {
  const app = fixture();
  app.known = [state("docs", 1)];
  app.savePage = async project => {
    if (project.repo === "app") throw new Error("Cache read only");
    app.writes.push(project.repo);
  };
  const result = await app.run();
  assert.equal(result.pr.number, 10);
  assert.equal(result.total, 2);
  assert.match(result.warning, /team\/app.*Cache read only/);
  assert.equal(app.applied.length, 2);
  assert.deepEqual(app.writes, ["docs"]);
});

test("Stale panel accounts are excluded and same-name projects on different hosts remain distinct", async () => {
  const app = fixture();
  app.known = [state("app", 2, { ...gitlab, username: "old" }),
    ...[{ slot: "removed-slot" }, { site: "https://other" }, { api: "https://other" }, { kind: "gitverse" }]
      .map(change => state("stale", 3, { ...gitlab, ...change }))];
  const result = await app.run();
  assert.equal(result.total, 2);
  assert.equal(result.warning, undefined);
  assert.deepEqual(app.credentials, [gitlab]);
  assert.equal(app.providers[0][0].profile, gitlab);
  assert.deepEqual(app.applied.map(data => data.pr.number).sort((a, b) => a - b), [2, 10]);
});

test("Account changes during credential or detail reads discard old results and stop queued work", async () => {
  for (const phase of ["credential", "read"]) {
    const app = fixture();
    app.known = [state("second", 2), state("queued", 3)];
    const key = app.remoteKey(app.current.repo);
    app.credential = async profile => {
      if (phase === "credential") app.shared["git-accounts.changed"]++;
      return profile.slot;
    };
    app.read = async pr => {
      if (phase === "read") app.shared["git-accounts.changed"]++;
      return { pr };
    };
    await assert.rejects(app.run(), /Git accounts changed/);
    assert.notEqual(app.remoteKey(app.current.repo), key);
    if (phase === "credential") assert.equal(app.providers.length, 0);
    assert.ok(!app.info.includes("queued"));
    assert.deepEqual(app.writes, []);
    assert.deepEqual(app.applied, []);
  }
});

test("The legacy GitVerse account refreshes matching origins but skips unconfigured servers", async () => {
  const app = fixture();
  const legacy = account({ kind: "gitverse", site: "https://gitverse.ru" });
  app.saved = [];
  app.current = state("active", 1, legacy);
  app.shared["git-reviews.origins"] = [origin("git@gitverse.ru:team/repo.git"), origin("git@github.com:team/repo.git")];
  app.credential = async profile => profile.kind === "gitverse" ? "legacy" : null;
  const result = await app.run();
  assert.equal(result.total, 2);
  assert.equal(result.warning, undefined);
  assert.equal(app.providers[0][0].profile.site, legacy.site);
  assert.deepEqual(app.writes, []);
});
