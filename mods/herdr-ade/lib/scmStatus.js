// Read-only Source Control data: both sides of every changed path, plus
// untracked and unmerged files. It never stages, commits, discards, or caches.
import { exec } from "herdr";
import { READ } from "./git.js";

// Porcelain v1 -z has no quoting: each path is the literal text before its NUL.
const UNMERGED = new Set(["DD", "AU", "UD", "UA", "DU", "AA", "UU"]);
const RENAMED = new Set(["R", "C"]);

/**
 * One side of a changed path.
 * @typedef {object} ScmEntry
 * @property {string} path Literal Git path; a rename/copy destination.
 * @property {string} status The X status in staged, the Y status in unstaged,
 *   "?" for untracked, or the two-character code for conflicts.
 * @property {string} [from] Literal source path when this side is a rename/copy.
 */

/**
 * Parse `git status --porcelain=v1 -z --find-renames --untracked-files=all`.
 * A dual-state record appears in both groups; arrays keep Git's status order.
 * `limit` counts status records, not rename source tokens; a pair is never split.
 * @param {string} text
 * @param {{ limit?: number }} [options]
 * @returns {{ staged: ScmEntry[], unstaged: ScmEntry[], untracked: ScmEntry[], conflicts: ScmEntry[], limited: boolean }}
 */
export function parseScmStatus(text, { limit = 1000 } = {}) {
  const staged = [], unstaged = [], untracked = [], conflicts = [];
  const max = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : Infinity;
  let offset = 0, records = 0, limited = false;
  while (offset < text.length) {
    const end = text.indexOf("\0", offset);
    if (end < offset + 4) { limited = true; break; }
    const xy = text.slice(offset, offset + 2), path = text.slice(offset + 3, end);
    if (text[offset + 2] !== " " || !/^(?:[ MTADRCU]{2}|\?\?|!!)$/.test(xy)) { limited = true; break; }
    offset = end + 1;
    if (xy === "!!") continue;
    if (records >= max) { limited = true; break; }
    let from;
    if (RENAMED.has(xy[0]) || RENAMED.has(xy[1])) {
      const fromEnd = text.indexOf("\0", offset);
      if (fromEnd <= offset) { limited = true; break; }
      from = text.slice(offset, fromEnd);
      offset = fromEnd + 1;
    }
    records++;
    if (UNMERGED.has(xy)) { conflicts.push({ path, status: xy }); continue; }
    if (xy === "??") { untracked.push({ path, status: "?" }); continue; }
    if (xy[0] !== " ") staged.push({ path, status: xy[0], ...(from && RENAMED.has(xy[0]) ? { from } : {}) });
    if (xy[1] !== " ") unstaged.push({ path, status: xy[1], ...(from && RENAMED.has(xy[1]) ? { from } : {}) });
  }
  return { staged, unstaged, untracked, conflicts, limited };
}

/**
 * Read a checkout's status without writing to it.
 * @param {string} root
 * @param {string|null} on Herdr machine, or null for this computer.
 * @param {number} [limit]
 * @returns {Promise<{ staged: ScmEntry[], unstaged: ScmEntry[], untracked: ScmEntry[], conflicts: ScmEntry[], hasHead: boolean, limited: boolean }>}
 */
export async function readScmStatus(root, on, limit = 1000) {
  const [status, head] = await Promise.all([
    exec("git", [...READ, "status", "--porcelain=v1", "-z", "--find-renames", "--untracked-files=all"], { cwd: root, on }),
    exec("git", [...READ, "rev-parse", "--verify", "HEAD"], { cwd: root, on }),
  ]);
  if (status.code !== 0) throw new Error((status.stderr || status.stdout || `git status exited ${status.code}`).trim());
  const parsed = parseScmStatus(status.stdout, { limit });
  return {
    staged: parsed.staged,
    unstaged: parsed.unstaged,
    untracked: parsed.untracked,
    conflicts: parsed.conflicts,
    hasHead: head.code === 0,
    limited: parsed.limited,
  };
}
