import { exec, window } from "herdr";
import { localWindows, powershell, chunkArgs } from "./powershell.js";

const LONG_TIMEOUT = 600_000;
const sh = (script, args, on, options = {}) => exec("sh", ["-c", script, "herdr-ade", ...args], { on, ...options });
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
    $nf = ($from -replace '/', '\\').TrimEnd('\\')
    $nt = ($to -replace '/', '\\').TrimEnd('\\')
    $sameCi = [String]::Equals($nf, $nt, [StringComparison]::OrdinalIgnoreCase)
    $caseOnly = $sameCi -and -not [String]::Equals($nf, $nt, [StringComparison]::Ordinal)
    if (-not $caseOnly -and (Test-Path -LiteralPath $to)) { throw 'already exists' }
    $parent = [IO.Path]::GetDirectoryName($to)
    if ($parent) { [void] [IO.Directory]::CreateDirectory($parent) }
    if ([IO.Directory]::Exists($from)) {
      if ($caseOnly) {
        $tmp = Join-Path $parent ('.herdr-ade-ren-' + [Guid]::NewGuid().ToString('N'))
        [IO.Directory]::Move($from, $tmp)
        [IO.Directory]::Move($tmp, $to)
      } elseif ([IO.Path]::GetPathRoot($nf) -ine [IO.Path]::GetPathRoot($nt)) {
        Copy-Item -LiteralPath $from -Destination $to -Recurse
        Remove-Item -LiteralPath $from -Recurse -Force
      } else {
        [IO.Directory]::Move($from, $to)
      }
    } else {
      if (-not $caseOnly -and ([IO.Path]::GetPathRoot($nf) -ine [IO.Path]::GetPathRoot($nt))) {
        Copy-Item -LiteralPath $from -Destination $to
        Remove-Item -LiteralPath $from -Force
      } else {
        [IO.File]::Move($from, $to)
      }
    }`, [from, to], { timeout: LONG_TIMEOUT });
  ok(await sh('{ [ ! -e "$2" ] && [ ! -L "$2" ]; } || [ "$1" -ef "$2" ] || { echo "already exists" >&2; exit 1; }; mkdir -p -- "$(dirname -- "$2")" && mv -- "$1" "$2"', [from, to], on, { timeout: LONG_TIMEOUT }));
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
  const done = [], failed = [], pairs = [], unchanged = [];
  let cancelled = false;
  const { onProgress, shouldStop } = opts ?? {};
  const windows = localWindows(on);
  const destBase = normCompare(dest, windows);
  for (let idx = 0; idx < list.length; idx++) {
    if (shouldStop?.()) { cancelled = true; break; }
    const src = list[idx].path, dir = Boolean(list[idx].dir);
    if (mode === "cut" && normCompare(parentOf(src), windows) === destBase) {
      unchanged.push({ path: src, dir });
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
  return { done, failed, pairs, unchanged, cancelled };
}

export async function duplicatePath(from, to, on) {
  if (localWindows(on)) return powershell(`param($from, $to)
    if (Test-Path -LiteralPath $to) { throw 'already exists' }
    $parent = [IO.Path]::GetDirectoryName($to)
    if ($parent) { [void] [IO.Directory]::CreateDirectory($parent) }
    Copy-Item -LiteralPath $from -Destination $to -Recurse`, [from, to], { timeout: LONG_TIMEOUT });
  ok(await sh('[ ! -e "$2" ] && [ ! -L "$2" ] || { echo "already exists" >&2; exit 1; }; mkdir -p -- "$(dirname -- "$2")" && cp -R -- "$1" "$2"', [from, to], on, { timeout: LONG_TIMEOUT }));
}

// Moves or copies a batch into one folder in a single call: the folder is "$1"
// and every path follows as a positional argument, so no name is shell text.
// A name already sitting in the folder is skipped, never overwritten.
const COPY_MANY = `d=$1; shift
code=0; i=0
for p in "$@"; do
  name=\${p##*/}
  if [ -z "$name" ]; then printf 'fail %s\\n' "$i"; code=1; i=$((i+1)); continue; fi
  if [ -e "$d/$name" ] || [ -L "$d/$name" ]; then printf 'skip %s\\n' "$i"; [ "$code" -eq 0 ] && code=2; i=$((i+1)); continue; fi
  if cp -R -- "$p" "$d/"; then printf 'done %s\\n' "$i"; else printf 'fail %s\\n' "$i"; code=1; fi
  i=$((i+1))
done
exit $code`;
const MOVE_MANY = `d=$1; shift
code=0; i=0
for p in "$@"; do
  name=\${p##*/}
  if [ -z "$name" ]; then printf 'fail %s\\n' "$i"; code=1; i=$((i+1)); continue; fi
  if [ -e "$d/$name" ] || [ -L "$d/$name" ]; then printf 'skip %s\\n' "$i"; [ "$code" -eq 0 ] && code=2; i=$((i+1)); continue; fi
  if mv -- "$p" "$d/"; then printf 'done %s\\n' "$i"; else printf 'fail %s\\n' "$i"; code=1; fi
  i=$((i+1))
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

const stripTrailing = (p) => (/^[A-Za-z]:[\\/]+$/.test(p) ? p.slice(0, 3) : p.length > 1 ? p.replace(/[\\/]+$/, "") : p);

const parseBatch = (stdout, list, dest, detailed = false) => {
  const lines = String(stdout ?? "").split("\n").map((l) => l.replace(/\r$/, "")).filter(Boolean);
  let done = 0, skipped = 0, failed = 0;
  const items = [];
  for (const line of lines) {
    const sp = line.indexOf(" ");
    if (sp < 0) continue;
    const verb = line.slice(0, sp), idx = Number(line.slice(sp + 1));
    if (!Number.isInteger(idx) || idx < 0 || idx >= list.length) continue;
    if (verb === "done") {
      done++;
      if (detailed) {
        const from = list[idx];
        const base = from.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || from;
        items.push({ from, to: joinDest(dest, base) });
      }
    } else if (verb === "skip") skipped++;
    else if (verb === "fail") failed++;
  }
  if (!detailed) return failed ? { done, skipped, failed } : { done, skipped };
  return { done, skipped, failed, items };
};

async function batchInto(verb, paths, dest, on, opts = {}) {
  const list = (paths ?? []).filter(Boolean).map(stripTrailing);
  const detailed = Boolean(opts?.detailed);
  if (!list.length || !dest) return detailed ? { done: 0, skipped: 0, failed: 0, items: [] } : { done: 0, skipped: 0 };
  if (localWindows(on)) {
    const out = await powershell(verb === "copy" ? `param($d, [string[]]$paths)
      for ($i = 0; $i -lt $paths.Length; $i++) {
        $p = $paths[$i]
        try {
          $name = [IO.Path]::GetFileName($p)
          if (-not $name) { Write-Output "fail $i"; continue }
          if (Test-Path -LiteralPath (Join-Path $d $name)) { Write-Output "skip $i"; continue }
          Copy-Item -LiteralPath $p -Destination $d -Recurse
          Write-Output "done $i"
        } catch { Write-Output "fail $i" }
      }` : `param($d, [string[]]$paths)
      for ($i = 0; $i -lt $paths.Length; $i++) {
        $p = $paths[$i]
        try {
          $name = [IO.Path]::GetFileName($p)
          if (-not $name) { Write-Output "fail $i"; continue }
          $to = Join-Path $d $name
          if (Test-Path -LiteralPath $to) { Write-Output "skip $i"; continue }
          $nf = ($p -replace '/', '\\'); $nt = ($to -replace '/', '\\')
          if ([IO.Directory]::Exists($p)) {
            if ([IO.Path]::GetPathRoot($nf) -ine [IO.Path]::GetPathRoot($nt)) {
              Copy-Item -LiteralPath $p -Destination $to -Recurse
              Remove-Item -LiteralPath $p -Recurse -Force
            } else { [IO.Directory]::Move($p, $to) }
          } else {
            if ([IO.Path]::GetPathRoot($nf) -ine [IO.Path]::GetPathRoot($nt)) {
              Copy-Item -LiteralPath $p -Destination $to
              Remove-Item -LiteralPath $p -Force
            } else { [IO.File]::Move($p, $to) }
          }
          Write-Output "done $i"
        } catch { Write-Output "fail $i" }
      }`, [dest, ...list], { timeout: LONG_TIMEOUT });
    return parseBatch(out, list, dest, detailed);
  }
  const r = await exec("sh", ["-c", verb === "copy" ? COPY_MANY : MOVE_MANY, "herdr-ade", dest, ...list], { on, timeout: LONG_TIMEOUT });
  const parsed = parseBatch(r.stdout, list, dest, detailed);
  const totalSeen = parsed.done + parsed.skipped + (parsed.failed ?? 0);
  if (r.code !== 0 && r.code !== 2 && totalSeen === 0) {
    throw new Error((r.stderr || r.stdout).trim() || `exit ${r.code}`);
  }
  return parsed;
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
        }`, chunk, { timeout: LONG_TIMEOUT });
    }
    return list.length;
  }
  ok(await exec("sh", ["-c", TRASH_MANY, "herdr-ade", ...list], { on, timeout: LONG_TIMEOUT }));
  return list.length;
}

/** Deletes every path for good in one batched call, the fallback after the trash refused. */
export async function removeManyPermanently(paths, on = null) {
  const list = (paths ?? []).filter(Boolean);
  if (!list.length) return 0;
  if (localWindows(on)) {
    for (const chunk of chunkArgs(list, 50, 20_000)) {
      await powershell(`$paths = @($args)
        foreach ($p in $paths) { Remove-Item -LiteralPath $p -Recurse -Force }`, chunk, { timeout: LONG_TIMEOUT });
    }
    return list.length;
  }
  ok(await exec("sh", ["-c", RM_MANY, "herdr-ade", ...list], { on, timeout: LONG_TIMEOUT }));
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
