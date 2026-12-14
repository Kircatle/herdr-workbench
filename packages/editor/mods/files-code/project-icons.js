// Bundled with both Herdr mods. Both read the same vscode-icons theme and SVGs.
import { appHome, readTextFile } from "herdr";

const directory = "mods/files-code/assets/vscode-icons/";
let theme;
const files = new Map();

export function loadProjectIcons(cx) {
  if (theme) return;
  cx.spawn(async cx => {
    const source = await readTextFile(appHome() + "/" + directory + "theme.json");
    if (!source) return;
    const data = JSON.parse(source);
    data.patterns = data.patterns.map(([pattern, icon]) => [new RegExp(pattern), icon]);
    theme = data;
    cx.notify();
  });
}

const get = (map, key) => Object.prototype.hasOwnProperty.call(map, key) ? map[key] : null;

function suffixIcon(extensions, name) {
  // A compound extension such as d.ts takes precedence over ts.
  for (let dot = name.indexOf("."); dot >= 0; dot = name.indexOf(".", dot + 1)) {
    const icon = get(extensions, name.slice(dot + 1));
    if (icon) return icon;
  }
  return null;
}

function fileIcon(path, name) {
  const slash = path.lastIndexOf("/");
  const parentFile = path.slice(path.lastIndexOf("/", slash - 1) + 1);
  const exact = get(theme.fileNames, parentFile) || get(theme.fileNames, name) || get(theme.languageNames, name);
  if (exact) return exact;
  const extension = suffixIcon(theme.fileExtensions, name);
  if (extension) return extension;
  return theme.patterns.find(([pattern]) => pattern.test(path))?.[1]
    || suffixIcon(theme.languageExtensions, name)
    || "default_file";
}

export function projectIcon(path, dark, folder = false, open = false) {
  path = path.replace(/\\/g, "/").toLowerCase();
  const name = path.slice(path.lastIndexOf("/") + 1);
  let icon;
  if (folder) {
    icon = (theme && get(theme.folderNames, name)) || "default_folder";
    if (open) icon += "_opened";
  } else if (theme) {
    icon = files.get(path);
    if (!icon) {
      icon = fileIcon(path, name);
      if (files.size >= 5000) files.clear();
      files.set(path, icon);
    }
  } else {
    icon = "default_file";
  }
  if (!dark && theme) icon = get(theme.light, icon) || icon;
  return directory + icon + ".svg";
}
