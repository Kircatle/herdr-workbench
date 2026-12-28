import { shared } from "herdr";

export const rulesKey = "worktree-code.rules";
export const defaultRules = () => ({ copy: [".env"], link: [".venv", "venv"] });

// Validate the two lists together. A linked parent must never become a
// destination for a later copy, regardless of rule order or filesystem case.
export function checkedRules(value) {
  if (value == null) return defaultRules();
  if (!Array.isArray(value.copy) || !Array.isArray(value.link) || Object.keys(value).length !== 2)
    throw new Error("Expected separate copy and link lists.");
  if (value.copy.length + value.link.length > 64) throw new Error("Use at most 64 paths across both lists.");
  const result = { copy: [], link: [] }, paths = new Set();
  for (const mode of ["copy", "link"]) {
    for (const path of value[mode]) {
      const label = (mode === "copy" ? "Copy" : "Link") + " path " + (result[mode].length + 1);
      if (typeof path !== "string" || !path || /^[a-z]:|^[~/]|[\\\x00-\x1f\x7f]/i.test(path))
        throw new Error(label + " must be relative to the project root. Use / between folders.");
      const key = path.normalize("NFC").toUpperCase().toLowerCase(), parts = key.split("/");
      if (parts.some(p => !p || p !== p.trim()))
        throw new Error(label + " has an empty name or spaces at the start or end of a name.");
      if (parts.some(p => p === "." || p === ".." || p === ".git"))
        throw new Error(label + " cannot include “.”, “..” or “.git”.");
      if (mode === "link" && parts.includes(".env"))
        throw new Error("Keep .env independent. Move it to Copy or leave it out.");
      if (paths.has(key)) throw new Error(label + " repeats another path. List each path only once.");
      for (const other of paths) {
        if (key.startsWith(other + "/") || other.startsWith(key + "/"))
          throw new Error(label + " overlaps another path. Choose the folder or its contents.");
      }
      paths.add(key);
      result[mode].push(path);
    }
  }
  if (JSON.stringify(result).length > 8192) throw new Error("The lists are too long. Shorten or remove some paths.");
  return result;
}

export function rules() {
  try { return checkedRules(shared(rulesKey)); }
  // Corrupted settings must never re-enable copying credentials or linking.
  catch { return { copy: [], link: [] }; }
}
