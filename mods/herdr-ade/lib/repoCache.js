// One scan per checkout, shared by every panel that wants to know what changed.
// The Explorer, the Source Control panel, the top bar and a file's diff all ask
// here instead of each spawning `git status` on its own timer (on a WSL or SSH
// space every one of those is a round trip).
//
// The pace follows the work: fast while an agent is working, slow when nothing
// is, and no scanning at all while the window is inactive. A scan is also
// thrown away the moment the last working agent stops, because that is when its
// edits are done and the panels should show them.
import { agents, exec, readTextFile, window, checking } from "herdr";
import { READ } from "./git.js";
import { readScmStatus } from "./scmStatus.js";
import { readChanges, countLines } from "./changes.js";
import { graphLog } from "./graph.js";

export const FAST_MS = 2500;
export const SLOW_MS = 10_000;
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

async function scanDiffStat(root, on) {
  const cachedStatus = cache.get(keyOf(root, on))?.status?.value;
  const hasHead = cachedStatus ? cachedStatus.hasHead : (await exec("git", [...READ, "rev-parse", "--verify", "HEAD"], { cwd: root, on })).code === 0;
  const [num, fresh] = await Promise.all([
    exec("git", [...READ, "diff", ...(hasHead ? ["HEAD"] : ["--cached"]), "--numstat"], { cwd: root, on }),
    exec("git", [...READ, "ls-files", "--others", "--exclude-standard"], { cwd: root, on }),
  ]);
  if (num.code !== 0) throw new Error((num.stderr || num.stdout).trim());
  let add = 0, del = 0;
  for (const line of num.stdout.split("\n")) {
    const [a, d] = line.split("\t");
    add += Number(a) || 0; del += Number(d) || 0;
  }
  // Untracked files are not in any diff; count their lines, cheaply bounded in parallel batches.
  if (fresh.code === 0) {
    const paths = fresh.stdout.split("\n").filter(Boolean).slice(0, 50);
    for (let i = 0; i < paths.length; i += 8) {
      const counts = await Promise.all(paths.slice(i, i + 8).map(async (path) => {
        const text = await readTextFile(`${root}/${path}`, { on }).catch(() => null);
        return text && !text.includes("\0") ? countLines(text) : 0;
      }));
      for (const n of counts) add += n;
    }
  }
  return { add, del };
}

/** Added and deleted line counts for the top bar's `+n -n` chip. */
export function readDiffStat(root, on = null) {
  return cached(keyOf(root, on), "stat", () => scanDiffStat(root, on), cacheTtl());
}

/**
 * The Changes panel's and the diff dialog's view: every changed path with its
 * added and deleted line counts, on the same scan and the same pace.
 */
export function readChangesCached(root, on = null) {
  return cached(keyOf(root, on), "changes", () => readChanges(root, on), cacheTtl());
}

/**
 * The Source Control panel's graph preview: the last commits, on the same scan
 * and the same pace as the status beside them.
 */
export function readGraphCached(root, on = null) {
  return cached(keyOf(root, on), "graph", () => graphLog(root, on), cacheTtl());
}

/**
 * Marks one checkout's cached fields stale, or drops every checkout's cache
 * when `root` is left out. A stale field keeps its old value but is read again
 * on the next call; the other fields stay fresh.
 */
export function invalidate(root, on = null) {
  if (root === undefined) {
    cache.clear();
    return;
  }
  const entry = cache.get(keyOf(root, on));
  if (!entry) return;
  for (const field of Object.keys(entry)) markStale(entry, field);
}

/**
 * Repeats `fn` on the adaptive pace, skipping the paused window. Parts call it
 * in `init` where they used to call `cx.timer.every`, still refreshing once
 * themselves for the first frame.
 */
export function poll(cx, fn) {
  if (checking()) return;
  const step = (cx) => cx.timer.after(statusInterval(), (next) => {
    if (!paused()) fn(next);
    step(next);
  });
  step(cx);
}
