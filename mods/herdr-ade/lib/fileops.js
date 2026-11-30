import { exec, window } from "herdr";
import { localWindows, powershell } from "./powershell.js";

const sh = (script, args, on) => exec("sh", ["-c", script, "herdr-ade", ...args], { on });
const ok = (r) => { if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || `exit ${r.code}`); };

// Translates a path on `on` to a path the local OS file manager or default app can open.
// Supports local paths on every OS and WSL paths when Herdr runs on Windows.
export async function resolveHostPath(path, on = null) {
  if (!path) return null;
  if (!on) return path;
  if ((window()?.platform ?? "linux") !== "windows") return null;
  const converted = await exec("wslpath", ["-w", path], { on, timeout: 5000 }).catch(() => null);
  if (converted?.code === 0 && converted.stdout.trim()) return converted.stdout.trim();
  const distroRes = await exec("printenv", ["WSL_DISTRO_NAME"], { on, timeout: 5000 }).catch(() => null);
  const distro = distroRes?.code === 0 ? distroRes.stdout.trim() : "";
  if (!distro) return null;
  const clean = String(path).replace(/^\/+/, "").replace(/\//g, "\\");
  return clean ? `\\\\wsl.localhost\\${distro}\\${clean}` : `\\\\wsl.localhost\\${distro}`;
}

export async function ensureFolder(path, on = null) {
  if (localWindows(on)) return powershell("param($p) [void] [IO.Directory]::CreateDirectory($p)", [path]);
  ok(await exec("mkdir", ["-p", "--", path], { on }));
}

// True when `path` is an existing regular file on `on`'s machine. The path is
// a positional argument, never part of the shell source (or a PowerShell
// literal only), so filenames cannot run commands.
export async function fileExists(path, on = null) {
  if (localWindows(on)) {
    const out = await powershell("param($p) if (Test-Path -LiteralPath $p -PathType Leaf) { 'true' } else { 'false' }", [path], { timeout: 5000 });
    return out.trim() === "true";
  }
  const r = await exec("sh", ["-c", '[ -f "$1" ]', "herdr-ade", path], { on, timeout: 5000 });
  return r.code === 0;
}

export async function createFile(path, on) {
  if (localWindows(on)) return powershell(`param($p)
    [void] [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($p))
    ([IO.File]::Open($p, [IO.FileMode]::CreateNew)).Dispose()`, [path]);
  ok(await sh('mkdir -p -- "$(dirname -- "$1")" && (set -C; : > "$1")', [path], on));
}

export async function createFolder(path, on) {
  if (localWindows(on)) return powershell(`param($p)
    if (Test-Path -LiteralPath $p) { throw 'already exists' }
    [void] [IO.Directory]::CreateDirectory($p)`, [path]);
  ok(await sh('[ ! -e "$1" ] || { echo "already exists" >&2; exit 1; }; mkdir -p -- "$1"', [path], on));
}

export async function rename(from, to, on) {
  if (localWindows(on)) return powershell(`param($from, $to)
    [void] [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($to))
    if ([IO.Directory]::Exists($from)) { [IO.Directory]::Move($from, $to) }
    else { [IO.File]::Move($from, $to) }`, [from, to]);
  ok(await sh('[ ! -e "$2" ] || { echo "already exists" >&2; exit 1; }; mkdir -p -- "$(dirname -- "$2")" && mv -- "$1" "$2"', [from, to], on));
}

export async function remove(path, on) {
  if (localWindows(on)) return powershell(`param($p)
    Add-Type -AssemblyName Microsoft.VisualBasic
    if (Test-Path -LiteralPath $p -PathType Container) {
      [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($p, 'OnlyErrorDialogs', 'SendToRecycleBin')
    } else {
      [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($p, 'OnlyErrorDialogs', 'SendToRecycleBin')
    }`, [path]);
  ok(await sh('if [ -x /usr/bin/trash ]; then /usr/bin/trash -- "$1"; elif command -v gio >/dev/null 2>&1; then gio trash -- "$1"; else echo "Trash is unavailable" >&2; exit 1; fi', [path], on));
}

// Deletes for good: offered only after the trash refused.
export async function removePermanently(path, on) {
  if (localWindows(on)) return powershell("param($p) Remove-Item -LiteralPath $p -Recurse -Force", [path]);
  ok(await sh('rm -rf -- "$1"', [path], on));
}

// Opens a file with the system's default app (local paths, plus WSL paths on Windows).
export async function openDefault(path, on = null) {
  const target = await resolveHostPath(path, on);
  if (!target) throw new Error("Cannot open this remote path in a local app");
  const p = window()?.platform;
  if (p === "macos") return exec("open", [target]);
  if (p === "windows") return powershell("param($p) Invoke-Item -LiteralPath $p", [target.replace(/\//g, "\\")]);
  return exec("xdg-open", [target]);
}

export const parentOf = (path) => path.replace(/[\\/][^\\/]*$/, "");
