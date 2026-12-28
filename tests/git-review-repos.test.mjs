import test from "node:test";
import assert from "node:assert/strict";
import { functionsFrom } from "./mod-view.mjs";
import { account, repository } from "../packages/gitverse/mods/gitverse/hosts.js";

const github = account({ kind: "github", site: "https://github.com", slot: "gh_slot_01" });
const gitlab = account({ kind: "gitlab", site: "https://git.example.org/code",
  api: "https://api.example.org/custom", slot: "gl_slot_02", username: "dev" });
const path = profile => "/mock/git-hosts-private/reviews." + profile.slot + ".json";
const snapshot = pages => JSON.stringify({ version: 1, pages });

function storage() {
  const files = new Map(), reads = [];
  const api = functionsFrom(new URL("../packages/gitverse/mods/gitverse/snapshots.js", import.meta.url), {
    repository, appHome: () => "/mock",
    async readTextFile(file) {
      reads.push(file);
      const value = files.get(file);
      if (value instanceof Error) throw value;
      return value ?? null;
    },
    async writeTextFile(file, value, before) {
      assert.equal(files.get(file) ?? null, before);
      files.set(file, value);
    },
  }, ["savedRepositories", "savePage", "savedPage"]);
  return { ...api, files, reads };
}

function entry(profile, owner, repo) {
  return { key: JSON.stringify([profile.kind, profile.site, profile.api, owner, repo]),
    info: { full_name: owner + "/" + repo }, mode: "pulls", updatedAt: 30,
    page: 1, filter: "open", list: { items: [] } };
}

test("Discovery reads each saved account once and returns every repository with its normalized page", async () => {
  const { reads, savePage, savedPage, savedRepositories } = storage();
  const first = { profile: github, owner: "team", repo: "app" };
  const second = { profile: github, owner: "team", repo: "docs" };
  const nested = { profile: gitlab, owner: "team/sub.group", repo: "core" };
  const sameName = { ...first, profile: gitlab };
  await savePage(first, { ...entry(github, "Team", "App"), page: 3, filter: "merged",
    list: { items: [{ number: 4 }, { number: 2 }], hasMore: true }, pr: { number: 2 } });
  await savePage(second, entry(github, "team", "docs"));
  await savePage(nested, { info: { full_name: "team/sub.group/core" }, mode: "branches", updatedAt: 50,
    branchPage: 2, query: "feat", branches: { items: [{ name: "feat/a", commit: { sha: "123" } }] } });
  await savePage(sameName, entry(gitlab, "team", "app"));
  reads.length = 0;
  const found = await savedRepositories([github, gitlab, { ...github }]);
  assert.deepEqual(reads, [path(github), path(gitlab)]);
  assert.deepEqual(structuredClone(found.map(item => item.repo)), [second, first, sameName, nested]);
  for (const { repo, state } of found) {
    assert.equal(repo.profile, repo.profile.kind === "github" ? github : gitlab);
    assert.deepEqual(state, await savedPage(repo));
  }
});

test("Returning to a cached tab saves its selection and preserves its refresh time", async () => {
  const { savePage, savedPage, savedRepositories } = storage();
  const repo = { profile: github, owner: "team", repo: "app" };
  const open = { ...entry(github, "team", "app"), list: { items: [{ number: 1 }, { number: 2 }] },
    pr: { number: 2 } };
  const closed = { ...entry(github, "team", "app"), filter: "closed", updatedAt: 40 };
  await savePage(repo, closed);
  await savePage(repo, { ...open, viewedAt: 60 });
  await savePage(repo, { ...closed, updatedAt: 50 });
  const saved = await savedPage(repo);
  assert.equal(saved.filter, "open");
  assert.equal(saved.pr.number, 2);
  assert.equal(saved.updatedAt, 30);
  assert.equal(saved.viewedAt, 60);
  assert.deepEqual((await savedRepositories([github]))[0].state, saved);

  await savePage(repo, { ...closed, updatedAt: 70, viewedAt: 40 });
  await savePage(repo, { ...open, viewedAt: 65 });
  assert.equal((await savedPage(repo)).filter, "closed");
});

test("Invalid visit times are ignored when reading, ordering and writing snapshots", async () => {
  const { files, savePage, savedPage } = storage();
  const repo = { profile: github, owner: "team", repo: "app" };
  const open = entry(github, "team", "app");
  files.set(path(github), snapshot([{ ...open, viewedAt: "1000" }]));
  assert.equal((await savedPage(repo)).viewedAt, undefined);
  await savePage(repo, { ...open, updatedAt: 40, viewedAt: { token: "untrusted" } });
  assert.equal((await savedPage(repo)).updatedAt, 40);
  assert.doesNotMatch(files.get(path(github)), /viewedAt|untrusted/);
});

test("Discovery ignores stale accounts, invalid paths, broken pages and duplicate keys", async () => {
  const { files, savedRepositories } = storage();
  const valid = entry(gitlab, "team/sub", "app");
  files.set(path(gitlab), snapshot([
    null, {}, { key: 123 }, { key: "{" }, { ...valid, key: JSON.stringify(["gitlab"]) },
    ...[{ kind: "github" }, { site: "https://old.example.org" }, { api: "https://api.example.org/old" }]
      .map(change => entry({ ...gitlab, ...change }, "team", "old")),
    ...[["a//b", "c"], ["../org", "app"], ["org", "sub/app"], ["org", ".."], [null, "app"],
      ["team", 3], ["team", ""], ["team", "a%2Fb"], ["https://git.example.org", "app"]]
      .map(([owner, name]) => entry(gitlab, owner, name)),
    { ...entry(gitlab, "team", "mismatch"), info: { full_name: "team/other" } },
    { ...entry(gitlab, "team", "broken"), list: { items: [{ number: -1 }] } },
    { ...valid, profile: github, remote: "origin", username: "untrusted", token: "untrusted" },
    { ...valid, updatedAt: 1 },
  ]));
  files.set(path(github), snapshot([entry(github, "team/sub", "app")]));
  const found = await savedRepositories([github, gitlab]);
  assert.equal(found.length, 1);
  assert.deepEqual(structuredClone(found[0].repo), { profile: gitlab, owner: "team/sub", repo: "app" });
  assert.equal(found[0].state.updatedAt, 30);
  assert.doesNotMatch(JSON.stringify(found), /untrusted|origin/);
});

test("Discovery only touches configured review files and tolerates unreadable or unknown formats", async () => {
  const { files, reads, savedRepositories } = storage();
  const broken = [new Error("unreadable"), null, "{", '{"version":1,"pages":{}}',
    JSON.stringify({ version: 2, pages: [entry(github, "team", "old")] })]
    .map((data, i) => {
      const profile = { ...github, slot: "unused_0" + i };
      files.set(path(profile), data);
      return profile;
    });
  files.set(path(gitlab), snapshot([entry(gitlab, "team", "app")]));
  const found = await savedRepositories([null, { ...github, slot: "../escape" }, { ...github, slot: undefined },
    ...broken, gitlab]);
  assert.deepEqual(reads, [...broken, gitlab].map(path));
  assert.equal(found.length, 1);
  assert.equal(found[0].repo.profile, gitlab);
});
