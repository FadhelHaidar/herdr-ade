// Git work shared by the Changes panel and the diff dialog: what changed,
// a file's diff, commits, discard, push, history. Parts of the status and diff
// reading come from Herdr's shipped `changes` mod (Apache-2.0, see ../NOTICE).
import { exec, readTextFile } from "herdr";
import { git, READ } from "./git.js";

export function countLines(text) {
  if (!text) return 0;
  let lines = 1;
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) lines++;
  return text.endsWith("\n") ? lines - 1 : lines;
}

// Untracked files have no diff, so their added lines are their text. Both the
// top bar's stat scan and the Changes/diff rows read them through this one
// memo, so the two agree and a file is read at most once per invalidation.
export const UNTRACKED_LINE_LIMIT = 200;
const untrackedLines = new Map(); // absolute path -> line count
const untrackedTasks = new Map(); // absolute path -> in-flight read
let untrackedGeneration = 0;

const withoutTrailingSlash = (root) => String(root).replace(/[\\/]+$/, "");

/** Forgets the untracked line counts under a checkout, or all of them when `root` is left out. */
export function resetUntrackedLines(root) {
  untrackedGeneration++;
  if (root === undefined) {
    untrackedLines.clear();
    untrackedTasks.clear();
    return;
  }
  const prefix = `${withoutTrailingSlash(root)}/`;
  for (const path of untrackedLines.keys()) if (path.startsWith(prefix)) untrackedLines.delete(path);
  for (const path of untrackedTasks.keys()) if (path.startsWith(prefix)) untrackedTasks.delete(path);
}

function lineCountOf(path, on) {
  if (untrackedLines.has(path)) return Promise.resolve(untrackedLines.get(path));
  const running = untrackedTasks.get(path);
  if (running) return running;
  const generation = untrackedGeneration;
  const task = readTextFile(path, { on })
    .then((text) => {
      if (text === null || text === undefined) return null;
      const lines = text.includes("\0") ? 0 : countLines(text);
      if (generation === untrackedGeneration) untrackedLines.set(path, lines);
      return lines;
    })
    .catch(() => null)
    .finally(() => { if (untrackedTasks.get(path) === task) untrackedTasks.delete(path); });
  untrackedTasks.set(path, task);
  return task;
}

/**
 * Added line counts for the first `UNTRACKED_LINE_LIMIT` untracked paths,
 * keyed by the paths as Git reported them. Successful reads are memoized by
 * absolute path until `resetUntrackedLines` is called for that checkout.
 * @returns {Promise<Map<string, number>>}
 */
export async function untrackedLineCounts(root, on, paths) {
  const base = withoutTrailingSlash(root), wanted = [], seen = new Set();
  for (const path of Array.isArray(paths) ? paths : []) {
    if (wanted.length >= UNTRACKED_LINE_LIMIT) break;
    if (typeof path !== "string" || !path || seen.has(path)) continue;
    seen.add(path);
    wanted.push(path);
  }
  const counts = new Map();
  for (let i = 0; i < wanted.length; i += 8) {
    const batch = wanted.slice(i, i + 8);
    const lines = await Promise.all(batch.map((path) => lineCountOf(`${base}/${path}`, on)));
    for (let j = 0; j < batch.length; j++) if (lines[j] !== null) counts.set(batch[j], lines[j]);
  }
  return counts;
}

// Text draws a tab as nothing: pad each to the next 4-column stop.
const untab = (text) => text.replace(/[^\t]*\t/g, (s) => s.slice(0, -1).padEnd((s.length - 1) - (s.length - 1) % 4 + 4));

// Parse `--numstat -z` output into a path -> { add, del, binary } map.
function parseNumstat(results) {
  const stats = {};
  for (const result of results) {
    if (result.code !== 0) throw new Error(result.stderr);
    // -z numstat: "a\td\tpath\0", or "a\td\t\0old\0new\0" for a rename.
    const parts = result.stdout.split("\0");
    for (let i = 0; i < parts.length; i++) {
      const [a, d, path] = parts[i].split("\t");
      if (a === undefined || d === undefined) continue;
      const name = path || parts[(i += 2)];
      if (!name) continue;
      const old = stats[name] ?? { add: 0, del: 0 };
      stats[name] = { add: old.add + (Number(a) || 0), del: old.del + (Number(d) || 0), binary: a === "-" };
    }
  }
  return stats;
}

function itemsFromKnownStatus(knownStatus) {
  const byPath = new Map();
  for (const f of knownStatus.staged) byPath.set(f.path, { x: f.status, y: " ", from: f.from });
  for (const f of knownStatus.unstaged) {
    const prev = byPath.get(f.path);
    byPath.set(f.path, { x: prev?.x ?? " ", y: f.status, from: prev?.from ?? f.from });
  }
  const items = [];
  for (const f of knownStatus.conflicts) items.push({ path: f.path, status: "!", fresh: false });
  for (const [path, info] of byPath) {
    const renamed = info.x === "R" || info.y === "R";
    const s = renamed ? "R" : (info.x === "D" || info.y === "D") ? "D" : (info.x === "A" || info.y === "A") ? "A" : "M";
    items.push({ path, ...(renamed && info.from ? { from: info.from } : {}), status: s, fresh: false });
  }
  for (const f of knownStatus.untracked) items.push({ path: f.path, status: "A", fresh: true });
  items.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { rawItems: items, hasTracked: byPath.size > 0 || knownStatus.conflicts.length > 0 };
}

// The working tree's changes: [{ path, from?, status: A|M|D|R|U|!, fresh, add, del, binary }].
// U is an untracked file, ! a merge conflict.
export async function readChanges(root, on, limit = 1000, knownStatus = null) {
  const run = (args) => exec("git", [...READ, ...args], { cwd: root, on });
  let hasHead, limited = false, rawItems = [], hasTracked = false;
  if (knownStatus && !knownStatus.limited && limit >= 1000) {
    hasHead = Boolean(knownStatus.hasHead);
    ({ rawItems, hasTracked } = itemsFromKnownStatus(knownStatus));
    if (!rawItems.length) return { files: [], hasHead, limited: false };
  } else {
    const [status, head] = await Promise.all([
      run(["status", "--porcelain=v1", "-z", "--find-renames", "--untracked-files=all"]),
      run(["rev-parse", "--verify", "HEAD"]),
    ]);
    if (status.code !== 0) throw new Error(status.stderr);
    hasHead = head.code === 0;
    const entries = status.stdout.split("\0");
    let nonEmpty = 0;
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      if (!entry) continue;
      nonEmpty++;
      const xy = entry.slice(0, 2), path = entry.slice(3), fresh = xy === "??";
      const renamed = xy[0] === "R" || xy[1] === "R";
      const from = renamed ? entries[++i] : undefined;
      if (rawItems.length >= limit) continue;
      if (!fresh) hasTracked = true;
      const conflict = xy.includes("U") || xy === "AA" || xy === "DD";
      const s = conflict ? "!" : renamed ? "R" : xy.includes("D") ? "D" : fresh || xy.includes("A") ? "A" : "M";
      rawItems.push({ path, ...(from ? { from } : {}), status: s, fresh });
    }
    limited = nonEmpty > limit;
  }
  const results = hasTracked
    ? (hasHead
      ? [await run(["diff", "HEAD", "--numstat", "-z", "--find-renames"])]
      : await Promise.all([run(["diff", "--cached", "--numstat", "-z"]), run(["diff", "--numstat", "-z"])]))
    : [];
  const stats = parseNumstat(results);
  const files = [];
  const needLines = [];
  for (const raw of rawItems) {
    const stat = stats[raw.path] ?? { add: 0, del: 0 };
    const item = { ...raw, ...stat };
    if (raw.fresh && !stat.add) needLines.push(item);
    files.push(item);
  }
  if (needLines.length) {
    const counts = await untrackedLineCounts(root, on, needLines.map((item) => item.path));
    for (const item of needLines) {
      const lines = counts.get(item.path);
      if (lines !== undefined) item.add = lines;
    }
  }
  return { files, hasHead, limited };
}

export function hashDiff(text) {
  const s = String(text ?? "");
  if (!s) return "";
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `${s.length.toString(16)}-${(h >>> 0).toString(16).padStart(8, "0")}`;
}

export function parseRawPatch(diffText) {
  const raw = String(diffText ?? "");
  if (!raw) return { headerLines: [], hunks: [] };
  const body = raw.endsWith("\n") ? raw.slice(0, -1) : raw;
  const lines = body.split("\n");
  const first = lines.findIndex((l) => /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/.test(l));
  if (first < 0) return { headerLines: [], hunks: [] };
  const headerLines = lines.slice(0, first);
  const parsed = [];
  let cur = null;
  for (let i = first; i < lines.length; i++) {
    const line = lines[i];
    if (/^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/.test(line)) {
      if (cur) parsed.push({ index: parsed.length, header: cur[0], raw: `${cur.join("\n")}\n` });
      cur = [line];
    } else if (cur) {
      cur.push(line);
    }
  }
  if (cur) parsed.push({ index: parsed.length, header: cur[0], raw: `${cur.join("\n")}\n` });
  return { headerLines, hunks: parsed };
}

export function buildHunkPatch(headerLines, hunkRaw) {
  if (!Array.isArray(headerLines) || !headerLines.length || !hunkRaw) {
    throw new Error("missing patch header or hunk");
  }
  const body = hunkRaw.endsWith("\n") ? hunkRaw : `${hunkRaw}\n`;
  return `${headerLines.join("\n")}\n${body}`;
}

// A changed file's unified diff lines (from the first hunk), or a note.
export async function fileDiff(root, on, file, hasHead) {
  if (file.fresh || (!hasHead && file.status === "A")) {
    const text = await readTextFile(`${root}/${file.path}`, { on }).catch(() => null);
    if (text === null) return { note: "unreadable" };
    if (text.includes("\0")) return { note: "binary" };
    return {
      lines: [`@@ -0,0 +1,${countLines(text)} @@`, ...text.slice(0, 400000).replace(/\n$/, "").split("\n").slice(0, 3000).map((l) => `+${l}`)],
      diffHash: hashDiff(text),
    };
  }
  const paths = file.from ? [file.from, file.path] : [file.path];
  const r = await exec("git", [...READ, "diff", ...(hasHead ? ["HEAD"] : []), "--find-renames", "--no-ext-diff", "--no-textconv", "--no-color", "--", ...paths], { cwd: root, on });
  if (r.code !== 0) throw new Error(r.stderr);
  return hunks(r.stdout, file.binary);
}

// A commit's diff of one file.
export async function commitFileDiff(root, on, hash, file) {
  const paths = file.from ? [file.from, file.path] : [file.path];
  const r = await exec("git", [...READ, "show", hash, "--format=", "--find-renames", "--no-ext-diff", "--no-textconv", "--no-color", "--", ...paths], { cwd: root, on });
  if (r.code !== 0) throw new Error(r.stderr);
  return hunks(r.stdout, file.binary);
}

export function hunks(text, binary) {
  const diffHash = hashDiff(text);
  const all = text.replace(/\n$/, "").split("\n"), first = all.findIndex((l) => l.startsWith("@@"));
  if (first < 0) return { note: binary || /^Binary files /m.test(text) ? "binary" : "empty", diffHash };
  const parsed = parseRawPatch(text);
  return {
    lines: all.slice(first, first + 3000).map((l) => (l.length > 4000 ? l.slice(0, 4000) + "…" : l)),
    patchHeader: parsed.headerLines,
    rawHunks: parsed.hunks,
    diffHash,
  };
}

// Unified rows: { kind: "@" | "+" | "-" | " ", old?, new?, text, hunkIndex? }.
export function unifiedRows(lines) {
  let o = 0, n = 0, hunkIndex = 0;
  return lines.map((line) => {
    const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
    if (m) { o = +m[1]; n = +m[2]; return { kind: "@", text: line, hunkIndex: hunkIndex++ }; }
    const kind = line[0], text = untab(line.slice(1)) || " ";
    if (kind === "-") return { kind, old: o++, text };
    if (kind === "+") return { kind, new: n++, text };
    if (kind === " ") return { kind, old: o++, new: n++, text };
    return { kind: "", text: line };
  });
}

// Side-by-side rows: removed lines pair with the added lines after them.
export function splitRows(rows) {
  const out = [];
  let minus = [], plus = [];
  const flush = () => {
    for (let i = 0; i < Math.max(minus.length, plus.length); i++) out.push({ left: minus[i] ?? null, right: plus[i] ?? null });
    minus = []; plus = [];
  };
  for (const r of rows) {
    if (r.kind === "-") minus.push(r);
    else if (r.kind === "+") plus.push(r);
    else { flush(); out.push(r.kind === "@" || r.kind === "" ? { hunk: r } : { left: r, right: r }); }
  }
  flush();
  return out;
}

// Throws away a file's changes: back to HEAD, or deleted if git never had it.
export async function discard(root, on, file, hasHead) {
  const r = file.fresh
    ? await exec("git", ["clean", "-f", "--", file.path], { cwd: root, on })
    : hasHead
      ? await exec("git", ["restore", "--source=HEAD", "--staged", "--worktree", "--", ...(file.from ? [file.from, file.path] : [file.path])], { cwd: root, on })
      : await exec("git", ["rm", "--cached", "-f", "-q", "--", file.path], { cwd: root, on });
  if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim());
}

// How far the branch is ahead of its upstream (or of every remote when it has none).
export async function ahead(root, on) {
  const [up, r] = await Promise.all([
    git(root, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"], on),
    git(root, ["rev-list", "--count", "@{u}..HEAD"], on),
  ]);
  if (up.ok) return { count: r.ok ? Number(r.out) || 0 : 0, upstream: up.out };
  const fallback = await git(root, ["rev-list", "--count", "HEAD", "--not", "--remotes"], on);
  return { count: fallback.ok ? Number(fallback.out) || 0 : 0, upstream: null };
}

export async function push(root, on, upstream) {
  const r = await exec("git", upstream ? ["push"] : ["push", "-u", "origin", "HEAD"], { cwd: root, on, timeout: 300_000 });
  if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim());
}

// The last commits: [{ hash, short, subject, author, when }].
export async function history(root, on, count = 200) {
  const r = await git(root, ["log", `-${count}`, "--format=%H%x1f%h%x1f%s%x1f%an%x1f%cr"], on);
  if (!r.ok) return [];
  return r.out.split("\n").filter(Boolean).map((l) => { const [hash, short, subject, author, when] = l.split("\x1f"); return { hash, short, subject, author, when }; });
}

// A commit's files: [{ path, from?, status, add, del, binary }].
export async function commitFiles(root, on, hash) {
  const [names, nums] = await Promise.all([
    git(root, ["show", hash, "--format=", "--name-status", "--find-renames", "-z"], on),
    git(root, ["show", hash, "--format=", "--numstat", "--find-renames", "-z"], on),
  ]);
  const stats = {};
  const np = nums.out.split("\0");
  for (let i = 0; i < np.length; i++) {
    const [a, d, path] = np[i].split("\t");
    if (a === undefined || d === undefined) continue;
    const name = path || np[(i += 2)];
    if (name) stats[name] = { add: Number(a) || 0, del: Number(d) || 0, binary: a === "-" };
  }
  const out = [], parts = names.out.split("\0").filter((x) => x !== "");
  for (let i = 0; i < parts.length; i++) {
    const code = parts[i];
    if (!/^[A-Z]/.test(code)) continue;
    if (code[0] === "R" || code[0] === "C") { const from = parts[++i], path = parts[++i]; out.push({ path, from, status: "R", ...(stats[path] ?? { add: 0, del: 0 }) }); }
    else { const path = parts[++i]; out.push({ path, status: code[0] === "A" ? "A" : code[0] === "D" ? "D" : "M", ...(stats[path] ?? { add: 0, del: 0 }) }); }
  }
  return out;
}
