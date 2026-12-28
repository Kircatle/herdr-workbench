import test from "node:test";
import assert from "node:assert/strict";
import { events, functionsFrom } from "./mod-view.mjs";
import { account, parseRemote, resolveRemote, services } from "../packages/gitverse/mods/gitverse/hosts.js";

const mod = new URL("../packages/gitverse/mods/gitverse/rail.js", import.meta.url);
const originMod = new URL("origins.js", mod);
const remote = (url, name = "origin") => ({ ...parseRemote(url), remote: name });

function setup() {
  const { cx, settle } = events();
  const state = { saved: [], change: 0, context: { cwd: "/repo", on: null }, remotes: [], reads: 0 };
  const data = new Map();
  const shared = key => key === "git-accounts.changed" ? state.change : data.get(key);
  const origins = functionsFrom(originMod, {
    shared, setShared: (key, value) => data.set(key, value),
    repositories() { state.reads++; return state.remotes; },
  }, ["cachedOrigin", "originSnapshot", "formatTimestamp"]);
  const { Rail } = functionsFrom(mod, {
    ...origins, resolveRemote, services, projectContext: () => state.context, shared,
    readAccounts: async () => ({ saved: state.saved }),
    checking: () => false, nextCommand: () => new Promise(() => {}),
  }, ["Rail"]);
  // The palette listener has the same lifetime as the mounted rail.
  const rail = new Rail({ spawn() {}, timer: { every: assert.fail } });
  const detect = () => rail.detect(cx);
  return { state, rail, detect, settle, ...origins };
}

test("The rail resolves accounts from cached origin, with no polling or Git calls on account changes", async () => {
  const { state, rail, detect, settle, originSnapshot } = setup();
  state.remotes = [remote("git@github.com:acme/test.git", "upstream"),
    remote("ssh://git@bb.example.org:7999/TEAM/main.git")];
  detect(); detect();
  await settle();
  assert.equal(state.reads, 1);
  assert.equal(rail.repo, null);
  state.saved = [account({ kind: "server", site: "https://git.example.org/bitbucket", ssh: "bb.example.org:7999" })];
  state.change++;
  detect();
  await settle();
  assert.equal(rail.repo.profile.kind, "server");
  assert.equal(rail.repo.owner, "TEAM");
  state.remotes = [remote("git@gitlab.com:studio/site/test.git")];
  detect();
  assert.equal(rail.repo.profile.kind, "server");
  assert.equal(state.reads, 1);
  const refreshed = await originSnapshot(state.context, true);
  detect();
  await settle();
  assert.equal(rail.repo.profile.kind, "gitlab");
  assert.equal(rail.updatedAt, refreshed.updatedAt);
  assert.equal(state.reads, 2);
  state.context = null;
  detect();
  assert.equal(rail.repo, null);
});

test("Switching to known projects immediately restores the button and preserves empty results", async () => {
  const { state, rail, detect, settle, originSnapshot } = setup();
  state.remotes = [remote("git@github.com:org/app.git")];
  const local = state.context;
  detect();
  await Promise.all([originSnapshot(local), settle()]);
  assert.equal(state.reads, 1);
  assert.equal(rail.repo.repo, "app");
  state.context = { ...local, on: "other" };
  state.remotes = [];
  detect();
  await settle();
  assert.equal(rail.repo, null);
  state.context = local;
  detect();
  assert.equal(rail.repo.repo, "app");
  state.context = { ...local, on: "other" };
  detect();
  assert.equal(rail.repo, null);
  await settle();
  assert.equal(state.reads, 2);
});

test("A late Git response cannot restore the button for a previous project or machine", async () => {
  const { state, rail, detect, settle } = setup();
  let finish;
  state.remotes = new Promise(resolve => { finish = resolve; });
  detect();
  state.context.on = "another";
  state.remotes = [remote("git@github.com:team/app.git")];
  detect();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(rail.repo.profile.kind, "github");
  finish([remote("git@gitverse.ru:team/app.git")]);
  await settle();
  assert.equal(rail.repo.profile.kind, "github");
  state.context.cwd = "/empty";
  state.remotes = [];
  detect();
  assert.equal(rail.repo, null);
  await settle();
  assert.equal(rail.repo, null);
});

test("A review can open in a covered window without waiting for a render", async () => {
  let send, ready;
  const drained = new Promise(resolve => { ready = resolve; });
  const { Rail } = functionsFrom(mod, {
    checking: () => false, nextCommand: () => new Promise(resolve => { send = resolve; }),
  }, ["Rail"]);
  const worker = { spawn: fn => fn(worker) };
  const rail = new Rail(worker);
  rail.reviews = { drain: ready };
  send("open_space");
  assert.equal(await drained, worker);
});
