import { exec, window } from "herdr";
import { localWindows, powershell, chunkArgs } from "./powershell.js";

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

export function suggestCopyName(name, dir = false) {
  const base = String(name ?? "").trim();
  if (!base) return "copy";
  if (dir) return `${base} copy`;
  const dot = base.lastIndexOf(".");
  if (dot > 0) return `${base.slice(0, dot)} copy${base.slice(dot)}`;
  return `${base} copy`;
}

export async function duplicatePath(from, to, on) {
  if (localWindows(on)) return powershell(`param($from, $to)
    if (Test-Path -LiteralPath $to) { throw 'already exists' }
    $parent = [IO.Path]::GetDirectoryName($to)
    if ($parent) { [void] [IO.Directory]::CreateDirectory($parent) }
    Copy-Item -LiteralPath $from -Destination $to -Recurse`, [from, to]);
  ok(await sh('[ ! -e "$2" ] || { echo "already exists" >&2; exit 1; }; mkdir -p -- "$(dirname -- "$2")" && cp -R -- "$1" "$2"', [from, to], on));
}

// Moves or copies a batch into one folder in a single call: the folder is "$1"
// and every path follows as a positional argument, so no name is shell text.
// A name already sitting in the folder is skipped, never overwritten.
const COPY_MANY = `d=$1; shift
code=0
for p in "$@"; do
  name=\${p##*/}
  if [ -e "$d/$name" ]; then printf 'skip %s\\n' "$name"; code=2; continue; fi
  if cp -R -- "$p" "$d/"; then printf 'done %s\\n' "$name"; else code=1; fi
done
exit $code`;
const MOVE_MANY = `d=$1; shift
code=0
for p in "$@"; do
  name=\${p##*/}
  if [ -e "$d/$name" ]; then printf 'skip %s\\n' "$name"; code=2; continue; fi
  if mv -- "$p" "$d/"; then printf 'done %s\\n' "$name"; else code=1; fi
done
exit $code`;
const TRASH_MANY = `code=0
for p in "$@"; do
  if [ -x /usr/bin/trash ]; then /usr/bin/trash -- "$p" || code=1
  elif command -v gio >/dev/null 2>&1; then gio trash -- "$p" || code=1
  else echo "Trash is unavailable" >&2; exit 1
  fi
done
exit $code`;
const RM_MANY = `code=0
for p in "$@"; do rm -rf -- "$p" || code=1; done
exit $code`;

const count = (stdout) => {
  const lines = String(stdout ?? "").split("\n").filter(Boolean);
  const skipped = lines.filter((l) => l.startsWith("skip ")).length;
  return { done: lines.filter((l) => l.startsWith("done ")).length, skipped };
};

async function batchInto(verb, paths, dest, on) {
  const list = (paths ?? []).filter(Boolean);
  if (!list.length || !dest) return { done: 0, skipped: 0 };
  if (localWindows(on)) {
    const out = await powershell(verb === "copy" ? `param($d, [string[]]$paths)
      foreach ($p in $paths) {
        $name = [IO.Path]::GetFileName($p)
        if (Test-Path -LiteralPath (Join-Path $d $name)) { Write-Output "skip $name"; continue }
        Copy-Item -LiteralPath $p -Destination $d -Recurse
        Write-Output "done $name"
      }` : `param($d, [string[]]$paths)
      foreach ($p in $paths) {
        $name = [IO.Path]::GetFileName($p); $to = Join-Path $d $name
        if (Test-Path -LiteralPath $to) { Write-Output "skip $name"; continue }
        if ([IO.Directory]::Exists($p)) { [IO.Directory]::Move($p, $to) } else { [IO.File]::Move($p, $to) }
        Write-Output "done $name"
      }`, [dest, ...list]);
    return count(out);
  }
  const r = await exec("sh", ["-c", verb === "copy" ? COPY_MANY : MOVE_MANY, "herdr-ade", dest, ...list], { on });
  if (r.code !== 0 && r.code !== 2) throw new Error((r.stderr || r.stdout).trim() || `exit ${r.code}`);
  return count(r.stdout);
}

/** Copies every path into `dest`, skipping names that are already there. */
export const copyInto = (paths, dest, on = null) => batchInto("copy", paths, dest, on);

/** Moves every path into `dest`, skipping names that are already there. */
export const moveInto = (paths, dest, on = null) => batchInto("move", paths, dest, on);

/** Sends every path to the trash in one batched call on POSIX or local Windows. */
export async function removeMany(paths, on = null) {
  const list = (paths ?? []).filter(Boolean);
  if (!list.length) return 0;
  if (localWindows(on)) {
    for (const chunk of chunkArgs(list, 50, 20_000)) {
      await powershell(`$paths = @($args)
        Add-Type -AssemblyName Microsoft.VisualBasic
        foreach ($p in $paths) {
          if (Test-Path -LiteralPath $p -PathType Container) {
            [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($p, 'OnlyErrorDialogs', 'SendToRecycleBin')
          } else {
            [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($p, 'OnlyErrorDialogs', 'SendToRecycleBin')
          }
        }`, chunk);
    }
    return list.length;
  }
  ok(await exec("sh", ["-c", TRASH_MANY, "herdr-ade", ...list], { on }));
  return list.length;
}

/** Deletes every path for good in one batched call, the fallback after the trash refused. */
export async function removeManyPermanently(paths, on = null) {
  const list = (paths ?? []).filter(Boolean);
  if (!list.length) return 0;
  if (localWindows(on)) {
    for (const chunk of chunkArgs(list, 50, 20_000)) {
      await powershell(`$paths = @($args)
        foreach ($p in $paths) { Remove-Item -LiteralPath $p -Recurse -Force }`, chunk);
    }
    return list.length;
  }
  ok(await exec("sh", ["-c", RM_MANY, "herdr-ade", ...list], { on }));
  return list.length;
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
