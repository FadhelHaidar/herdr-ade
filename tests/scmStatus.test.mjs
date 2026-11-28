import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const mock = "data:text/javascript," + encodeURIComponent(`
  export const exec = (...args) => globalThis.adeScmHost.exec(...args);
  export const spaces = () => [];
  export const panes = () => [];
  export const focused = () => null;
`);
const hook = registerHooks({ resolve: (id, ctx, next) => id === "herdr" ? { url: mock, shortCircuit: true } : next(id, ctx) });
const { parseScmStatus, readScmStatus } = await import("../mods/herdr-ade/lib/scmStatus.js");
hook.deregister();

const run = (cmd, args, { cwd } = {}) => new Promise((resolve, reject) => {
  execFile(cmd, args, { cwd }, (error, stdout, stderr) => {
    if (error && typeof error.code !== "number") reject(error);
    else resolve({ code: error?.code ?? 0, stdout, stderr });
  });
});
function useHost() {
  const calls = [];
  globalThis.adeScmHost = { exec: (cmd, args, opts = {}) => { calls.push([cmd, args, opts]); return run(cmd, args, opts); } };
  return calls;
}
async function repository(t) {
  const root = await mkdtemp(join(tmpdir(), "ade scm "));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = (...args) => run("git", ["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", ...args], { cwd: root });
  const ok = async (...args) => {
    const r = await git(...args);
    assert.equal(r.code, 0, r.stderr || r.stdout);
    return r;
  };
  await ok("init", "-q");
  await ok("config", "user.name", "Fixture");
  await ok("config", "user.email", "test@example.invalid");
  return { root, git, ok };
}
const keyed = (entries) => Object.fromEntries(entries.map((entry) => [entry.path, entry]));
const posix = process.platform === "win32" ? { skip: "requires a POSIX Git fixture" } : {};

test("parser splits X and Y, keeps both sides, and groups unmerged codes first", () => {
  const text = [
    "MM both.txt",
    "AM added-then-modified.txt",
    "RM renamed-then-modified.txt", "old-name.txt",
    " D worktree-deleted.txt",
    "MD index-modified-worktree-deleted.txt",
    "A  staged-added.txt",
    " C copied-in-worktree.txt", "copy-source.txt",
    "C  copied-in-index.txt", "index-copy-source.txt",
    " R renamed-in-worktree.txt", "worktree-source.txt",
    "MR modified-then-renamed.txt", "index-path.txt",
    "T  type-changed.txt",
    "?? untracked file.txt",
    "UU both-modified.txt",
    "AA both-added.txt",
    "DD both-deleted.txt",
    "AU added-by-us.txt",
    "UD deleted-by-them.txt",
    "UA added-by-them.txt",
    "DU deleted-by-us.txt",
    "!! ignored.txt",
  ].join("\0") + "\0";
  const status = parseScmStatus(text);
  assert.deepEqual(status.staged, [
    { path: "both.txt", status: "M" },
    { path: "added-then-modified.txt", status: "A" },
    { path: "renamed-then-modified.txt", status: "R", from: "old-name.txt" },
    { path: "index-modified-worktree-deleted.txt", status: "M" },
    { path: "staged-added.txt", status: "A" },
    { path: "copied-in-index.txt", status: "C", from: "index-copy-source.txt" },
    { path: "modified-then-renamed.txt", status: "M" },
    { path: "type-changed.txt", status: "T" },
  ]);
  assert.deepEqual(status.unstaged, [
    { path: "both.txt", status: "M" },
    { path: "added-then-modified.txt", status: "M" },
    { path: "renamed-then-modified.txt", status: "M" },
    { path: "worktree-deleted.txt", status: "D" },
    { path: "index-modified-worktree-deleted.txt", status: "D" },
    { path: "copied-in-worktree.txt", status: "C", from: "copy-source.txt" },
    { path: "renamed-in-worktree.txt", status: "R", from: "worktree-source.txt" },
    { path: "modified-then-renamed.txt", status: "R", from: "index-path.txt" },
  ]);
  assert.deepEqual(status.untracked, [{ path: "untracked file.txt", status: "?" }]);
  assert.deepEqual(status.conflicts, [
    { path: "both-modified.txt", status: "UU" },
    { path: "both-added.txt", status: "AA" },
    { path: "both-deleted.txt", status: "DD" },
    { path: "added-by-us.txt", status: "AU" },
    { path: "deleted-by-them.txt", status: "UD" },
    { path: "added-by-them.txt", status: "UA" },
    { path: "deleted-by-us.txt", status: "DU" },
  ]);
  assert.equal(status.limited, false);
  assert.equal(status.staged.concat(status.unstaged).some((entry) => entry.path === "both-modified.txt"), false);
});

test("parser keeps literal NUL paths without trimming, quoting, or newline splitting", () => {
  const status = parseScmStatus("R   leading space\nand newline.txt\0old name\nline.txt\0??  two spaces.txt\0?? héllo ’.txt\0");
  assert.deepEqual(status.staged, [{ path: " leading space\nand newline.txt", status: "R", from: "old name\nline.txt" }]);
  assert.deepEqual(status.untracked, [{ path: " two spaces.txt", status: "?" }, { path: "héllo ’.txt", status: "?" }]);
  assert.deepEqual(status.unstaged, []);
  assert.deepEqual(status.conflicts, []);
});

test("parser bounds records without splitting a rename pair", () => {
  const text = "R  new.txt\0old.txt\0MM both.txt\0?? later.txt\0";
  const one = parseScmStatus(text, { limit: 1 });
  assert.deepEqual(one.staged, [{ path: "new.txt", status: "R", from: "old.txt" }]);
  assert.deepEqual(one.unstaged, []);
  assert.deepEqual(one.untracked, []);
  assert.equal(one.limited, true);

  const two = parseScmStatus(text, { limit: 2 });
  assert.equal(two.staged.length, 2);
  assert.equal(two.unstaged.length, 1);
  assert.equal(two.limited, true);

  const exact = parseScmStatus("R  new.txt\0old.txt\0", { limit: 1 });
  assert.deepEqual(exact.staged, [{ path: "new.txt", status: "R", from: "old.txt" }]);
  assert.equal(exact.limited, false);

  const empty = parseScmStatus(text, { limit: 0 });
  assert.deepEqual(empty, { staged: [], unstaged: [], untracked: [], conflicts: [], limited: true });
  assert.deepEqual(parseScmStatus(""), { staged: [], unstaged: [], untracked: [], conflicts: [], limited: false });
});

test("truncated stdout never exposes a partial path or rename pair", () => {
  const okay = "?? complete.txt\0";
  for (const tail of ["M  partial", "R  relocated.txt\0frag", "R  relocated.txt\0", "bad-prefix\0"]) {
    assert.deepEqual(parseScmStatus(okay + tail), {
      staged: [], unstaged: [], conflicts: [], untracked: [{ path: "complete.txt", status: "?" }], limited: true,
    });
  }
});

test("wrapper reads a real checkout's renames, dual states, and untracked files", posix, async (t) => {
  const { root, ok } = await repository(t);
  const renameBody = Array.from({ length: 20 }, (_, i) => `space line ${i + 1}\n`).join("");
  await mkdir(join(root, "sub"));
  await writeFile(join(root, "a.txt"), "one\n");
  await writeFile(join(root, "sub", "space name.txt"), renameBody);
  await writeFile(join(root, "line\nbreak.txt"), "one\n");
  await writeFile(join(root, "gone.txt"), "one\n");
  await writeFile(join(root, "delete-me.txt"), "delete me only\n");
  await ok("add", "-A");
  await ok("commit", "-qm", "base");

  await writeFile(join(root, "a.txt"), "two\n");
  await ok("add", "--", "a.txt");
  await writeFile(join(root, "a.txt"), "three\n");
  await ok("mv", "--", "sub/space name.txt", "renamed name.txt");
  await writeFile(join(root, "renamed name.txt"), renameBody + "changed\n");
  await writeFile(join(root, "line\nbreak.txt"), "two\n");
  await rm(join(root, "gone.txt"));
  await ok("rm", "-q", "--", "delete-me.txt");
  await writeFile(join(root, "staged.txt"), "new\n");
  await ok("add", "--", "staged.txt");
  await writeFile(join(root, "new file.txt"), "new\n");

  const calls = useHost();
  const status = await readScmStatus(root, "wsl");
  assert.deepEqual(keyed(status.staged), {
    "a.txt": { path: "a.txt", status: "M" },
    "delete-me.txt": { path: "delete-me.txt", status: "D" },
    "renamed name.txt": { path: "renamed name.txt", status: "R", from: "sub/space name.txt" },
    "staged.txt": { path: "staged.txt", status: "A" },
  });
  assert.deepEqual(keyed(status.unstaged), {
    "a.txt": { path: "a.txt", status: "M" },
    "gone.txt": { path: "gone.txt", status: "D" },
    "line\nbreak.txt": { path: "line\nbreak.txt", status: "M" },
    "renamed name.txt": { path: "renamed name.txt", status: "M" },
  });
  assert.deepEqual(status.untracked, [{ path: "new file.txt", status: "?" }]);
  assert.deepEqual(status.conflicts, []);
  assert.equal(status.hasHead, true);
  assert.equal(status.limited, false);

  const statusCall = calls.find(([cmd, args]) => cmd === "git" && args.includes("status"));
  assert.ok(statusCall);
  assert.deepEqual(statusCall[1], ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--find-renames", "--untracked-files=all"]);
  assert.deepEqual(statusCall[2], { cwd: root, on: "wsl" });
  const headCall = calls.find(([cmd, args]) => cmd === "git" && args.includes("rev-parse"));
  assert.ok(headCall);
  assert.ok(headCall[1].includes("HEAD"));
  assert.deepEqual(headCall[2], { cwd: root, on: "wsl" });
  assert.ok(calls.every(([cmd, args]) => cmd === "git" && (args.includes("status") || args.includes("rev-parse"))));
});

test("wrapper handles an unborn branch and applies the limit", posix, async (t) => {
  const { root, ok } = await repository(t);
  await writeFile(join(root, "staged.txt"), "one\n");
  await ok("add", "--", "staged.txt");
  await writeFile(join(root, "untracked.txt"), "one\n");
  useHost();

  const status = await readScmStatus(root, null);
  assert.deepEqual(status.staged, [{ path: "staged.txt", status: "A" }]);
  assert.deepEqual(status.unstaged, []);
  assert.deepEqual(status.untracked, [{ path: "untracked.txt", status: "?" }]);
  assert.deepEqual(status.conflicts, []);
  assert.equal(status.hasHead, false);
  assert.equal(status.limited, false);

  const limited = await readScmStatus(root, null, 1);
  assert.equal(limited.staged.length + limited.unstaged.length + limited.untracked.length + limited.conflicts.length, 1);
  assert.equal(limited.limited, true);
});

test("wrapper reports unmerged files only in conflicts", posix, async (t) => {
  const { root, git, ok } = await repository(t);
  await writeFile(join(root, "file.txt"), "base\n");
  await ok("add", "--", "file.txt");
  await ok("commit", "-qm", "base");
  const main = (await ok("branch", "--show-current")).stdout.trim();
  await ok("checkout", "-q", "-b", "side");
  await writeFile(join(root, "file.txt"), "side\n");
  await ok("commit", "-qam", "side");
  await ok("checkout", "-q", main);
  await writeFile(join(root, "file.txt"), "main\n");
  await ok("commit", "-qam", "main");
  const merge = await git("merge", "side");
  assert.notEqual(merge.code, 0);

  useHost();
  const status = await readScmStatus(root, null);
  assert.deepEqual(status.conflicts, [{ path: "file.txt", status: "UU" }]);
  assert.deepEqual(status.staged, []);
  assert.deepEqual(status.unstaged, []);
  assert.deepEqual(status.untracked, []);
  assert.equal(status.hasHead, true);
  assert.equal(status.limited, false);
});

test("wrapper throws when git status exits non-zero", async () => {
  globalThis.adeScmHost = {
    exec: async () => ({ code: 128, stdout: "", stderr: "fatal: not a git repository\n" }),
  };
  await assert.rejects(readScmStatus("/not-a-repo", null), /not a git repository/);

  globalThis.adeScmHost = {
    exec: async () => ({ code: 2, stdout: "", stderr: "" }),
  };
  await assert.rejects(readScmStatus("/not-a-repo", "wsl"), /git status exited 2/);
});
