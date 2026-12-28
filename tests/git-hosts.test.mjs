import test from "node:test";
import assert from "node:assert/strict";
import { account, hosts, manualRepo, parseRemote, resolveRemote, webUrl } from "../packages/gitverse/mods/gitverse/hosts.js";

const gitverse = account({ kind: "gitverse", site: "https://gitverse.ru" });
const resolve = (url, saved = []) => resolveRemote(parseRemote(url), saved);

test("Git accounts normalize HTTPS endpoints and use the correct public and corporate API bases", () => {
  assert.deepEqual(Object.fromEntries(hosts([]).map(profile => [profile.kind, profile.api])), {
    gitverse: "https://api.gitverse.ru", github: "https://api.github.com",
    gitlab: "https://gitlab.com/api/v4", bitbucket: "https://api.bitbucket.org/2.0",
  });
  for (const [kind, suffix] of [["github", "/api/v3"], ["gitlab", "/api/v4"], ["server", "/rest"], ["gitverse", ""]]) {
    const profile = account({ kind, site: " HTTPS://Git.Corp:443/Platform/ " });
    assert.equal(profile.site, "https://git.corp/Platform");
    assert.equal(profile.api, profile.site + suffix);
  }
  const custom = account({ kind: "gitverse", site: "https://git.corp:8443", api: "https://API.corp/review/" });
  assert.equal(resolve("https://git.corp:8443/group/project.git", [custom]).profile.api, "https://api.corp/review");
  assert.equal(resolve("https://git.corp/group/project.git", [custom]), null);
});

test("Git account hosts reject userinfo, malformed domains, ambiguous ports and unsafe paths", () => {
  const profile = { kind: "gitlab", site: "https://git.example.org" };
  for (const value of ["http://host", "https://user:password@host", "https://", "https://host:0", "https://host:65536",
    "https://host:abc", "https://git .org", "https://host\\evil", "https://host/a//b", "https://host/../api",
    "https://host/%2e%2e", "https://host?q", "https://host/#fragment"]) {
    assert.throws(() => account({ ...profile, site: value }), /HTTPS/);
    assert.throws(() => account({ ...profile, api: value }), /HTTPS/);
  }
  for (const ssh of ["user@host", "host:0", "host:100000", "host/a"]) {
    assert.throws(() => account({ ...profile, ssh }), /SSH/);
  }
  assert.throws(() => account({ ...profile, kind: "bitbucket" }), /Data Center/);
  assert.throws(() => account({ ...profile, site: "https://github.com" }), /GitHub/);
  assert.throws(() => account({ ...profile, username: "name:secret" }), /login/);
  assert.throws(() => account({ ...profile, slot: "../secrets" }), /credential/);
});

test("Git remotes discard embedded credentials and never derive account settings from clone URLs", () => {
  const saved = account({ ...gitverse, username: "stored", slot: "saved_01" });
  const remote = parseRemote("https://alice:secret@GitVerse.ru:443/Team/my-repo.v2.git");
  assert.deepEqual(remote, { host: "gitverse.ru", scheme: "https", parts: ["Team", "my-repo.v2"] });
  assert.equal(resolveRemote(remote, [saved]).profile, saved);
  assert.equal(resolveRemote(remote, [saved]).username, "stored");
  for (const url of ["https://gitverse.ru.evil.test/a/b", "https://gitverse.ru@evil.test/a/b",
    "https://evil.test/gitverse.ru/a/b", "git@elsewhere:a/b.git"]) {
    assert.equal(resolve(url, [saved]), null);
  }
  for (const url of [null, "", "relative/path", "https://gitverse.ru/a/b?token", "https://gitverse.ru/a/b#id",
    "ssh://git@gitverse.ru:2222/a/b/../x", "https://gitverse.ru/a/b\nfake", "https://gitverse.ru/a/%2Fadmin",
    "https://gitverse.ru/%2e%2e/repo", "https://gitverse.ru/bad%/repo"]) assert.equal(parseRemote(url), null);
});

test("Manual repository input accepts GitVerse clone URLs, SSH and owner/repo without changing the account", () => {
  for (const url of [" Team/my-repo.v2 ", "https://gitverse.ru/Team/my-repo.v2/",
    "https://token@gitverse.ru/Team/my-repo.v2.git", "git@gitverse.ru:Team/my-repo.v2.git",
    "ssh://git@gitverse.ru:2222/Team/my-repo.v2.git", "ssh://git@gitverse.ru/Team/my-repo.v2"]) {
    const repo = manualRepo(url, gitverse, [gitverse]);
    assert.equal(repo.owner, "Team");
    assert.equal(repo.repo, "my-repo.v2");
    assert.equal(repo.profile, gitverse);
  }
  for (const value of ["", "owner", "a/..", "a/..git", "../repo", "a/%2E%2E", "a/b/c", "a/b?token", "a/b#id"]) {
    assert.equal(manualRepo(value, gitverse, []), null);
  }
});

test("GitLab nested groups use the longest exact web prefix and avoid ambiguous SSH aliases", () => {
  const base = account({ kind: "gitlab", site: "https://corp.test" });
  const nested = account({ kind: "gitlab", site: "https://corp.test/Dev", ssh: "company-git:2222" });
  const saved = [base, nested];
  const repo = resolve("https://corp.test/Dev/org/unit/app.git", saved);
  assert.equal(repo.owner, "org/unit");
  assert.equal(repo.repo, "app");
  assert.equal(repo.profile, nested);
  assert.equal(webUrl(repo, { number: 3 }), "https://corp.test/Dev/org/unit/app/-/merge_requests/3");
  assert.equal(resolve("https://corp.test/Developer/org/app.git", saved).profile, base);
  assert.equal(resolve("https://corp.test/Developer/org/app.git", [nested]), null);
  assert.equal(resolve("git@corp.test:org/unit/app.git", saved), null);
  assert.equal(resolve("ssh://git@company-git:2222/org/unit/app.git", saved).profile, nested);
  assert.equal(resolve("ssh://git@company-git:2223/org/unit/app.git", saved), null);
  assert.equal(resolve("https://company-git:2222/org/unit/app.git", saved), null);
  assert.equal(resolve("git@gitlab.com:org/unit/app.git").owner, "org/unit");
});

test("Bitbucket Data Center handles scm clone paths, personal repositories and SSH aliases", () => {
  const profile = account({ kind: "server", site: "https://corp.test/bitbucket", ssh: "build" });
  const project = resolve("https://corp.test/bitbucket/scm/PRJ/app.git", [profile]);
  assert.equal(webUrl(project, { number: 7 }), "https://corp.test/bitbucket/projects/PRJ/repos/app/pull-requests/7/overview");
  assert.equal(resolve("ssh://git@corp.test:7999/PRJ/app.git", [profile]).profile, profile);
  assert.equal(webUrl(resolve("git@build:~alex/app.git", [profile])), "https://corp.test/bitbucket/users/alex/repos/app/browse");
  assert.equal(resolve("ssh://git@altssh.bitbucket.org:443/team/repo.git").profile.kind, "bitbucket");
  assert.equal(resolve("ssh://git@ssh.github.com:443/team/repo.git").profile.kind, "github");
});

test("Only the configured provider and selected pull request determine web links", () => {
  const project = { profile: gitverse, owner: "Team", repo: "Ревью" };
  const root = "https://gitverse.ru/Team/" + encodeURIComponent(project.repo);
  assert.equal(webUrl(project), root);
  for (const number of [0, -1, 1.5, "../../other"]) assert.equal(webUrl(project, { number }), root);
  const canonical = webUrl(project, { number: 7 });
  const links = [root + "/pull/7", root + "/pulls/7"];
  assert.ok(links.includes(canonical));
  for (const html_url of links) assert.equal(webUrl(project, { number: 7, html_url }), html_url);
  for (const html_url of ["file:///tmp/test", "https://gitverse.ru.evil.test/Team/Repo/pulls/7",
    "https://gitverse.ru/Other/Repo/pulls/7", root + "/pull/8", root + "/pulls/7?redirect=elsewhere"]) {
    assert.equal(webUrl(project, { number: 7, html_url }), canonical);
  }
  assert.equal(webUrl(resolve("git@github.com:Team/Repo"), { number: 7 }), "https://github.com/Team/Repo/pull/7");
  assert.equal(webUrl(resolve("git@bitbucket.org:team/repo"), { number: 7 }), "https://bitbucket.org/team/repo/pull-requests/7");
});
