// Source Control's write side, exercised against real checkouts: staging,
// unstaging, committing the index only or a picked subset, index vs
// working-tree diffs, the upstream gap, fetch/pull/push over a real bare
// remote, and branches.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const mock = "data:text/javascript," + encodeURIComponent(`
  export const exec = (...args) => globalThis.adeScmHost.exec(...args);
  export const hc = (...args) => globalThis.adeScmHost.hc(...args);
  export const readTextFile = (...args) => globalThis.adeScmHost.readTextFile(...args);
  export const writeTextFile = (...args) => globalThis.adeScmHost.writeTextFile?.(...args);
  export const window = () => globalThis.adeScmHost.window?.() ?? { platform: "linux" };
  export const spaces = () => [];
  export const panes = () => [];
  export const focused = () => null;
`);
const hook = registerHooks({ resolve: (id, ctx, next) => id === "herdr" ? { url: mock, shortCircuit: true } : next(id, ctx) });
const {
  stage, stageAll, unstage, unstageAll, commitStaged, commitPicked, fileDiff, discardWorktree,
  stageHunk, unstageHunk, discardHunk, listStashes, stashPush, stashApply, stashPop, stashDrop,
  aheadBehind, fetch, pull, push, createBranch, deleteBranch, sendToAgent,
} = await import("../mods/herdr-ade/lib/scm.js");
const { parseRawPatch, buildHunkPatch, hashDiff, unifiedRows } = await import("../mods/herdr-ade/lib/changes.js");
hook.deregister();

const run = (cmd, args, { cwd, timeout } = {}) => new Promise((resolve, reject) => {
  execFile(cmd, args, { cwd, timeout, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } }, (error, stdout, stderr) => {
    if (error && typeof error.code !== "number") reject(error);
    else resolve({ code: error?.code ?? 0, stdout, stderr });
  });
});

function useHost({ hc = async () => ({ code: 0, stdout: "", stderr: "" }) } = {}) {
  const calls = { exec: [], hc: [] };
  globalThis.adeScmHost = {
    exec: (cmd, args, opts = {}) => { calls.exec.push([cmd, args, opts]); return run(cmd, args, opts); },
    hc: (args) => { calls.hc.push(args); return hc(args); },
    readTextFile: async (path) => readFile(path, "utf8").catch(() => null),
  };
  return calls;
}

const posix = process.platform === "win32" ? { skip: "requires a POSIX Git fixture" } : {};

async function repository(t) {
  const root = await mkdtemp(join(tmpdir(), "ade scm write "));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = (...args) => run("git", ["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", ...args], { cwd: root });
  const ok = async (...args) => {
    const r = await git(...args);
    assert.equal(r.code, 0, r.stderr || r.stdout);
    return r;
  };
  await ok("init", "-q", "-b", "main");
  for (const [key, value] of [["user.name", "Fixture"], ["user.email", "test@example.invalid"], ["commit.gpgsign", "false"], ["core.hooksPath", "/dev/null"]]) {
    await ok("config", key, value);
  }
  const write = async (name, text) => { await writeFile(join(root, name), text); };
  const status = async () => (await ok("status", "--porcelain=v1")).stdout.replace(/\n$/, "").split("\n").filter(Boolean);
  return { root, git, ok, write, status };
}

test("staging nothing is an error, not a stage-all", async () => {
  useHost();
  await assert.rejects(stage("/repo", null, []), /no paths to stage/);
  await assert.rejects(stage("/repo", null, undefined), /no paths to stage/);
});

test("staging one file leaves the other in the working tree", posix, async (t) => {
  const repo = await repository(t);
  await repo.write("a.txt", "a1\n"); await repo.write("b.txt", "b1\n");
  await repo.ok("add", "-A"); await repo.ok("commit", "-qm", "first");
  await repo.write("a.txt", "a2\n"); await repo.write("b.txt", "b2\n");
  useHost();

  await stage(repo.root, null, ["a.txt"]);
  assert.deepEqual(await repo.status(), ["M  a.txt", " M b.txt"]);
  await stageAll(repo.root, null);
  assert.deepEqual(await repo.status(), ["M  a.txt", "M  b.txt"]);
});

test("unstaging keeps the working-tree change", posix, async (t) => {
  const repo = await repository(t);
  await repo.write("a.txt", "a1\n");
  await repo.ok("add", "-A"); await repo.ok("commit", "-qm", "first");
  await repo.write("a.txt", "a2\n");
  await repo.ok("add", "-A");
  useHost();

  await unstage(repo.root, null, ["a.txt"]);
  assert.deepEqual(await repo.status(), [" M a.txt"]);
  assert.equal(await readFile(join(repo.root, "a.txt"), "utf8"), "a2\n");
  await repo.ok("add", "-A");
  await unstageAll(repo.root, null);
  assert.deepEqual(await repo.status(), [" M a.txt"]);
});

test("unstaging works before the first commit", posix, async (t) => {
  const repo = await repository(t);
  await repo.write("a.txt", "a1\n");
  await repo.ok("add", "-A");
  useHost();

  await unstage(repo.root, null, ["a.txt"], false);
  assert.deepEqual(await repo.status(), ["?? a.txt"]);
  await stage(repo.root, null, ["a.txt"]);
  await unstageAll(repo.root, null, false);
  assert.deepEqual(await repo.status(), ["?? a.txt"]);
  assert.equal(await readFile(join(repo.root, "a.txt"), "utf8"), "a1\n");
});

test("a commit takes the index only, with its body", posix, async (t) => {
  const repo = await repository(t);
  await repo.write("a.txt", "a1\n"); await repo.write("b.txt", "b1\n");
  await repo.ok("add", "-A"); await repo.ok("commit", "-qm", "first");
  await repo.write("a.txt", "a2\n"); await repo.write("b.txt", "b2\n");
  useHost();

  await stage(repo.root, null, ["a.txt"]);
  await commitStaged(repo.root, null, { summary: "second", body: "why\nand how" });
  const log = await repo.ok("log", "-1", "--format=%s%x1f%b");
  assert.equal(log.stdout, "second\x1fwhy\nand how\n\n");
  assert.deepEqual(await repo.ok("show", "--format=", "--name-only", "HEAD").then((r) => r.stdout.trim().split("\n")), ["a.txt"]);
  assert.deepEqual(await repo.status(), [" M b.txt"]);
});

test("a commit needs a summary and a staged change", posix, async (t) => {
  const repo = await repository(t);
  await repo.write("a.txt", "a1\n");
  await repo.ok("add", "-A"); await repo.ok("commit", "-qm", "first");
  useHost();

  await assert.rejects(commitStaged(repo.root, null, { summary: "   " }), /summary/);
  await repo.write("a.txt", "a2\n");
  await assert.rejects(commitStaged(repo.root, null, { summary: "empty index" }), (error) => {
    assert.ok(/nothing added to commit|no changes added/i.test(error.message), error.message);
    return true;
  });
  // …and the working-tree change is still there, uncommitted.
  assert.deepEqual(await repo.status(), [" M a.txt"]);
});

test("amend replaces the last commit instead of adding one", posix, async (t) => {
  const repo = await repository(t);
  await repo.write("a.txt", "a1\n");
  await repo.ok("add", "-A"); await repo.ok("commit", "-qm", "first");
  await repo.write("a.txt", "a2\n");
  await repo.ok("add", "-A");
  useHost();

  await commitStaged(repo.root, null, { summary: "first, reworded", amend: true });
  assert.equal((await repo.ok("rev-list", "--count", "HEAD")).stdout.trim(), "1");
  assert.equal((await repo.ok("log", "-1", "--format=%s")).stdout.trim(), "first, reworded");
  assert.deepEqual(await repo.status(), []);
});

test("a picked-only commit touches only the picked paths", posix, async (t) => {
  const repo = await repository(t);
  await repo.write("a.txt", "a1\n"); await repo.write("b.txt", "b1\n");
  await repo.ok("add", "-A"); await repo.ok("commit", "-qm", "first");
  await repo.write("a.txt", "a2\n"); await repo.write("b.txt", "b2\n");
  useHost();

  await commitPicked(repo.root, null, {
    picked: [{ path: "b.txt", status: "M" }],
    unticked: [{ path: "a.txt", status: "M" }],
    hasHead: true,
    summary: "b only",
  });
  assert.deepEqual((await repo.ok("show", "--format=", "--name-only", "HEAD")).stdout.trim().split("\n"), ["b.txt"]);
  assert.deepEqual(await repo.status(), [" M a.txt"]);
});

test("an unticked path staged elsewhere leaves the index, change kept", posix, async (t) => {
  const repo = await repository(t);
  await repo.write("a.txt", "a1\n"); await repo.write("b.txt", "b1\n");
  await repo.ok("add", "-A"); await repo.ok("commit", "-qm", "first");
  // a.txt is staged by someone else (the Source Control panel); b.txt is not.
  await repo.write("a.txt", "a2\n"); await repo.ok("add", "a.txt");
  await repo.write("b.txt", "b2\n");
  const calls = useHost();

  await commitPicked(repo.root, null, {
    picked: [{ path: "b.txt", status: "M" }],
    unticked: [{ path: "a.txt", status: "M" }],
    hasHead: true,
    summary: "b only",
  });
  assert.deepEqual((await repo.ok("show", "--format=", "--name-only", "HEAD")).stdout.trim().split("\n"), ["b.txt"]);
  assert.deepEqual(await repo.status(), [" M a.txt"]);
  assert.equal(await readFile(join(repo.root, "a.txt"), "utf8"), "a2\n");
  assert.equal((await repo.ok("diff", "--cached", "--name-only")).stdout.trim(), "", "nothing stays staged");
});

test("a staged path the dialog never listed does not ride along", posix, async (t) => {
  const repo = await repository(t);
  await repo.write("a.txt", "a1\n"); await repo.write("b.txt", "b1\n");
  await repo.ok("add", "-A"); await repo.ok("commit", "-qm", "first");
  // a.txt is staged but sits past the change list's row limit, so the dialog
  // neither shows nor ticks it.
  await repo.write("a.txt", "a2\n"); await repo.ok("add", "a.txt");
  await repo.write("b.txt", "b2\n");

  await commitPicked(repo.root, null, {
    picked: [{ path: "b.txt", status: "M" }],
    unticked: [],
    hasHead: true,
    summary: "b only",
  });
  assert.deepEqual((await repo.ok("show", "--format=", "--name-only", "HEAD")).stdout.trim().split("\n"), ["b.txt"]);
  assert.equal((await repo.ok("diff", "--cached", "--name-only")).stdout.trim(), "", "the unseen staged path did not stay staged");
});

test("an unticked untracked path does not fail the commit", posix, async (t) => {
  const repo = await repository(t);
  await repo.write("a.txt", "a1\n");
  await repo.ok("add", "-A"); await repo.ok("commit", "-qm", "first");
  await repo.write("a.txt", "a2\n");
  await repo.write("scratch.txt", "throwaway\n");
  const calls = useHost();

  await commitPicked(repo.root, null, {
    picked: [{ path: "a.txt", status: "M" }],
    unticked: [{ path: "scratch.txt", status: "?", fresh: true }],
    hasHead: true,
    summary: "a only",
  });
  assert.deepEqual(await repo.status(), ["?? scratch.txt"]);
  assert.equal(await readFile(join(repo.root, "scratch.txt"), "utf8"), "throwaway\n");
  assert.ok(!calls.exec.some(([, args]) => args.includes("restore") || args.includes("rm")), "an untracked path is never unstaged");
});

test("the picked commit passes no pathspec and no add to git commit", posix, async (t) => {
  const repo = await repository(t);
  await repo.write("a.txt", "a1\n"); await repo.write("b.txt", "b1\n");
  await repo.ok("add", "-A"); await repo.ok("commit", "-qm", "first");
  await repo.write("a.txt", "a2\n"); await repo.write("b.txt", "b2\n");
  const calls = useHost();

  await commitPicked(repo.root, null, {
    picked: [{ path: "b.txt", status: "M" }],
    unticked: [{ path: "a.txt", status: "M" }],
    hasHead: true,
    summary: "b only",
    body: "why",
  });
  const adds = calls.exec.filter(([, args]) => args.includes("add"));
  assert.equal(adds.length, 1, "one explicit add");
  assert.deepEqual(adds[0][1].slice(adds[0][1].indexOf("--") + 1), ["b.txt"], "the add names only the picked path");
  const commit = calls.exec.find(([, args]) => args.includes("commit"));
  assert.ok(commit, "the commit ran");
  assert.ok(!commit[1].includes("add"), "no add inside the commit call");
  assert.ok(!commit[1].includes("--"), `commit carries no pathspec: ${commit[1].join(" ")}`);
  assert.deepEqual(commit[1].slice(commit[1].indexOf("commit") + 1), ["-m", "b only", "-m", "why"]);
});

test("the index diff and the working-tree diff are different pictures", posix, async (t) => {
  const repo = await repository(t);
  await repo.write("a.txt", "one\n");
  await repo.ok("add", "-A"); await repo.ok("commit", "-qm", "first");
  await repo.write("a.txt", "one\nstaged\n");
  await repo.ok("add", "-A");
  await repo.write("a.txt", "one\nstaged\nworktree\n");
  useHost();

  const staged = await fileDiff(repo.root, null, { path: "a.txt", status: "M" }, { staged: true });
  const worktree = await fileDiff(repo.root, null, { path: "a.txt", status: "M" });
  assert.ok(staged.lines.some((l) => l === "+staged"), staged.lines.join("\n"));
  assert.ok(!staged.lines.some((l) => l.includes("worktree")), staged.lines.join("\n"));
  assert.deepEqual(worktree.lines.filter((l) => l.startsWith("+")), ["+worktree"]);
});

test("an untracked file is shown as the lines it adds", posix, async (t) => {
  const repo = await repository(t);
  await repo.write("new.txt", "one\ntwo\n");
  useHost();
  const diff = await fileDiff(repo.root, null, { path: "new.txt", status: "?" });
  assert.equal(diff.lines[0], "@@ -0,0 +1,2 @@");
  assert.deepEqual(diff.lines.slice(1), ["+one", "+two"]);
});

test("ahead and behind follow the upstream over a real remote", { skip: process.platform === "win32" ? "requires a POSIX Git fixture" : false }, async (t) => {
  const repo = await repository(t);
  const remote = join(repo.root, "remote.git");
  const elsewhere = join(repo.root, "elsewhere");
  await mkdir(remote);
  await run("git", ["-c", "core.hooksPath=/dev/null", "init", "-q", "--bare", "-b", "main"], { cwd: remote });
  await repo.write("a.txt", "a1\n");
  await repo.ok("add", "-A"); await repo.ok("commit", "-qm", "first");
  await repo.ok("remote", "add", "origin", remote);
  useHost();

  await push(repo.root, null);
  assert.deepEqual(await aheadBehind(repo.root, null), { upstream: "origin/main", ahead: 0, behind: 0 });

  await repo.write("a.txt", "a2\n");
  await repo.ok("commit", "-qam", "second");
  assert.deepEqual(await aheadBehind(repo.root, null), { upstream: "origin/main", ahead: 1, behind: 0 });

  const cloned = await run("git", ["clone", "-q", remote, elsewhere], { cwd: repo.root });
  assert.equal(cloned.code, 0, cloned.stderr);
  await writeFile(join(elsewhere, "a.txt"), "theirs\n");
  const theirs = await run("git", ["-c", "user.name=B", "-c", "user.email=b@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qam", "theirs"], { cwd: elsewhere });
  assert.equal(theirs.code, 0, theirs.stderr);
  const pushed = await run("git", ["push", "-q", "origin", "main"], { cwd: elsewhere });
  assert.equal(pushed.code, 0, pushed.stderr);
  await fetch(repo.root, null);
  assert.deepEqual(await aheadBehind(repo.root, null), { upstream: "origin/main", ahead: 1, behind: 1 });
  // Diverged: a plain pull refuses rather than guessing merge or rebase.
  await assert.rejects(pull(repo.root, null), /divergent|reconcile/i);

  // Behind only: pull fast-forwards.
  await repo.ok("reset", "--hard", "-q", "origin/main");
  await writeFile(join(elsewhere, "a.txt"), "third\n");
  const third = await run("git", ["-c", "user.name=B", "-c", "user.email=b@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qam", "third"], { cwd: elsewhere });
  assert.equal(third.code, 0, third.stderr);
  assert.equal((await run("git", ["push", "-q", "origin", "main"], { cwd: elsewhere })).code, 0);
  await fetch(repo.root, null);
  assert.deepEqual(await aheadBehind(repo.root, null), { upstream: "origin/main", ahead: 0, behind: 1 });
  await pull(repo.root, null);
  assert.equal(await readFile(join(repo.root, "a.txt"), "utf8"), "third\n");
  assert.deepEqual(await aheadBehind(repo.root, null), { upstream: "origin/main", ahead: 0, behind: 0 });
});

test("a branch with no upstream reports zeroes", posix, async (t) => {
  const repo = await repository(t);
  await repo.write("a.txt", "a1\n");
  await repo.ok("add", "-A"); await repo.ok("commit", "-qm", "first");
  useHost();
  assert.deepEqual(await aheadBehind(repo.root, null), { upstream: null, ahead: 0, behind: 0 });
});

test("branches are created from here and deleted when merged", posix, async (t) => {
  const repo = await repository(t);
  await repo.write("a.txt", "a1\n");
  await repo.ok("add", "-A"); await repo.ok("commit", "-qm", "first");
  useHost();

  await createBranch(repo.root, null, "feature/one");
  assert.equal((await repo.ok("rev-parse", "--abbrev-ref", "HEAD")).stdout.trim(), "feature/one");
  await assert.rejects(createBranch(repo.root, null, "  "), /name/);
  await assert.rejects(createBranch(repo.root, null, "-D"), /name/);
  await assert.rejects(createBranch(repo.root, null, "feature/two", "--force"), /base/);
  await repo.ok("switch", "-q", "main");
  await assert.rejects(deleteBranch(repo.root, null, "-D"), /name/);
  await deleteBranch(repo.root, null, "feature/one");
  assert.ok(!(await repo.ok("branch", "--format=%(refname:short)")).stdout.includes("feature/one"));
});

test("leading-dash filenames stay data behind -- in stage, diff, unstage, and discard", posix, async (t) => {
  const repo = await repository(t);
  await repo.write("-dash.txt", "one\n");
  await repo.ok("add", "--", "-dash.txt");
  await repo.ok("commit", "-qm", "base");
  await repo.write("-dash.txt", "two\n");
  useHost();

  const wtDiff = await fileDiff(repo.root, null, { path: "-dash.txt", status: "M" });
  assert.ok(wtDiff.lines.includes("+two"), wtDiff.lines.join("\n"));
  await stage(repo.root, null, ["-dash.txt"]);
  assert.deepEqual(await repo.status(), ["M  -dash.txt"]);
  await unstage(repo.root, null, ["-dash.txt"]);
  assert.deepEqual(await repo.status(), [" M -dash.txt"]);
  await discardWorktree(repo.root, null, { path: "-dash.txt", status: "M" });
  assert.deepEqual(await repo.status(), []);
  assert.equal(await readFile(join(repo.root, "-dash.txt"), "utf8"), "one\n");
});

test("discarding a row keeps what is already staged", posix, async (t) => {
  const repo = await repository(t);
  await repo.write("a.txt", "one\n");
  await repo.ok("add", "-A"); await repo.ok("commit", "-qm", "first");
  await repo.write("a.txt", "one\nstaged\n");
  await repo.ok("add", "-A");
  await repo.write("a.txt", "one\nstaged\nworktree\n");
  await repo.write("scratch.txt", "throwaway\n");
  useHost();

  await discardWorktree(repo.root, null, { path: "a.txt", status: "M" });
  assert.equal(await readFile(join(repo.root, "a.txt"), "utf8"), "one\nstaged\n");
  assert.deepEqual(await repo.status(), ["M  a.txt", "?? scratch.txt"]);

  await discardWorktree(repo.root, null, { path: "scratch.txt", status: "?" });
  assert.deepEqual(await repo.status(), ["M  a.txt"]);
  assert.equal(await readFile(join(repo.root, "scratch.txt"), "utf8").catch(() => null), null);
});

test("discarding a renamed entry passes both paths to restore", posix, async (t) => {
  const repo = await repository(t);
  await repo.write("orig.txt", "hello\nworld\nline3\nline4\n");
  await repo.ok("add", "-A"); await repo.ok("commit", "-qm", "first");
  // Worktree rename: move without staging, then intent-to-add so git reports ` R`.
  await rm(join(repo.root, "orig.txt"));
  await repo.write("moved.txt", "hello\nworld\nline3\nline4\n");
  await repo.ok("add", "-N", "moved.txt");
  const calls = useHost();

  await discardWorktree(repo.root, null, { path: "moved.txt", from: "orig.txt", status: "R" });
  const restore = calls.exec.find(([, args]) => args.includes("restore"));
  assert.ok(restore, "git restore ran");
  assert.deepEqual(restore[1].slice(restore[1].indexOf("--") + 1), ["orig.txt", "moved.txt"]);
  assert.equal(await readFile(join(repo.root, "orig.txt"), "utf8"), "hello\nworld\nline3\nline4\n");
});

test("review notes go to the agent's own terminal", async () => {
  const calls = useHost({ hc: async () => ({ code: 0, stdout: "", stderr: "" }) });
  await sendToAgent("wsl/t7", "src/a.ts:12: this leaks the timer");
  assert.deepEqual(calls.hc, [["send", "wsl/t7", "src/a.ts:12: this leaks the timer"]]);

  useHost({ hc: async () => ({ code: 1, stdout: "", stderr: "no such terminal" }) });
  await assert.rejects(sendToAgent("wsl/t7", "x"), /no such terminal/);
  await assert.rejects(sendToAgent("", "x"), /no agent/);
});

test("hunk actions stage, unstage, and discard individual hunks in a real repository", posix, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "ade-hunk-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = (...args) => run("git", ["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", ...args], { cwd: root });
  const ok = async (...args) => { const r = await git(...args); assert.equal(r.code, 0, r.stderr || r.stdout); return r; };
  await ok("init", "-q", "-b", "main");
  await ok("config", "user.name", "Fixture");
  await ok("config", "user.email", "test@example.invalid");
  const baseLines = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`);
  await writeFile(join(root, "notes.txt"), `${baseLines.join("\n")}\n`);
  await ok("add", "-A");
  await ok("commit", "-qm", "init");

  const edited = [...baseLines];
  edited[1] = "line 2 edited";
  edited[18] = "line 19 edited";
  await writeFile(join(root, "notes.txt"), `${edited.join("\n")}\n`);

  useHost();
  const d1 = await fileDiff(root, null, { path: "notes.txt", status: "M" }, { staged: false });
  assert.equal(d1.rawHunks.length, 2);
  assert.ok(d1.patchHeader.some((l) => l.startsWith("--- a/notes.txt")));
  assert.ok(d1.diffHash);
  const rows = unifiedRows(d1.lines).filter((r) => r.kind === "@");
  assert.deepEqual(rows.map((r) => r.hunkIndex), [0, 1]);

  await stageHunk(root, null, buildHunkPatch(d1.patchHeader, d1.rawHunks[0].raw));
  const stagedAfter = await fileDiff(root, null, { path: "notes.txt", status: "M" }, { staged: true });
  const unstagedAfter = await fileDiff(root, null, { path: "notes.txt", status: "M" }, { staged: false });
  assert.equal(stagedAfter.rawHunks.length, 1);
  assert.equal(unstagedAfter.rawHunks.length, 1);
  assert.notEqual(d1.diffHash, unstagedAfter.diffHash);

  await unstageHunk(root, null, buildHunkPatch(stagedAfter.patchHeader, stagedAfter.rawHunks[0].raw));
  const stagedEmpty = await fileDiff(root, null, { path: "notes.txt", status: "M" }, { staged: true });
  assert.equal(stagedEmpty.note, "empty");

  const d2 = await fileDiff(root, null, { path: "notes.txt", status: "M" }, { staged: false });
  assert.equal(d2.rawHunks.length, 2);
  await discardHunk(root, null, buildHunkPatch(d2.patchHeader, d2.rawHunks[1].raw));
  const finalContent = await readFile(join(root, "notes.txt"), "utf8");
  assert.ok(finalContent.includes("line 2 edited"));
  assert.ok(finalContent.includes("line 19\n"));
  assert.ok(!finalContent.includes("line 19 edited"));
});

test("parseRawPatch and hashDiff handle empty input and Windows applyHunk invokes PowerShell temp file", async () => {
  assert.deepEqual(parseRawPatch(""), { headerLines: [], hunks: [] });
  assert.equal(hashDiff(""), "");
  assert.notEqual(hashDiff("a"), hashDiff("b"));

  const recorded = [];
  globalThis.adeScmHost = {
    window: () => ({ platform: "windows" }),
    exec: async (cmd, args, opts) => { recorded.push([cmd, args, opts]); return { code: 0, stdout: "", stderr: "" }; },
    hc: async () => ({ code: 0, stdout: "", stderr: "" }),
    readTextFile: async () => null,
  };
  await stageHunk("C:/repo", null, "diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1 +1 @@\n-x\n+y\n");
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0][0], "powershell.exe");
  assert.ok(recorded[0][1].join(" ").includes("GetTempFileName"));
  assert.ok(recorded[0][1].join(" ").includes("LASTEXITCODE"));
});

test("stash push (with untracked), list, apply, pop, drop, and invalid ref validation", posix, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "ade-stash-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = (...args) => run("git", ["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", ...args], { cwd: root });
  const ok = async (...args) => { const r = await git(...args); assert.equal(r.code, 0, r.stderr || r.stdout); return r; };
  await ok("init", "-q", "-b", "main");
  await ok("config", "user.name", "Fixture");
  await ok("config", "user.email", "test@example.invalid");
  await writeFile(join(root, "a.txt"), "one\n");
  await ok("add", "-A");
  await ok("commit", "-qm", "init");

  useHost();
  assert.deepEqual(await listStashes(root, null), []);

  await writeFile(join(root, "a.txt"), "two\n");
  await writeFile(join(root, "new.txt"), "untracked\n");
  await stashPush(root, null, "-wip-test");
  assert.equal(await readFile(join(root, "a.txt"), "utf8"), "one\n");
  assert.equal(await readFile(join(root, "new.txt"), "utf8").catch(() => null), null);

  const listed = await listStashes(root, null);
  assert.equal(listed.length, 1);
  assert.equal(listed[0].ref, "stash@{0}");
  assert.ok(listed[0].message.includes("-wip-test"));

  await stashApply(root, null, "stash@{0}");
  assert.equal(await readFile(join(root, "a.txt"), "utf8"), "two\n");
  assert.equal((await listStashes(root, null)).length, 1);

  await stashDrop(root, null, "stash@{0}");
  assert.deepEqual(await listStashes(root, null), []);

  await stashPush(root, null, "second");
  await stashPop(root, null, "stash@{0}");
  assert.equal(await readFile(join(root, "a.txt"), "utf8"), "two\n");
  assert.deepEqual(await listStashes(root, null), []);

  await assert.rejects(() => stashDrop(root, null, "--all"), /invalid stash/);
  await assert.rejects(() => stashApply(root, null, "stash@{0};id"), /invalid stash/);
});
