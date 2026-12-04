// One scan per checkout, shared by every panel that wants to know what changed.
// The Explorer, the Source Control panel, the top bar and a file's diff all ask
// here instead of each spawning `git status` on its own timer (on a WSL or SSH
// space every one of those is a round trip).
//
// The pace follows the work: fast while an agent is working, slow when nothing
// is, and no scanning at all while the window is inactive. A scan is also
// thrown away the moment the last working agent stops, because that is when its
// edits are done and the panels should show them.
import { agents, exec, window, checking } from "herdr";
import { READ, clearRepoCache } from "./git.js";
import { readScmStatus } from "./scmStatus.js";
import { readChanges, resetUntrackedLines, untrackedLineCounts } from "./changes.js";
import { graphLog, localOnly } from "./graph.js";
import { aheadBehind } from "./scm.js";

export const FAST_MS = 2500;
export const SLOW_MS = 10_000;
// The commit graph changes only when a commit, branch, or ref does, so it can
// sit out several of the working tree's faster ticks.
export const GRAPH_MS = 30_000;
// Keep cache TTL slightly shorter than the poll interval and stamp at scan start,
// so a poll tick never hits the cache from the previous tick due to git latency.
const TTL_MARGIN_MS = 500;
const MAX_CACHE_ENTRIES = 16;

const cache = new Map();
let lastWorking = false;

const keyOf = (root, on = null) => `${on ?? ""}\u0000${root}`;

// Each root holds one record per field, so invalidating a checkout can mark a
// field stale without throwing away the other fields' work.
function entryOf(key) {
  let entry = cache.get(key);
  if (!entry) {
    entry = {};
    cache.set(key, entry);
    if (cache.size > MAX_CACHE_ENTRIES) cache.delete(cache.keys().next().value);
    return entry;
  }
  cache.delete(key);
  cache.set(key, entry);
  return entry;
}

/** True while the window is hidden or minimized, when scanning would be wasted work. */
export function paused() {
  const w = window();
  return Boolean(w && !w.active);
}

/** True while any agent in any space is working, the state a scan should follow. */
export function agentWorking() {
  return agents().some((agent) => agent.status === "working");
}

/**
 * How long the next scan may wait: fast while an agent works, slow otherwise.
 * Calling it is also how the cache notices that the last agent stopped.
 */
export function statusInterval() {
  const working = agentWorking();
  if (lastWorking && !working) invalidate();
  lastWorking = working;
  return working ? FAST_MS : SLOW_MS;
}

const cacheTtl = () => Math.max(500, statusInterval() - TTL_MARGIN_MS);

// Fresh for `ttl`, and one scan at a time per field: panels that ask together share one.
// A record replaced while its scan runs (an invalidate, a full clear) keeps that
// scan's answer from being stored: the record identity is the generation.
function cached(key, field, scan, ttl) {
  const entry = entryOf(key);
  let record = entry[field];
  if (!record) {
    record = { value: undefined, at: 0, stale: true, task: null };
    entry[field] = record;
  }
  if (!record.stale && Date.now() - record.at < ttl) return Promise.resolve(record.value);
  if (record.task) return record.task;
  const startedAt = Date.now();
  const task = (async () => {
    try {
      const value = await scan();
      if (entry[field] === record) {
        record.value = value;
        record.at = startedAt;
        record.stale = false;
      }
      return value;
    } finally {
      if (entry[field] === record) record.task = null;
    }
  })();
  record.task = task;
  return task;
}

function markStale(entry, field) {
  const record = entry[field];
  if (!record) return;
  entry[field] = { value: record.value, at: record.at, stale: true, task: null };
}

/**
 * Both sides of every changed path, untracked and unmerged files included.
 * @param {string} root
 * @param {string|null} [on]
 */
export function readStatus(root, on = null) {
  return cached(keyOf(root, on), "status", () => readScmStatus(root, on), cacheTtl());
}

async function scanDiffStat(root, on, status = null) {
  // The panel passes its in-flight status read, so this scan does not run a
  // second `git rev-parse --verify HEAD` beside the one status already runs.
  const record = cache.get(keyOf(root, on))?.status;
  const ttl = cacheTtl();
  let known = null;
  if (status) {
    known = await status;
  } else if (record) {
    if (!record.stale && Date.now() - record.at < ttl) known = record.value;
    else if (record.task) known = await record.task.catch(() => null);
  }
  if (known && !known.staged.length && !known.unstaged.length && !known.untracked.length && !known.conflicts.length && !known.limited) {
    return { add: 0, del: 0 };
  }
  const hasHead = known ? known.hasHead : (await exec("git", [...READ, "rev-parse", "--verify", "HEAD"], { cwd: root, on })).code === 0;
  const needTracked = known ? (known.staged.length > 0 || known.unstaged.length > 0 || known.conflicts.length > 0 || known.limited) : true;
  const needFreshList = !known || known.limited;
  const [num, fresh] = await Promise.all([
    needTracked
      ? exec("git", [...READ, "diff", ...(hasHead ? ["HEAD"] : ["--cached"]), "--numstat"], { cwd: root, on })
      : null,
    needFreshList
      ? exec("git", [...READ, "ls-files", "--others", "--exclude-standard"], { cwd: root, on })
      : null,
  ]);
  let add = 0, del = 0;
  if (num) {
    if (num.code !== 0) throw new Error((num.stderr || num.stdout).trim());
    for (const line of num.stdout.split("\n")) {
      const [a, d] = line.split("\t");
      add += Number(a) || 0; del += Number(d) || 0;
    }
  }
  const freshPaths = needFreshList
    ? (fresh?.code === 0 ? fresh.stdout.split("\n").filter(Boolean) : [])
    : known.untracked.map((f) => f.path);
  // Untracked files are not in any diff; one shared counter reads each once.
  if (freshPaths.length) {
    const counts = await untrackedLineCounts(root, on, freshPaths);
    for (const n of counts.values()) add += n;
  }
  return { add, del };
}

/**
 * Added and deleted line counts for the top bar's `+n -n` chip.
 * @param {string} root
 * @param {string|null} [on]
 * @param {object|Promise<object>|null} [status] a status read already under
 *   way or finished, so its `hasHead` is reused instead of asked again.
 */
export function readDiffStat(root, on = null, status = null) {
  return cached(keyOf(root, on), "stat", () => scanDiffStat(root, on, status), cacheTtl());
}

/**
 * The Changes panel's and the diff dialog's view: every changed path with its
 * added and deleted line counts, on the same scan and the same pace.
 */
export function readChangesCached(root, on = null) {
  const key = keyOf(root, on);
  const ttl = cacheTtl();
  return cached(key, "changes", async () => {
    const record = cache.get(key)?.status;
    let known = null;
    if (record) {
      if (!record.stale && Date.now() - record.at < ttl) known = record.value;
      else if (record.task) known = await record.task.catch(() => null);
    }
    return readChanges(root, on, 1000, known);
  }, ttl);
}

/**
 * The Source Control panel's graph preview: the last commits. It is cached for
 * `GRAPH_MS`, independent of the working tree's adaptive pace.
 */
export function readGraphCached(root, on = null) {
  return cached(keyOf(root, on), "graph", () => graphLog(root, on), GRAPH_MS);
}

/** The shown commits no remote has, behind the graph's pushed-boundary ring. */
export function readLocalOnlyCached(root, on = null) {
  return cached(keyOf(root, on), "local", () => localOnly(root, on), GRAPH_MS);
}

/**
 * The branch's distance from its upstream. It has no TTL: commits, fetches,
 * and branch switches invalidate it, while the working tree's ticks do not.
 */
export function readAheadBehind(root, on = null) {
  return cached(keyOf(root, on), "aheadBehind", () => aheadBehind(root, on), Infinity);
}

/**
 * Marks one checkout's cached fields stale, or drops every checkout's cache
 * when `root` is left out. A stale field keeps its old value but is read again
 * on the next call; the other fields stay fresh. The graph is TTL-driven, so a
 * working-tree event leaves the graph and ahead/behind alone unless the caller
 * passes `{ refs: true }` (a branch switch, a commit, a fetch, a `.git` change).
 */
export function invalidate(root, on = null, { refs = false, stat = true, untracked = true } = {}) {
  if (root === undefined) {
    cache.clear();
    clearRepoCache();
    resetUntrackedLines();
    return;
  }
  if (untracked) resetUntrackedLines(root);
  const entry = cache.get(keyOf(root, on));
  if (!entry) return;
  for (const field of Object.keys(entry)) {
    if (!refs && (field === "graph" || field === "local" || field === "aheadBehind")) continue;
    if (!stat && field === "stat") continue;
    markStale(entry, field);
  }
}

/**
 * Repeats `fn` on the adaptive pace, skipping the paused window. Parts call it
 * in `init` where they used to call `cx.timer.every`, still refreshing once
 * themselves for the first frame.
 */
export function poll(cx, fn) {
  let stopped = false;
  let handle = null;
  if (!checking()) {
    const step = (cx) => {
      if (stopped) return;
      handle = cx.timer.after(statusInterval(), (next) => {
        handle = null;
        if (stopped) return;
        if (!paused()) fn(next);
        step(next);
      });
    };
    step(cx);
  }
  return {
    cancel() {
      stopped = true;
      handle?.cancel?.();
      handle = null;
    },
  };
}
