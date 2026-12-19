// Source Control that changes things: staging one file or all of them,
// unstaging, committing what is staged (or just the picked rows), the index and
// working-tree diffs, the branch's distance from its upstream, fetch / pull /
// push, branches, and the one call that hands review notes to a running agent.
//
// Two rules from the README live here: `commitStaged` names no pathspec, so it
// commits the index and nothing else (a stage-all action stays explicit), and
// every path goes after `--`, so a filename can never be read as a revision or
// an option.
import { exec, readTextFile, hc } from "herdr";
import { READ } from "./git.js";
import { countLines, hashDiff, hunks } from "./changes.js";
import { base64Text, payloadChunks } from "./remoteFs.js";
import { localWindows, powershell } from "./powershell.js";

const run = (root, on, args, timeout) =>
  exec("git", [...READ, ...args], { cwd: root, on, ...(timeout ? { timeout } : {}) });

const ok = (r) => {
  if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || `git exited ${r.code}`);
  return r;
};

/** Stages the given paths, deletions included. Never "everything" by accident. */
export async function stage(root, on, paths) {
  if (!Array.isArray(paths) || !paths.length) throw new Error("no paths to stage");
  ok(await run(root, on, ["add", "-A", "--", ...paths]));
}

/** Stages every change in the checkout. The caller asks for this explicitly. */
export async function stageAll(root, on) {
  ok(await run(root, on, ["add", "-A"]));
}

/** Takes the given paths back out of the index, keeping the working tree. */
export async function unstage(root, on, paths, hasHead = true) {
  ok(await run(root, on, hasHead
    ? ["restore", "--staged", "--", ...paths]
    : ["rm", "--cached", "-r", "-q", "--", ...paths]));
}

/** Empties the index, keeping every working-tree change. */
export async function unstageAll(root, on, hasHead = true) {
  ok(await run(root, on, hasHead
    ? ["reset", "-q", "HEAD"]
    : ["rm", "--cached", "-r", "-q", "."]));
}

/**
 * Commits what is staged. No pathspec and no `add`: an unchanged index is an
 * error from Git, not a commit of everything.
 * @param {{ summary: string, body?: string, amend?: boolean }} message
 */
export async function commitStaged(root, on, { summary, body = "", amend = false }) {
  const text = String(summary ?? "").trim();
  if (!text) throw new Error("a commit needs a summary");
  const more = String(body ?? "").trim();
  ok(await run(root, on, ["commit", "-m", text, ...(more ? ["-m", more] : []), ...(amend ? ["--amend"] : [])]));
}

const pathsOf = (files) => files.flatMap((f) => (f.from ? [f.from, f.path] : [f.path]));

/**
 * Commits just the picked rows of a change list, through the index: stage the
 * picked paths, take every unticked tracked path back out of the index (one
 * that was staged elsewhere must not ride along), then commit the index with
 * no pathspec. Unticked untracked paths are skipped because `git restore
 * --staged` fails on a path Git does not know.
 * @param {{ picked: { path: string, from?: string, status?: string, fresh?: boolean }[],
 *   unticked?: { path: string, from?: string, status?: string, fresh?: boolean }[],
 *   hasHead?: boolean, summary: string, body?: string }} request
 */
export async function commitPicked(root, on, { picked, unticked = [], hasHead = true, summary, body = "" }) {
  // With a HEAD, empty the index first: a staged path the dialog never listed
  // (a change list past its row limit) must not ride into this commit.
  if (hasHead) await unstageAll(root, on, true);
  await stage(root, on, pathsOf(picked));
  if (!hasHead) {
    const tracked = unticked.filter((f) => f.status !== "?" && !f.fresh);
    if (tracked.length) await unstage(root, on, pathsOf(tracked), false);
  }
  await commitStaged(root, on, { summary, body });
}

/**
 * One changed file's diff: `staged` for index against HEAD, else working tree
 * against the index. An untracked file has no diff, so its text is the diff.
 * @returns {Promise<{ lines?: string[], note?: string }>}
 */
export async function fileDiff(root, on, file, { staged = false } = {}) {
  if (!staged && file.status === "?") {
    const text = await readTextFile(`${root}/${file.path}`, { on }).catch(() => null);
    if (text === null) return { note: "unreadable" };
    if (text.includes("\0")) return { note: "binary" };
    return {
      lines: [`@@ -0,0 +1,${countLines(text)} @@`, ...text.slice(0, 400000).replace(/\n$/, "").split("\n").slice(0, 3000).map((l) => `+${l}`)],
      diffHash: hashDiff(text),
    };
  }
  const paths = file.from ? [file.from, file.path] : [file.path];
  const r = await run(root, on, ["diff", ...(staged ? ["--cached"] : []), "--find-renames", "--no-ext-diff", "--no-textconv", "--no-color", "--", ...paths]);
  ok(r);
  return hunks(r.stdout, Boolean(file.binary));
}

/**
 * Throws away a path's working-tree changes only: an untracked file is deleted,
 * a tracked one goes back to what the index holds, so anything already staged
 * stays staged (the Changes row discards work, not the index).
 */
export async function discardWorktree(root, on, file) {
  const paths = file.from ? [file.from, file.path] : [file.path];
  ok(await run(root, on, file.status === "?"
    ? ["clean", "-f", "-q", "--", ...paths]
    : ["restore", "--worktree", "--", ...paths]));
}

const APPLY_HUNK_SH = [
  "mode=$1; shift",
  'if printf QQ== | base64 -d >/dev/null 2>&1; then dec="base64 -d"',
  'elif printf QQ== | base64 -D >/dev/null 2>&1; then dec="base64 -D"',
  'else echo "no base64 decoder on this machine" >&2; exit 4',
  "fi",
  'case "$mode" in',
  '  stage) printf "%s" "$@" | $dec | git apply --unidiff-zero --whitespace=nowarn --cached - ;;',
  '  unstage) printf "%s" "$@" | $dec | git apply --unidiff-zero --whitespace=nowarn --cached --reverse - ;;',
  '  discard) printf "%s" "$@" | $dec | git apply --unidiff-zero --whitespace=nowarn --reverse - ;;',
  '  *) echo "invalid hunk mode" >&2; exit 2 ;;',
  "esac",
].join("\n");

const APPLY_HUNK_PS = [
  "param($mode, $b64)",
  "$tmp = [IO.Path]::GetTempFileName()",
  "try {",
  "  [IO.File]::WriteAllBytes($tmp, [Convert]::FromBase64String($b64))",
  "  $ga = @('apply', '--unidiff-zero', '--whitespace=nowarn')",
  "  if ($mode -eq 'stage') { $ga += '--cached' }",
  "  elseif ($mode -eq 'unstage') { $ga += @('--cached', '--reverse') }",
  "  elseif ($mode -eq 'discard') { $ga += '--reverse' }",
  "  else { throw 'invalid hunk mode' }",
  "  $ga += $tmp",
  "  & git @ga",
  "  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }",
  "} finally {",
  "  Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue",
  "}",
].join("; ");

export async function applyHunk(root, on, patchText, { cached = false, reverse = false } = {}) {
  const patch = String(patchText ?? "");
  if (!patch.trim()) throw new Error("empty hunk patch");
  const mode = cached && reverse ? "unstage" : cached ? "stage" : reverse ? "discard" : null;
  if (!mode) throw new Error("invalid hunk mode");
  if (localWindows(on)) {
    const b64 = base64Text(patch);
    if (b64.length > 24_000) throw new Error("hunk patch is too large for Windows command line");
    await powershell(APPLY_HUNK_PS, [mode, b64], { cwd: root });
    return;
  }
  const chunks = payloadChunks(patch);
  if (!chunks.length) throw new Error("empty hunk patch");
  ok(await exec("sh", ["-c", APPLY_HUNK_SH, "herdr-ade", mode, ...chunks], { cwd: root, on }));
}

export const stageHunk = (root, on, patchText) => applyHunk(root, on, patchText, { cached: true });
export const unstageHunk = (root, on, patchText) => applyHunk(root, on, patchText, { cached: true, reverse: true });
export const discardHunk = (root, on, patchText) => applyHunk(root, on, patchText, { reverse: true });

/** How far the branch is from its upstream; all zeroes when it has none. */
export async function aheadBehind(root, on) {
  const [up, counts] = await Promise.all([
    run(root, on, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]),
    // --left-right --count: upstream-only first, HEAD-only second.
    run(root, on, ["rev-list", "--left-right", "--count", "@{u}...HEAD"]),
  ]);
  const upstream = up.code === 0 ? up.stdout.trim() : null;
  if (!upstream) return { upstream: null, ahead: 0, behind: 0 };
  const r = ok(counts);
  const [behind, ahead] = r.stdout.trim().split(/\s+/).map((n) => Number(n) || 0);
  return { upstream, ahead, behind };
}

export async function fetch(root, on) {
  ok(await run(root, on, ["fetch", "--prune"], 300_000));
}

/** A plain pull: the checkout's own Git configuration decides how to merge. */
export async function pull(root, on) {
  ok(await run(root, on, ["pull"], 300_000));
}

export async function push(root, on, upstream = null) {
  ok(await run(root, on, upstream ? ["push"] : ["push", "-u", "origin", "HEAD"], 300_000));
}

export async function createBranch(root, on, name, base = null) {
  const branch = String(name ?? "").trim();
  if (!branch || branch.startsWith("-")) throw new Error("a branch needs a valid name");
  const start = base == null ? "" : String(base).trim();
  if (start.startsWith("-")) throw new Error("invalid base branch");
  ok(await run(root, on, ["switch", "-c", branch, ...(start ? [start] : [])]));
}

export async function deleteBranch(root, on, name) {
  const branch = String(name ?? "").trim();
  if (!branch || branch.startsWith("-")) throw new Error("a branch needs a valid name");
  ok(await run(root, on, ["branch", "-d", "--", branch]));
}

const STASH_REF = /^stash@\{\d+\}$/;
const validStashRef = (ref) => {
  const s = String(ref ?? "").trim();
  if (!STASH_REF.test(s)) throw new Error("invalid stash reference");
  return s;
};

/** Lists stashes newest-first: `[{ ref, message, when }]`. */
export async function listStashes(root, on) {
  const r = await run(root, on, ["stash", "list", "--format=%gd%x1f%gs%x1f%cr"]);
  if (r.code !== 0) return [];
  return r.stdout.split("\n").filter(Boolean).map((line) => {
    const [ref = "", message = "", when = ""] = line.split("\x1f");
    return { ref, message, when };
  }).filter((s) => STASH_REF.test(s.ref));
}

/** Stashes tracked and untracked working-tree changes (`git stash push -u`). */
export async function stashPush(root, on, message = "") {
  const msg = String(message ?? "").trim();
  ok(await run(root, on, ["stash", "push", "--include-untracked", ...(msg ? [`--message=${msg}`] : [])]));
}

export async function stashApply(root, on, ref) {
  ok(await run(root, on, ["stash", "apply", validStashRef(ref)]));
}

export async function stashPop(root, on, ref) {
  ok(await run(root, on, ["stash", "pop", validStashRef(ref)]));
}

export async function stashDrop(root, on, ref) {
  ok(await run(root, on, ["stash", "drop", validStashRef(ref)]));
}

/**
 * Hands text to a running agent as its next message, so review notes land where
 * the person would type them.
 * @param {string} address an agent address from `agents()`
 */
export async function sendToAgent(address, text) {
  if (!address) throw new Error("no agent to send to");
  const r = await hc(["send", address, text]);
  if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || `hc send exited ${r.code}`);
}
