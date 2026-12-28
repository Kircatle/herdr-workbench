import { appHome, exec, readTextFile, setShared, writeTextFile } from "herdr";
import { account, services } from "./hosts.js";

const metadata = () => appHome() + "/git-hosts.json";
const file = slot => appHome() + "/git-hosts-private/" + slot;
const validSlot = slot => typeof slot === "string" && /^[a-z0-9_-]{8,64}$/.test(slot);
const validToken = value => typeof value === "string" && value && !/[\s\x00-\x1f\x7f]/.test(value);
const binding = ({ kind, site, api, username }) => ({ kind, site, api, username });
const matches = (a, b) => a?.kind === b.kind && a.site === b.site && a.api === b.api && a.username === b.username;

export async function readAccounts() {
  const text = await readTextFile(metadata());
  if (text == null) return { text: null, saved: [] };
  try {
    const saved = JSON.parse(text).map(account);
    const sites = new Set(), slots = new Set();
    for (const profile of saved) {
      if (sites.has(profile.site) || !validSlot(profile.slot) || slots.has(profile.slot))
        throw new Error();
      sites.add(profile.site);
      slots.add(profile.slot);
    }
    return { text, saved };
  } catch {
    throw new Error("Invalid git-hosts.json. Check Git accounts for duplicate sites or invalid entries.");
  }
}

// The local helper handles modes and slot names only. Herdr reads and writes
// the token locally without putting it in command arguments or shared state.
async function helper(action, slot) {
  const home = appHome();
  const args = ["-I", home + "/mods/gitverse/credentials.py", home, action];
  if (action !== "allocate") {
    if (!validSlot(slot)) throw new Error("Invalid credential reference.");
    args.push(slot);
  }
  const result = await exec("python3", args);
  if (result.code !== 0) throw new Error("Cannot access private Git credentials. Check file permissions.");
  return result.stdout.trim();
}

export async function credential(profile) {
  const entry = account(profile);
  if (!entry.slot) {
    if (entry.kind === "gitverse" && entry.site === services.gitverse.site && entry.api === services.gitverse.api &&
        !entry.username && !entry.ssh) return (await readTextFile(appHome() + "/gitverse.token"))?.trim() || null;
    return null;
  }
  if (await helper("check", entry.slot) === "missing") return null;
  const text = await readTextFile(file(entry.slot));
  if (text == null) return null;
  try {
    const record = JSON.parse(text);
    if (matches(record, entry) && validToken(record.token)) return record.token;
  } catch { /* A parser error can include part of the token. */ }
  throw new Error("The saved token does not match this Git account. Enter a new token.");
}

function find(saved, old) {
  const index = saved.findIndex(p => p.slot === old.slot && matches(old, p));
  if (index < 0) throw new Error("Git accounts changed. Reopen settings before editing.");
  return index;
}

async function commit(snapshot, saved, allocated, retired) {
  const text = JSON.stringify(saved, null, 2) + "\n";
  try {
    await writeTextFile(metadata(), text, snapshot.text);
  } catch {
    // The old slot still belongs to the last successful writer.
    if (allocated) await helper("remove", allocated);
    throw new Error("Could not save git-hosts.json. Reopen Git accounts to check for changes.");
  }
  setShared("git-accounts.changed", Date.now());
  const result = { text, saved };
  if (retired) {
    try { await helper("remove", retired); }
    catch { result.warning = "Git accounts updated. An old token file could not be removed from git-hosts-private."; }
  }
  return result;
}

export async function saveAccount(snapshot, old, next, token) {
  const saved = [...snapshot.saved];
  const index = old ? find(saved, old) : saved.length;
  const entry = account({ ...next, slot: undefined });
  if (saved.some((p, i) => i !== index && entry.site === p.site))
    throw new Error("This site already has a Git account. Edit the existing account.");

  const value = token.trim();
  if (!value) {
    if (!old || !matches(old, entry) || !old.slot) throw new Error("Enter a token for this Git account.");
    entry.slot = old.slot;
  } else {
    if (!validToken(value)) throw new Error("Enter a valid token without whitespace.");
    // Always rotate into a new file. Concurrent editors can never overwrite a
    // working token before winning the metadata compare-and-swap.
    entry.slot = await helper("allocate");
    if (!validSlot(entry.slot)) throw new Error("Could not create a private credential file.");
    try {
      await writeTextFile(file(entry.slot), JSON.stringify({ ...binding(entry), token: value }), "");
      await helper("secure", entry.slot);
    } catch {
      await helper("remove", entry.slot);
      throw new Error("Could not save the private Git token.");
    }
  }
  saved[index] = entry;
  return commit(snapshot, saved, value && entry.slot, value && old?.slot);
}

export async function removeAccount(snapshot, old) {
  const saved = [...snapshot.saved];
  saved.splice(find(saved, old), 1);
  return commit(snapshot, saved, null, old.slot);
}
