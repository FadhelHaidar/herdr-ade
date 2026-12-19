// Finding and safely replacing text across a checkout: `rg` when it is
// installed, `git grep` otherwise (or when rg refuses). Writes route through
// `lib/remoteFs.js` so conflict checks and remote/WSL saving stay on one path.
import { exec } from "herdr";
import { READ } from "./git.js";
import { readText, saveText, SaveError } from "./remoteFs.js";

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

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const withoutTrailingSlash = (root) => String(root ?? "").replace(/[\\/]+$/, "");
const dirtyFileKey = (path, on) => `${on ?? ""}:${path}`;

/** Literal substring replacement preserving exact line endings and `$` characters. */
export function replaceInText(text, query, replacement, { caseSensitive = false } = {}) {
  const src = String(text ?? ""), q = String(query ?? ""), rep = String(replacement ?? "");
  if (!q) return { nextText: src, count: 0 };
  const re = new RegExp(escapeRegex(q), caseSensitive ? "g" : "gi");
  let count = 0;
  const nextText = src.replace(re, () => { count++; return rep; });
  return { nextText, count };
}

/** Splits a single preview line into plain text and literal match segments. */
export function previewSegments(lineText, query, replacement, { caseSensitive = false, maxMatches = 12 } = {}) {
  const src = String(lineText ?? ""), q = String(query ?? ""), rep = String(replacement ?? "");
  if (!src || !q) return [{ kind: "text", text: src || " " }];
  const re = new RegExp(escapeRegex(q), caseSensitive ? "g" : "gi");
  const out = [];
  let last = 0, count = 0, m;
  while ((m = re.exec(src)) !== null && count < maxMatches) {
    if (m.index > last) out.push({ kind: "text", text: src.slice(last, m.index) });
    out.push({ kind: "match", text: m[0], replacement: rep });
    last = m.index + m[0].length;
    count++;
    if (!m[0].length) break;
  }
  if (last < src.length) out.push({ kind: "text", text: src.slice(last) });
  return out.length ? out : [{ kind: "text", text: src || " " }];
}

/**
 * Replaces literal `query` with `replacement` across `relPaths` using the
 * single `lib/remoteFs.js` write path. Skips unsaved dirty editor buffers and
 * reports SHA-256 conflicts without overwriting concurrent edits.
 */
export async function replaceInFiles(root, on, relPaths, query, replacement, { caseSensitive = false, dirtyKeys = {} } = {}) {
  const q = String(query ?? "");
  if (!root || !q) return { filesChanged: 0, replacements: 0, conflicts: [], skippedDirty: [], errors: [] };
  const base = withoutTrailingSlash(root);
  const seen = new Set();
  const dirty = dirtyKeys && typeof dirtyKeys === "object" ? dirtyKeys : {};
  let filesChanged = 0, replacements = 0;
  const conflicts = [], skippedDirty = [], errors = [];
  for (const rel of Array.isArray(relPaths) ? relPaths : []) {
    if (!rel || seen.has(rel)) continue;
    seen.add(rel);
    const abs = `${base}/${rel}`;
    if (dirty[dirtyFileKey(abs, on)]) {
      skippedDirty.push(rel);
      continue;
    }
    let before;
    try {
      before = await readText(abs, on);
    } catch (e) {
      errors.push({ path: rel, message: String(e?.message ?? e) });
      continue;
    }
    if (before === null || before === undefined || before.includes("\0")) continue;
    const { nextText, count } = replaceInText(before, q, replacement, { caseSensitive });
    if (!count) continue;
    try {
      await saveText(abs, nextText, before, on);
      filesChanged++;
      replacements += count;
    } catch (e) {
      if (e instanceof SaveError && e.kind === "conflict") conflicts.push(rel);
      else errors.push({ path: rel, message: String(e?.message ?? e) });
    }
  }
  return { filesChanged, replacements, conflicts, skippedDirty, errors };
}

/**
 * Searches `root` for `query`. rg's exit codes matter: 0 has hits, 1 means none,
 * 2 is a refusal (bad pattern, unreadable tree) and falls back to Git; a
 * rejected exec means rg is not installed here.
 * @returns {Promise<{hits: object[], tool: "rg"|"git"|null, limited: boolean}>}
 */
export async function search(root, on, query, { limit = MAX_HITS, caseSensitive = false, literal = false } = {}) {
  const text = String(query ?? "");
  if (!text.trim()) return { hits: [], tool: null, limited: false };
  const caseFlag = caseSensitive ? "--case-sensitive" : literal ? "--ignore-case" : "--smart-case";
  const args = ["--vimgrep", caseFlag, ...(literal ? ["--fixed-strings"] : []), "--no-heading", "--color", "never", "--max-columns", "400", "--max-columns-preview", "-e", text];
  const rg = await exec("rg", args, { cwd: root, on, timeout: 60_000 }).catch(() => null);
  if (rg && rg.code === 0) {
    // Parse one past the cap: exactly-limit hits is a complete answer, not a cut one.
    const found = parseRgOutput(rg.stdout, limit + 1);
    return { hits: found.slice(0, limit), tool: "rg", limited: found.length > limit };
  }
  if (rg && rg.code === 1) return { hits: [], tool: "rg", limited: false };
  const gitArgs = [...READ, "grep", "-n", "-I", "--no-color", ...(literal ? ["-F"] : []), ...(caseSensitive ? [] : literal ? ["-i"] : []), "-e", text];
  const git = await exec("git", gitArgs, { cwd: root, on, timeout: 60_000 }).catch(() => null);
  if (!git) throw new Error("neither rg nor git could search here");
  if (git.code === 0) {
    const found = parseGitGrepOutput(git.stdout, limit + 1);
    return { hits: found.slice(0, limit), tool: "git", limited: found.length > limit };
  }
  if (git.code === 1) return { hits: [], tool: "git", limited: false };
  throw new Error((git.stderr || git.stdout || `git grep exited ${git.code}`).trim());
}
