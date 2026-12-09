import { spaces, panes, focused, exec } from "herdr";

// Reads write nothing under .git, so a folder watch never feeds itself.
export const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false"];

export async function git(cwd, args, on, timeout) {
  const r = await exec("git", args, { cwd, on, ...(timeout ? { timeout } : {}) });
  return { ok: r.code === 0, out: (r.stdout ?? "").trim(), err: (r.stderr || r.stdout || "").trim() };
}

// Where a space is now: its first terminal's live folder, else where it was made.
export function place(space, all = panes()) {
  if (!space) return null;
  const tabs = new Set((space.tabs ?? []).map((t) => t.id));
  return all.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || space.folder || null;
}

const REPO_CACHE_MAX = 16;
const REPO_CACHE_TTL_MS = 60_000;
const repoCache = new Map();
const repoInflight = new Map();

export function clearRepoCache() {
  repoCache.clear();
  repoInflight.clear();
}

// The repo a folder belongs to: its main checkout, this checkout's root and name.
export async function repoOf(folder, on = null) {
  if (!folder) return null;
  const key = `${on ?? ""}\u0000${folder}`;
  const hit = repoCache.get(key);
  if (hit && Date.now() - hit.at < REPO_CACHE_TTL_MS) {
    repoCache.delete(key);
    repoCache.set(key, hit);
    return hit.value;
  }
  const running = repoInflight.get(key);
  if (running) return running;
  const task = (async () => {
    const r = await git(folder, [...READ, "rev-parse", "--path-format=absolute", "--git-common-dir", "--show-toplevel"], on);
    if (!r.ok) return null;
    const lines = r.out.split(/\r?\n/).filter(Boolean);
    if (!lines.length) return null;
    const common = lines.length >= 2 ? lines[0] : `${lines[0]}/.git`;
    const top = lines.length >= 2 ? lines[1] : lines[0];
    const main = common.endsWith("/.git") ? common.slice(0, -5) : common;
    const value = { main, top, name: main.split("/").pop(), linked: main !== top };
    repoCache.delete(key);
    repoCache.set(key, { value, at: Date.now() });
    if (repoCache.size > REPO_CACHE_MAX) repoCache.delete(repoCache.keys().next().value);
    return value;
  })().finally(() => {
    if (repoInflight.get(key) === task) repoInflight.delete(key);
  });
  repoInflight.set(key, task);
  return task;
}

// The shown space, the focused folder there and its branch.
export function here() {
  const space = spaces().find((s) => s.active), f = focused();
  const pane = f?.pane ? panes().find((p) => p.pane === f.pane) : null;
  const cwd = pane?.cwd || f?.cwd || place(space) || null;
  // A file tab's pane has no branch: take the one its space's terminals report.
  const tabs = new Set((space?.tabs ?? []).map((t) => t.id));
  const branch = pane?.branch ?? panes().find((p) => tabs.has(p.tab) && p.branch)?.branch ?? space?.branch ?? null;
  return { space, cwd, on: space?.machine ?? null, branch };
}
