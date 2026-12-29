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

// True when `path` is an existing file, directory, or symlink on `on`'s machine.
export async function pathExists(path, on = null) {
  if (localWindows(on)) {
    const out = await powershell("param($p) if (Test-Path -LiteralPath $p) { 'true' } else { 'false' }", [path], { timeout: 5000 });
    return out.trim() === "true";
  }
  const r = await exec("sh", ["-c", '[ -e "$1" ] || [ -L "$1" ]', "herdr-ade", path], { on, timeout: 5000 });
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
    if (Test-Path -LiteralPath $to) { throw 'already exists' }
    $parent = [IO.Path]::GetDirectoryName($to)
    if ($parent) { [void] [IO.Directory]::CreateDirectory($parent) }
    if ([IO.Directory]::Exists($from)) { [IO.Directory]::Move($from, $to) }
    else { [IO.File]::Move($from, $to) }`, [from, to]);
  ok(await sh('[ ! -e "$2" ] && [ ! -L "$2" ] || { echo "already exists" >&2; exit 1; }; mkdir -p -- "$(dirname -- "$2")" && mv -- "$1" "$2"', [from, to], on));
}

export function suggestCopyName(name, dir = false) {
  const base = String(name ?? "").trim();
  if (!base) return "copy";
  if (dir) return `${base} copy`;
  const dot = base.lastIndexOf(".");
  if (dot > 0) return `${base.slice(0, dot)} copy${base.slice(dot)}`;
  return `${base} copy`;
}

export function copyName(base, dir = false, n = 0) {
  const name = String(base ?? "").trim() || "copy";
  if (n <= 0) return name;
  if (n === 1) return suggestCopyName(name, dir);
  if (dir) return `${name} copy ${n}`;
  const dot = name.lastIndexOf(".");
  if (dot > 0) return `${name.slice(0, dot)} copy ${n}${name.slice(dot)}`;
  return `${name} copy ${n}`;
}

export const joinDest = (dest, name) => (dest.endsWith("/") || dest.endsWith("\\") ? `${dest}${name}` : `${dest}/${name}`);
export const isExistsError = (e) => /already exists/i.test(String(e?.message ?? e));
const MAX_COPY_NAMES = 1000;
const MAX_COPY_RETRIES = 20;

const normCompare = (p, windows = false) => {
  const s = String(p ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
  return windows ? s.toLowerCase() : s;
};
const normAncestor = (p, windows = false) => {
  const raw = String(p ?? "").replace(/\\/g, "/");
  const s = raw.length > 1 ? raw.replace(/\/+$/, "") : raw;
  return windows ? s.toLowerCase() : s;
};

/** Drops items whose ancestor (or exact duplicate) is already in the list. */
export function distinctParents(items, { windows = false } = {}) {
  const entries = (items ?? []).filter((it) => it?.path).map((it) => ({ it, norm: normAncestor(it.path, windows) }));
  const sorted = [...entries].sort((a, b) => a.norm.length - b.norm.length);
  const kept = [];
  for (const { norm } of sorted) {
    const covered = kept.some((k) => norm === k || (k === "/" ? norm.startsWith("/") : norm.startsWith(k + "/")));
    if (!covered) kept.push(norm);
  }
  const keepSet = new Set(kept);
  const emitted = new Set();
  return entries.filter(({ norm }) => {
    if (!keepSet.has(norm) || emitted.has(norm)) return false;
    emitted.add(norm);
    return true;
  }).map(({ it }) => it);
}

/** Advances the counter past `tried` so a race retry never re-tries the same name. */
export function nextNameStart(base, dir, tried, start = 0) {
  for (let n = start; n < MAX_COPY_NAMES; n++) {
    if (copyName(base, dir, n) === tried) return n + 1;
  }
  return start + 1;
}

/** Returns the first unused name in `dest` (`name`, `name copy.ext`, `name copy 2.ext`, …). */
export async function freeName(dest, base, dir = false, on = null, start = 0) {
  for (let n = start; n < MAX_COPY_NAMES; n++) {
    const name = copyName(base, dir, n);
    if (!(await pathExists(joinDest(dest, name), on))) return name;
  }
  throw new Error(`No free name for ${base}`);
}

/** Copies or moves items on one machine, auto-renaming collisions instead of overwriting. */
export async function transferPaths(items, dest, mode, on = null, opts = {}) {
  const list = (items ?? []).filter((it) => it?.path);
  const done = [], failed = [], pairs = [];
  let cancelled = false;
  const { onProgress, shouldStop } = opts ?? {};
  const windows = localWindows(on);
  const destBase = normCompare(dest, windows);
  for (let idx = 0; idx < list.length; idx++) {
    if (shouldStop?.()) { cancelled = true; break; }
    const src = list[idx].path, dir = Boolean(list[idx].dir);
    if (mode === "cut" && normCompare(parentOf(src), windows) === destBase) {
      done.push({ path: src, dir });
      continue;
    }
    const base = src.split(/[\\/]/).pop() || src;
    onProgress?.({ index: idx + 1, total: list.length, name: base, leg: null, phase: "transfer" });
    let start = 0;
    for (let attempt = 0; attempt < MAX_COPY_RETRIES; attempt++) {
      let name;
      try {
        name = await freeName(dest, base, dir, on, start);
        const to = joinDest(dest, name);
        await (mode === "cut" ? rename(src, to, on) : duplicatePath(src, to, on));
        done.push({ path: to, dir });
        pairs.push({ from: src, to, dir });
        break;
      } catch (e) {
        if (name && isExistsError(e) && attempt + 1 < MAX_COPY_RETRIES) {
          start = nextNameStart(base, dir, name, start);
          continue;
        }
        failed.push({ path: src, error: String(e?.message ?? e) });
        break;
      }
    }
  }
  return { done, failed, pairs, cancelled };
}

export async function duplicatePath(from, to, on) {
  if (localWindows(on)) return powershell(`param($from, $to)
    if (Test-Path -LiteralPath $to) { throw 'already exists' }
    $parent = [IO.Path]::GetDirectoryName($to)
    if ($parent) { [void] [IO.Directory]::CreateDirectory($parent) }
    Copy-Item -LiteralPath $from -Destination $to -Recurse`, [from, to]);
  ok(await sh('[ ! -e "$2" ] && [ ! -L "$2" ] || { echo "already exists" >&2; exit 1; }; mkdir -p -- "$(dirname -- "$2")" && cp -R -- "$1" "$2"', [from, to], on));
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

const parseBatch = (stdout, list, dest, detailed = false) => {
  const lines = String(stdout ?? "").split("\n").map((l) => l.replace(/\r$/, "")).filter(Boolean);
  const doneNames = lines.filter((l) => l.startsWith("done ")).map((l) => l.slice(5));
  const skipped = lines.filter((l) => l.startsWith("skip ")).length;
  if (!detailed) return { done: doneNames.length, skipped };
  const pool = list.map((p) => ({
    from: p,
    base: p.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || p,
    used: false,
  }));
  const items = [];
  for (const name of doneNames) {
    const match = pool.find((x) => !x.used && x.base === name);
    if (!match) continue;
    match.used = true;
    items.push({ from: match.from, to: joinDest(dest, name) });
  }
  return { done: doneNames.length, skipped, items };
};

async function batchInto(verb, paths, dest, on, opts = {}) {
  const list = (paths ?? []).filter(Boolean);
  const detailed = Boolean(opts?.detailed);
  if (!list.length || !dest) return detailed ? { done: 0, skipped: 0, items: [] } : { done: 0, skipped: 0 };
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
    return parseBatch(out, list, dest, detailed);
  }
  const r = await exec("sh", ["-c", verb === "copy" ? COPY_MANY : MOVE_MANY, "herdr-ade", dest, ...list], { on });
  if (r.code !== 0 && r.code !== 2) throw new Error((r.stderr || r.stdout).trim() || `exit ${r.code}`);
  return parseBatch(r.stdout, list, dest, detailed);
}

/** Copies every path into `dest`, skipping names that are already there. */
export const copyInto = (paths, dest, on = null, opts = {}) => batchInto("copy", paths, dest, on, opts);

/** Moves every path into `dest`, skipping names that are already there. */
export const moveInto = (paths, dest, on = null, opts = {}) => batchInto("move", paths, dest, on, opts);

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
