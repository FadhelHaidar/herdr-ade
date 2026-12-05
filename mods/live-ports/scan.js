// Listening TCP ports on each machine that holds spaces, matched to the worktree spaces they run in.
import { exec, readTextFile } from "herdr";

export const SHARED_KEY = "live-ports";

// Keyed by machine as well: pids and folders mean different things on different machines.
const key = (on, x) => JSON.stringify([on, x]);
const cwdsByMachine = new Map(); // machine -> Map<pid, { cwd, at }>
const roots = new Map(); // [machine, folder] -> { value, at }
const MAX_ROOTS = 200;
const ROOT_TTL_MS = 5 * 60 * 1000;
// A process can change folder after it starts listening (agents chdir into their project),
// so a pid's cached cwd expires instead of lasting as long as the port stays open.
const CWD_TTL_MS = 15 * 1000;
const TOOL_BACKOFF_MS = 5 * 60 * 1000;
const wsl = new Map(); // machine -> whether it is WSL (its localhost reaches Windows' localhost)
const listenerTool = new Map(); // machine -> "lsof" | "ss" | { noneAt: number }

export function resetToolCache() {
  listenerTool.clear();
  wsl.clear();
  roots.clear();
  cwdsByMachine.clear();
}

function machineCwds(on) {
  let m = cwdsByMachine.get(on);
  if (!m) { m = new Map(); cwdsByMachine.set(on, m); }
  return m;
}

// `lsof -F` records: p<pid>, c<command>, n<address>.
function parseListeners(out) {
  const seen = new Map();
  let pid = null;
  let name = null;
  for (const line of out.split(/\r?\n/)) {
    const tag = line[0];
    const value = line.slice(1);
    if (tag === "p") pid = Number(value);
    else if (tag === "c") name = value;
    else if (tag === "n") {
      const m = value.match(/^(.*):(\d+)$/);
      if (!m || !pid) continue;
      const port = Number(m[2]);
      const key = `${pid}:${port}`;
      if (!seen.has(key)) seen.set(key, { pid, port, name, host: m[1] });
    }
  }
  return [...seen.values()].sort((a, b) => a.port - b.port);
}

// Linux without lsof: `ss -ltnpH` lines (`LISTEN 0 5 127.0.0.1:5173 0.0.0.0:* users:(("node",pid=12,fd=3))`)
// rewritten as lsof records, so one parser reads both.
function ssToLsof(out) {
  const records = [];
  for (const line of out.split(/\r?\n/)) {
    const local = line.trim().split(/\s+/)[3];
    for (const m of line.matchAll(/\("([^"]*)",pid=(\d+)/g)) records.push(`p${m[2]}`, `c${m[1]}`, `n${local}`);
  }
  return records.join("\n");
}

function isMissingToolError(err) {
  const msg = String(err?.message ?? err ?? "");
  return /ENOENT|not found|cannot start|no such file|program not found/i.test(msg);
}

async function listeners(on) {
  const cached = listenerTool.get(on);
  if (cached && typeof cached === "object") {
    if (Date.now() - cached.noneAt < TOOL_BACKOFF_MS) return [];
    listenerTool.delete(on);
  }
  if (cached !== "ss") {
    try {
      const r = await exec("lsof", ["-nP", "-iTCP", "-sTCP:LISTEN", "-F", "pcn"], { on });
      if (r && r.code !== 127) {
        listenerTool.set(on, "lsof");
        return parseListeners(r.stdout);
      }
    } catch (e) {
      if (!isMissingToolError(e)) throw e;
    }
  }
  try {
    const ss = await exec("ss", ["-ltnpH"], { on });
    if (ss && ss.code !== 127) {
      listenerTool.set(on, "ss");
      return parseListeners(ssToLsof(ss.stdout));
    }
  } catch (e) {
    if (!isMissingToolError(e)) throw e;
  }
  listenerTool.set(on, { noneAt: Date.now() });
  return [];
}

async function loadCwds(on, pids) {
  const map = machineCwds(on);
  const now = Date.now();
  const missing = pids.filter((p) => {
    const hit = map.get(p);
    return !hit || now - hit.at >= CWD_TTL_MS;
  });
  if (!missing.length) return;
  const cached = listenerTool.get(on);
  let r = null;
  if (cached !== "ss" && typeof cached !== "object") {
    try {
      const res = await exec("lsof", ["-a", "-d", "cwd", "-F", "n", "-p", missing.join(",")], { on });
      if (res && res.code !== 127) r = res;
      else if (!cached) listenerTool.set(on, "ss");
    } catch (e) {
      if (!cached && isMissingToolError(e)) listenerTool.set(on, "ss");
    }
  }
  if (!r) {
    // No lsof: the same records from /proc.
    r = await exec("sh", ["-c", 'for p; do printf "p%s\\nn%s\\n" "$p" "$(readlink "/proc/$p/cwd")"; done', "sh", ...missing.map(String)], { on }).catch(() => ({ stdout: "" }));
  }
  let pid = null;
  for (const line of r.stdout.split(/\r?\n/)) {
    if (line[0] === "p") pid = Number(line.slice(1));
    else if (line[0] === "n" && pid && line.length > 1) map.set(pid, { cwd: line.slice(1), at: now });
  }
  for (const p of missing) if (!map.has(p)) map.set(p, { cwd: null, at: now });
}

async function gitRoot(on, folder) {
  const k = key(on, folder);
  const hit = roots.get(k);
  if (hit && Date.now() - hit.at < ROOT_TTL_MS) return hit.value;
  const r = await exec("git", ["rev-parse", "--show-toplevel"], { cwd: folder, on }).catch(() => null);
  const root = r?.code === 0 ? r.stdout.trim() : null;
  roots.delete(k);
  roots.set(k, { value: root, at: Date.now() });
  if (roots.size > MAX_ROOTS) roots.delete(roots.keys().next().value);
  return root;
}

// A WSL machine's loopback ports are forwarded to Windows' localhost (WSL's default), so a
// Windows app can open them; any other machine's localhost isn't this computer's.
async function isWsl(on) {
  if (wsl.has(on)) return wsl.get(on);
  // null means no such file (a machine without /proc is not WSL); only a rejected read is asked again.
  const text = await readTextFile("/proc/sys/kernel/osrelease", { on }).catch(() => undefined);
  const is = /microsoft|wsl/i.test(text ?? "");
  if (text !== undefined) wsl.set(on, is);
  return is;
}

const inside = (path, root) => path === root || path.startsWith(`${root}/`);

// Every space on machine `on` whose terminals sit in a git checkout, by checkout root.
// A checkout belongs to the space that lives in it: the space's own place (its first terminal,
// else the folder it was made in) outranks a folder another space only visits, and the checkout's
// own root outranks a nested one. One stray terminal can't hand a whole project over.
async function spaceRoots(on, spaceList, paneList) {
  const folderSet = new Set();
  const claims = [];
  for (const s of spaceList) {
    if ((s.machine ?? null) !== on) continue;
    const tabs = new Set((s.tabs ?? []).map((t) => t.id));
    const cwds = paneList.filter((p) => tabs.has(p.tab) && p.cwd).map((p) => p.cwd);
    // Where the space itself sits: the same first terminal its branch line reads.
    const home = cwds[0] ?? s.folder ?? null;
    const folders = [...new Set([home, s.folder, ...cwds].filter(Boolean))];
    for (const f of folders) folderSet.add(f);
    claims.push({ s, home, folders });
  }
  const resolved = new Map(await Promise.all([...folderSet].map(async (f) => [f, await gitRoot(on, f)])));
  const best = new Map(); // root -> the space with the strongest claim
  for (const { s, home, folders } of claims) {
    for (const f of folders) {
      const root = resolved.get(f);
      if (!root) continue;
      // 0: the checkout is the space's own place; 1: a folder of its own inside it; 2: a visit.
      const rank = f !== home ? 2 : home === root ? 0 : 1;
      const hit = best.get(root);
      if (!hit || rank < hit.rank) best.set(root, { space: s.id, name: s.name, root, rank });
    }
  }
  return [...best.values()].sort((a, b) => b.root.length - a.root.length); // deepest checkout wins
}

async function scanMachine(on, spaceList, paneList, appOnWindows) {
  const bySpace = {};
  const external = [];
  const [found, owners, wslHost] = await Promise.all([
    listeners(on),
    spaceRoots(on, spaceList, paneList),
    on !== null && appOnWindows ? isWsl(on) : false,
  ]);
  const map = machineCwds(on);
  const live = new Set(found.map((l) => l.pid));
  for (const pid of map.keys()) if (!live.has(pid)) map.delete(pid);
  await loadCwds(on, [...live]);

  const reachable = on === null || (appOnWindows && wslHost);
  for (const l of found) {
    const cwd = map.get(l.pid)?.cwd ?? null;
    const owner = cwd && owners.find((o) => inside(cwd, o.root));
    const port = { port: l.port, pid: l.pid, name: l.name ?? `PID ${l.pid}`, address: `localhost:${l.port}`, machine: on, reachable };
    if (owner) (bySpace[owner.space] ??= []).push(port);
    else external.push(port);
  }
  return { bySpace, external };
}

// Scans every machine that holds spaces (skipping ones machines() reports unavailable), and this
// computer unless the app runs on Windows, which has no lsof. Machines are scanned in parallel, so a
// slow one doesn't hold up the rest; one that fails keeps its ports from `previous` (the last result).
export async function scanPorts(spaceList, paneList, machineList, platform, previous) {
  const down = new Set(machineList.filter((m) => m.layout === "unavailable").map((m) => m.name));
  const targets = new Set(spaceList.map((s) => s.machine ?? null).filter((on) => on !== null && !down.has(on)));
  if (platform !== "windows") targets.add(null);
  for (const m of cwdsByMachine.keys()) if (!targets.has(m)) cwdsByMachine.delete(m);
  const order = [null, ...[...targets].filter(Boolean).sort()].filter((on) => targets.has(on));
  const results = await Promise.allSettled(order.map((on) => scanMachine(on, spaceList, paneList, platform === "windows")));
  const bySpace = {};
  const external = [];
  order.forEach((on, i) => {
    let r = results[i].value;
    if (results[i].status === "rejected") {
      console.warn(`live-ports: scanning ${on ?? "this computer"} failed: ${results[i].reason}`);
      const mine = (l) => (l ?? []).filter((p) => (p.machine ?? null) === on);
      r = {
        bySpace: Object.fromEntries(Object.entries(previous?.bySpace ?? {}).map(([k, l]) => [k, mine(l)])),
        external: mine(previous?.external),
      };
    }
    for (const [k, l] of Object.entries(r.bySpace)) if (l.length) (bySpace[k] ??= []).push(...l);
    external.push(...r.external);
  });
  return { bySpace, external };
}

// null when the port can't be opened from this computer (a loopback port on another machine).
export const portUrl = (p) => (p.reachable === false ? null : `http://${p.address}`);
