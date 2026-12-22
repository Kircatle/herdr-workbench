// Adapted from Herdr Power Tools file-explorer/ops.js (see NOTICE.txt).
// Workbench confirms removal in the tree and keeps all desktop calls local.
import { exec, settings, window } from "herdr";
import * as external from "./external-apps.js";

// Windows, outside Herdr's WSL mode (where `exec` runs in Linux and paths are Linux paths).
const windows = () => window()?.platform === "windows" && !settings()?.wsl;
const macos = () => window()?.platform === "macos";

// The Trash and the system's file clipboard: macOS's (AppKit) and Windows' (the Recycle Bin and
// File Explorer's clipboard, through PowerShell), for files on this computer.
export const canTrash = (on) => !on && (macos() || windows());
export const canShare = canTrash;

export const trashName = () => windows() ? "Recycle Bin" : "Trash";

// An absolute path of this computer: `/x`, or on Windows `C:\x`, `C:/x` or `\\server\share`.
const absolute = (p) => typeof p === "string" && (windows() ? /^(?:[a-z]:[\\/]|\\\\[^\\]+\\)/i.test(p) : p.startsWith("/"));

// A remote file may also exist on this Mac. Check the exact path locally, without reading
// the file or asking the remote machine. A folder at the same path doesn't count.
export async function hasLocalCopy(path) {
  if (!macos() || !absolute(path) || path.split("/").includes("..")) return false;
  return exec("/bin/test", ["-f", path], { timeout: 2000 }).then(r => r.code === 0, () => false);
}

// PowerShell: a literal string, and a script run with errors stopping it and UTF-8 out.
const psQuote = (s) => `'${s.replace(/['‘’‚‛]/g, "$&$&")}'`;
const powershell = (script) => exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
  `$ErrorActionPreference = 'Stop'; [Console]::OutputEncoding = [Text.Encoding]::UTF8; ${script}`], { timeout: 60000 });

// Refuse non-fixed drives. Ask Windows to warn if the item cannot be recycled.
const RECYCLE = (path) => `$p = [IO.Path]::GetFullPath(${psQuote(path)})
if (-not (Test-Path -LiteralPath $p)) { exit 18 }
$root = [IO.Path]::GetPathRoot($p)
if ($root.StartsWith('\\\\') -or (New-Object IO.DriveInfo $root).DriveType -ne 'Fixed') { exit 23 }
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class HerdrRecycleBin {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct Op { public IntPtr hwnd; public uint func; public string from; public string to; public ushort flags; public int aborted; public IntPtr mappings; public string title; }
  [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
  static extern int SHFileOperation(ref Op op);
  public static int Recycle(string path) {
    Op op = new Op();
    op.func = 3; // FO_DELETE
    op.from = path + "\\0"; // a list, ended by an empty name
    op.flags = 0x4 | 0x10 | 0x40 | 0x400 | 0x4000; // SILENT, NOCONFIRMATION, ALLOWUNDO, NOERRORUI, WANTNUKEWARNING
    int r = SHFileOperation(ref op);
    return r == 0 && op.aborted != 0 ? 1223 : r;
  }
}
'@
$r = [HerdrRecycleBin]::Recycle($p)
if ($r -eq 1223) { exit 24 }
if ($r -ne 0) { [Console]::Error.Write("Windows refused it (error $r)"); exit 1 }
`;

// Files on Windows' clipboard, as File Explorer puts them there and takes them (a file drop
// list): `write` replaces what it holds and prints "true", `read` prints the paths as JSON.
const WIN_CLIP_WRITE = (paths) => `Add-Type -AssemblyName System.Windows.Forms
$c = New-Object System.Collections.Specialized.StringCollection
${paths.map((p) => `[void]$c.Add([IO.Path]::GetFullPath(${psQuote(p)}))`).join("\n")}
[System.Windows.Forms.Clipboard]::SetFileDropList($c)
[Console]::Out.Write('true')`;
const WIN_CLIP_READ = `Add-Type -AssemblyName System.Windows.Forms
[Console]::Out.Write((ConvertTo-Json -Compress -InputObject @([System.Windows.Forms.Clipboard]::GetFileDropList())))`;

// Files on the clipboard, as Finder puts them there and takes them: `write <path>…` replaces
// what it holds, anything else prints the paths it holds as JSON. Text is not enough for this,
// and AppKit is reached through `osascript`, which asks no other app for anything.
const CLIP = 'ObjC.import("AppKit"); function run(argv) { const pb = $.NSPasteboard.generalPasteboard; '
  + 'if (argv[0] === "write") { pb.clearContents; const urls = $.NSMutableArray.alloc.init; '
  + 'for (const p of argv.slice(1)) urls.addObject($.NSURL.fileURLWithPath(p)); return String(pb.writeObjects(urls)); } '
  + 'const urls = pb.readObjectsForClassesOptions($.NSArray.arrayWithObject($.NSURL), $()), out = []; '
  + 'for (let i = 0; i < (urls.isNil() ? 0 : urls.count); i++) { const u = urls.objectAtIndex(i); if (u.isFileURL) out.push(ObjC.unwrap(u.path)); } '
  + 'return JSON.stringify(out); }';
const clip = (...args) => windows()
  ? powershell(args[0] === "write" ? WIN_CLIP_WRITE(args.slice(1)) : WIN_CLIP_READ)
  : exec("osascript", ["-l", "JavaScript", "-e", CLIP, ...args]);

export async function clipboardFiles(on) {
  if (!canShare(on)) throw new Error("The file clipboard is local only.");
  const result = await clip("read");
  if (result.code !== 0) throw new Error(result.stderr.trim() || "Could not read the clipboard.");
  const paths = JSON.parse(result.stdout || "[]");
  if (!Array.isArray(paths) || !paths.length || !paths.every(absolute))
    throw new Error("Copy files or folders to the clipboard first.");
  return paths;
}

export async function copyFiles(paths, on) {
  if (!canShare(on) || !paths.length || !paths.every(absolute)) throw new Error("Only local files can be copied to the file clipboard.");
  const result = await clip("write", ...paths);
  if (result.code !== 0 || result.stdout.trim() !== "true")
    throw new Error(result.stderr.trim() || "Could not copy the item.");
}

export async function trash(path, on) {
  if (!canTrash(on) || !absolute(path)) throw new Error("Only local items can be moved to the Trash.");
  const result = windows() ? await powershell(RECYCLE(path)) : await exec("/usr/bin/trash", [path]);
  if (result.code === 23) throw new Error("This drive has no Recycle Bin. Nothing was deleted.");
  if (result.code === 24) throw new Error("Nothing was deleted.");
  if (result.code !== 0) throw new Error(result.stderr.trim() || "Could not move the item to the " + trashName() + ".");
}

export async function openApp(app, target) {
  if (target.on) throw new Error("Only local items can be opened in desktop apps.");
  if (target.localCopy && !await hasLocalCopy(target.path)) throw new Error("Local copy unavailable.");
  const result = await external.open(app, target);
  if (result.error) throw new Error(result.error);
}
