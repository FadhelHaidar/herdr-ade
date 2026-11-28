// Finding text across a checkout: `rg` when it is installed, `git grep`
// otherwise (or when rg refuses). Both print one hit per line; the paths are
// kept literal and clicked results open in the ADE editor.
import { exec } from "herdr";
import { READ } from "./git.js";

export const MAX_HITS = 300;

// "path:line:column:text". Paths may hold colons, so the numbers are matched
// first and everything before them is the path.
const RG = /^(.*?):(\d+):(\d+):(.*)$/;
const GIT = /^(.*?):(\d+):(.*)$/;

function parse(output, pattern, limit) {
  const hits = [];
  for (const line of String(output ?? "").split("\n")) {
    if (!line) continue;
    const match = pattern.exec(line);
    if (!match) continue;
    if (hits.length >= limit) break;
    const column = pattern === RG ? Number(match[3]) : null;
    hits.push({ path: match[1], line: Number(match[2]), column, text: pattern === RG ? match[4] : match[3] });
  }
  return hits;
}

/** @returns {{path: string, line: number, column: number|null, text: string}[]} */
export const parseRgOutput = (output, limit = MAX_HITS) => parse(output, RG, limit);
/** `git grep -n` has no column. */
export const parseGitGrepOutput = (output, limit = MAX_HITS) => parse(output, GIT, limit);

/** Hits by file, in the order the tool printed them. */
export function groupByFile(hits) {
  const files = new Map();
  for (const hit of hits) {
    const entries = files.get(hit.path);
    if (entries) entries.push(hit); else files.set(hit.path, [hit]);
  }
  return [...files].map(([path, entries]) => ({ path, hits: entries }));
}

/**
 * Searches `root` for `query`. rg's exit codes matter: 0 has hits, 1 means none,
 * 2 is a refusal (bad pattern, unreadable tree) and falls back to Git; a
 * rejected exec means rg is not installed here.
 * @returns {Promise<{hits: object[], tool: "rg"|"git"|null, limited: boolean}>}
 */
export async function search(root, on, query, { limit = MAX_HITS } = {}) {
  const text = String(query ?? "");
  if (!text.trim()) return { hits: [], tool: null, limited: false };
  const args = ["--vimgrep", "--smart-case", "--no-heading", "--color", "never", "--max-columns", "400", "--max-columns-preview", "-e", text];
  const rg = await exec("rg", args, { cwd: root, on, timeout: 60_000 }).catch(() => null);
  if (rg && rg.code === 0) {
    // Parse one past the cap: exactly-limit hits is a complete answer, not a cut one.
    const found = parseRgOutput(rg.stdout, limit + 1);
    return { hits: found.slice(0, limit), tool: "rg", limited: found.length > limit };
  }
  if (rg && rg.code === 1) return { hits: [], tool: "rg", limited: false };
  const git = await exec("git", [...READ, "grep", "-n", "-I", "--no-color", "-e", text], { cwd: root, on, timeout: 60_000 }).catch(() => null);
  if (!git) throw new Error("neither rg nor git could search here");
  if (git.code === 0) {
    const found = parseGitGrepOutput(git.stdout, limit + 1);
    return { hits: found.slice(0, limit), tool: "git", limited: found.length > limit };
  }
  if (git.code === 1) return { hits: [], tool: "git", limited: false };
  throw new Error((git.stderr || git.stdout || `git grep exited ${git.code}`).trim());
}
