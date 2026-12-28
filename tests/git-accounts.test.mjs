import test from "node:test";
import assert from "node:assert/strict";
import { functionsFrom } from "./mod-view.mjs";
import { account, services } from "../packages/gitverse/mods/gitverse/hosts.js";

const source = new URL("../packages/gitverse/mods/gitverse/accounts.js", import.meta.url);
const home = "/test only", metadata = home + "/git-hosts.json", dir = home + "/git-hosts-private/";
const profile = { kind: "gitlab", site: "https://CORP.test:443/git/", username: "dev" };
const secret = "test+private.token";

function profileStore() {
  const files = new Map(), events = [], commands = [], failures = new Set();
  let number = 0;
  const host = {
    account, services, appHome: () => home,
    async readTextFile(path, options) {
      assert.equal(options, undefined);
      return files.get(path) ?? null;
    },
    async writeTextFile(path, text, expected) {
      if (failures.has("write") || (files.get(path) ?? null) !== expected) throw new Error("Stale " + text);
      files.set(path, text);
    },
    async exec(command, args, options) {
      assert.equal(options, undefined);
      assert.equal(command, "python3");
      assert.deepEqual(Array.from(args.slice(0, 3)), ["-I", home + "/mods/gitverse/credentials.py", home]);
      commands.push([...args]);
      const [, , , action, slot] = args;
      if (failures.has(action)) return { code: 1, stderr: "private" };
      let stdout = "";
      if (action === "allocate") {
        stdout = "slot_000" + ++number;
        files.set(dir + stdout, "");
      } else if (action === "remove") files.delete(dir + slot);
      else if (action === "check") stdout = files.has(dir + slot) ? "" : "missing";
      else assert.equal(action, "secure");
      return { code: 0, stdout };
    },
    setShared: (...args) => events.push(args),
  };
  return { ...functionsFrom(source, host, ["readAccounts", "saveAccount", "removeAccount", "credential"]),
    files, events, commands, failures };
}

test("Local Git account writes bind the private token to its normalized API and login", async () => {
  const db = profileStore();
  const initial = await db.readAccounts();
  assert.equal(initial.text, null);
  const updated = await db.saveAccount(initial, null, { ...profile, slot: "unexpected", token: secret }, secret);
  assert.equal(initial.saved.length, 0);
  const [entry] = updated.saved;
  assert.equal(entry.site, "https://corp.test/git");
  assert.notEqual(entry.slot, "unexpected");
  assert.deepEqual(JSON.parse(db.files.get(dir + entry.slot)), { kind: entry.kind, site: entry.site,
    api: "https://corp.test/git/api/v4", username: "dev", token: secret });
  assert.equal(await db.credential(entry), secret);
  assert.equal((await db.readAccounts()).text, updated.text);
  assert.equal(db.events.length, 1);
  assert.equal(db.events[0][0], "git-accounts.changed");
  assert.equal(typeof db.events[0][1], "number");
  assert.ok(!JSON.stringify([updated, db.commands, db.events]).includes(secret));
  const removed = await db.removeAccount(updated, entry);
  assert.equal(removed.saved.length, 0);
  assert.equal(await db.credential(entry), null);
  assert.equal(db.events.length, 2);
});

test("A blank token can retain an SSH alias edit but never a changed provider, API, site or login", async () => {
  const db = profileStore(), empty = await db.readAccounts();
  for (const value of ["", "  ", "two\ntokens"]) await assert.rejects(db.saveAccount(empty, null, profile, value), /token/);
  const config = await db.saveAccount(empty, null, profile, secret), [old] = config.saved;
  await assert.rejects(db.saveAccount(config, null, profile, "other"), /existing/);
  for (const change of [{ kind: "github" }, { site: "https://new.test" }, { api: "https://other.test" },
    { username: "other" }]) {
    await assert.rejects(db.saveAccount(config, old, { ...old, ...change }, ""), /token/);
    await assert.rejects(db.credential({ ...old, ...change }), /does not match/);
  }
  const edited = await db.saveAccount(config, old, { ...old, ssh: "alias:3333" }, "");
  assert.equal(edited.saved[0].slot, old.slot);
  assert.equal(await db.credential(edited.saved[0]), secret);
});

test("Concurrent saves and deletes retain the winning token and remove only the losing allocation", async () => {
  const db = profileStore();
  const config = await db.saveAccount(await db.readAccounts(), null, profile, secret);
  const [old] = config.saved;
  const updated = await db.saveAccount(config, old, profile, "new-token");
  await assert.rejects(db.saveAccount(config, old, profile, "conflict"), /Reopen/);
  await assert.rejects(db.removeAccount(config, old), /Reopen/);
  assert.equal(db.files.get(metadata), updated.text);
  assert.equal(await db.credential(updated.saved[0]), "new-token");
  assert.equal(db.files.size, 2);
  assert.equal(db.events.length, 2);
  assert.ok(!db.files.has(dir + old.slot));
});

test("Failed private writes leave no allocation, metadata or token in errors", async () => {
  for (const failure of ["write", "secure"]) {
    const db = profileStore();
    db.failures.add(failure);
    await assert.rejects(db.saveAccount(await db.readAccounts(), null, profile, secret),
      error => !error.message.includes(secret) && /private Git token/.test(error.message));
    assert.equal(db.files.size, 0);
    assert.equal(db.events.length, 0);
  }
});

test("Legacy gitverse.token is available only to the default unconfigured public service", async () => {
  const db = profileStore(), legacy = account({ kind: "gitverse", site: "https://gitverse.ru" });
  db.files.set(home + "/gitverse.token", secret + "\n");
  assert.equal(await db.credential(legacy), secret);
  for (const change of [{ site: "https://self.test" }, { api: "https://custom.test" }, { username: "someone" },
    { ssh: "other" }, { slot: "no_such_slot" }]) assert.equal(await db.credential({ ...legacy, ...change }), null);
  assert.equal(await db.credential(profile), null);
});

test("Broken settings, duplicate slots and malformed private files never leak data or overwrite settings", async () => {
  const db = profileStore(), entry = { ...profile, slot: "ordinary_slot" };
  for (const value of [secret, JSON.stringify({}), JSON.stringify([{ ...entry, slot: "../outside" }]),
    JSON.stringify([entry, { ...entry, site: "https://other.test" }])]) {
    db.files.set(metadata, value);
    await assert.rejects(db.readAccounts(), error => !error.message.includes(secret));
    assert.equal(db.files.get(metadata), value);
  }
  db.files.set(dir + entry.slot, "invalid " + secret);
  await assert.rejects(db.credential(entry), error => !error.message.includes(secret));
});

test("Failed cleanup after metadata commit reports a warning without losing the replacement", async () => {
  const db = profileStore();
  const config = await db.saveAccount(await db.readAccounts(), null, profile, secret);
  db.failures.add("remove");
  const updated = await db.saveAccount(config, config.saved[0], profile, "replacement");
  assert.match(updated.warning, /could not be removed/);
  assert.equal(await db.credential((await db.readAccounts()).saved[0]), "replacement");
});
