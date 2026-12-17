// The Source Control panel's commit graph: the last commits, the refs that point
// at them, the lane layout drawn beside each row, and the commits no remote has
// (the rows the panel draws as empty dots). Reading only — `graphLog`
// runs one `git log`, and the lane layout is pure so a test needs no repository.
import { exec } from "herdr";
import { READ } from "./git.js";

export const GRAPH_COUNT = 30;
export const MAX_LANES = 6;
const SEP = "\x1f";
const REC = "\x1e";

/**
 * Recent commits, newest first.
 * @returns {Promise<Array<{ hash: string, short: string, parents: string[], author: string, email: string, date: string, committer: string, when: string, subject: string, body: string, refs: Array<{ name: string, kind: "branch"|"remote"|"tag", head: boolean }> }>>}
 */
export async function graphLog(root, on = null, count = GRAPH_COUNT) {
  if (!root) return [];
  const r = await exec("git", [...READ, "log", `-${Math.max(1, count)}`, "--date-order", "--decorate=short",
    // %x1f and %x1e, not raw control bytes: the command line stays printable, and
    // a host that bridges argv (Windows to WSL) cannot eat the separators.
    // %x1e ends each record, so a multi-line body can never read as a commit.
    "--pretty=format:%H%x1f%h%x1f%P%x1f%an%x1f%ae%x1f%aI%x1f%cn%x1f%cr%x1f%D%x1f%s%n%b%x1e"], { cwd: root, on });
  // An unborn branch is the one empty answer: every other failure is a reason
  // the panel has to show, not an empty graph that looks like a healthy repo.
  if (r.code !== 0) {
    // An unborn branch is the one empty answer, and it is told apart by HEAD
    // rather than by git's message, which a localized git translates.
    const head = await exec("git", [...READ, "rev-parse", "--verify", "HEAD"], { cwd: root, on });
    if (head.code !== 0) return [];
    throw new Error((r.stderr || r.stdout || "").trim() || `git log exited ${r.code}`);
  }
  return parseLog(r.stdout);
}

/**
 * Commits HEAD has that no remote-tracking ref has: the ones not pushed yet.
 * Walked in `graphLog`'s order so a commit in the shown window is classed the
 * same here. `null` when there is nothing to compare against (no `refs/remotes`,
 * an unborn HEAD, git refusing): the panel then draws no marker rather than a
 * wrong one. A failed `exec` rejects, so the cache does not keep `null` for a
 * machine that was merely unreachable.
 * @returns {Promise<Set<string>|null>}
 */
export async function localOnly(root, on = null, count = GRAPH_COUNT) {
  if (!root) return null;
  const opts = { cwd: root, on };
  const r = await exec("git", [...READ, "rev-list", "--date-order", `--max-count=${Math.max(1, count) * 2}`, "HEAD", "--not", "--remotes"], opts);
  if (r.code !== 0) return null;
  const hashes = String(r.stdout ?? "").split(/\r?\n/).filter(Boolean);
  // Nothing left after the remote tips is the steady state: one call, and no
  // need to ask whether any remote ref exists.
  if (!hashes.length) return new Set();
  // A non-empty answer also covers a checkout with no remote ref at all, where
  // everything looks local. That is not a boundary, so ask before claiming one.
  const refs = await exec("git", [...READ, "for-each-ref", "--count=1", "--format=%(refname)", "refs/remotes"], opts);
  if (refs.code !== 0 || !String(refs.stdout ?? "").trim()) return null;
  return new Set(hashes);
}

/** One `%x1f`-separated header line; a subject may itself contain the separator. */
export function parseCommit(line) {
  const [hash = "", short = "", parents = "", author = "", email = "", date = "", committer = "", when = "", refs = "", ...subject] = String(line).split(SEP);
  return {
    hash, short,
    parents: parents ? parents.split(" ").filter(Boolean) : [],
    author, email, date, committer, when,
    subject: subject.join(SEP),
    refs: parseRefs(refs),
  };
}

/**
 * A whole `git log` stdout: records ended by `%x1e`, each one a header line
 * (`parseCommit`) and the `%b` body after the first newline. With
 * `--pretty=format:` git writes the newline *between* commits, right after the
 * previous record's `%x1e`, so a record may start with a newline; the split
 * consumes it. A record whose header does not start with a hash is dropped,
 * which is what keeps a raw `0x1e` inside a body from becoming a phantom commit.
 */
export function parseLog(stdout) {
  const out = [];
  for (const rec of String(stdout ?? "").split(/\x1e\r?\n?/)) {
    if (!rec.trim()) continue;
    const nl = rec.indexOf("\n");
    const header = nl < 0 ? rec : rec.slice(0, nl);
    const body = nl < 0 ? "" : rec.slice(nl + 1).trim();
    if (!/^[0-9a-f]{7,64}\x1f/.test(header)) continue;
    out.push({ ...parseCommit(header), body });
  }
  return out;
}

/** `HEAD -> main, origin/main, tag: v1` → the refs as badges. */
export function parseRefs(text) {
  return String(text ?? "").split(", ").filter(Boolean).map((raw) => {
    const head = raw.startsWith("HEAD -> ");
    const name = head ? raw.slice(8) : raw;
    const tag = name.startsWith("tag: ");
    const plain = tag ? name.slice(5) : name;
    return { name: plain, kind: tag ? "tag" : plain.includes("/") ? "remote" : "branch", head };
  });
}

/**
 * Walks the commits newest-first keeping one column per open branch, so a row
 * knows its dot's column and which columns continue above and below it. A parent
 * outside the shown window ends its line instead of leaving a line running off
 * the bottom of a preview, and columns past `max` are dropped.
 *
 * Each returned row keeps the commit's fields and adds:
 * `lane` (the dot's column), `cols` (the width every row draws), `lines`
 * (`{ c, top, bottom }` per column) and `joins` (merge columns joined to the dot).
 */
export function assignLanes(commits, max = MAX_LANES) {
  const list = Array.isArray(commits) ? commits : [];
  const visible = new Set(list.map((c) => c.hash));
  const lanes = [];
  const rows = [];
  for (const commit of list) {
    const before = lanes.slice();
    let lane = lanes.indexOf(commit.hash);
    if (lane < 0) {
      lane = lanes.indexOf(null);
      if (lane < 0) lane = Math.min(lanes.length, max - 1);
      lanes[lane] = commit.hash;
      before[lane] = null; // this row starts its column, so no line above the dot
    }
    const [first, ...rest] = commit.parents ?? [];
    // A first parent another column already carries ends this lane and joins the
    // column that has it: that is a branch's line running back into main.
    const joins = [];
    const firstAt = first ? lanes.indexOf(first) : -1;
    if (firstAt >= 0 && firstAt !== lane) {
      lanes[lane] = null;
      joins.push(firstAt);
    } else {
      lanes[lane] = first && visible.has(first) ? first : null;
    }
    for (const parent of rest) {
      let at = lanes.indexOf(parent);
      if (at < 0) {
        if (!visible.has(parent)) continue;
        at = lanes.indexOf(null);
        if (at < 0) {
          if (lanes.length >= max) continue;
          at = lanes.length;
        }
        lanes[at] = parent;
      }
      if (at !== lane) joins.push(at);
    }
    while (lanes.length && lanes[lanes.length - 1] === null) lanes.pop();
    const after = lanes.slice();
    rows.push({ commit, lane, before, after, joins });
  }
  const cols = Math.max(1, ...rows.map((row) => Math.min(max, Math.max(row.lane + 1, row.after.length, ...row.joins.map((c) => c + 1)))));
  return rows.map(({ commit, lane, before, after, joins }) => ({
    ...commit,
    lane, cols, joins,
    lines: Array.from({ length: cols }, (_unused, c) => ({ c, top: Boolean(before[c]), bottom: Boolean(after[c]) }))
      .filter((line) => line.top || line.bottom),
  }));
}
