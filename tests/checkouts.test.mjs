// Ref-only checkout reads in better-sidebar/git/checkouts.js: 0 `git status`
// spawns, normal branches with/without upstream, unborn branches, detached HEAD,
// linked worktrees, non-git directories, and `includeAheadBehind: false`.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const mock = "data:text/javascript," + encodeURIComponent(`
  export const exec = (...args) => globalThis.adeCheckoutsHost.exec(...args);
`);
const hook = registerHooks({ resolve: (id, ctx, next) => id === "herdr" ? { url: mock, shortCircuit: true } : next(id, ctx) });
const { readCheckout } = await import("../mods/better-sidebar/git/checkouts.js");
hook.deregister();

const run = (cmd, args, { cwd } = {}) => new Promise((resolve, reject) => {
  execFile(cmd, args, { cwd }, (error, stdout, stderr) => {
    if (error && typeof error.code !== "number") reject(error);
    else resolve({ code: error?.code ?? 0, stdout, stderr });
  });
});

function useHost() {
  const calls = [];
  globalThis.adeCheckoutsHost = {
    exec: (cmd, args, opts = {}) => { calls.push([cmd, args, opts]); return run(cmd, args, opts); },
  };
  return calls;
}

const posix = process.platform === "win32" ? { skip: "requires a POSIX Git fixture" } : {};

async function makeRepo(t) {
  const root = await mkdtemp(join(tmpdir(), "ade-chk-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = (...args) => run("git", ["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", ...args], { cwd: root });
  const ok = async (...args) => { const r = await git(...args); assert.equal(r.code, 0, r.stderr || r.stdout); return r; };
  await ok("init", "-q", "-b", "main");
  await ok("config", "user.name", "Fixture");
  await ok("config", "user.email", "test@example.invalid");
  return { root, ok };
}

test("unborn branch returns branch name without git status", posix, async (t) => {
  const { root } = await makeRepo(t);
  const calls = useHost();
  const info = await readCheckout(root, null);
  assert.equal(info.branch, "main");
  assert.equal(info.ahead, 0);
  assert.equal(info.behind, 0);
  assert.equal(info.hasAheadBehind, true);
  assert.equal(info.linked, false);
  assert.equal(calls.some(([, args]) => args.includes("status")), false, "never invokes git status");
});

test("normal branch with and without upstream reports ahead/behind and skips status", posix, async (t) => {
  const { root, ok } = await makeRepo(t);
  await writeFile(join(root, "a.txt"), "one\n");
  await ok("add", "-A");
  await ok("commit", "-qm", "first");

  const calls = useHost();
  const noUp = await readCheckout(root, null);
  assert.equal(noUp.branch, "main");
  assert.equal(noUp.ahead, 0);
  assert.equal(noUp.behind, 0);
  assert.equal(noUp.hasAheadBehind, true);
  assert.equal(noUp.linked, false);
  assert.equal(calls.some(([, args]) => args.includes("status")), false);

  // Add bare remote and push, then create ahead=1 and behind=0.
  const remote = await mkdtemp(join(tmpdir(), "ade-rem-"));
  t.after(() => rm(remote, { recursive: true, force: true }));
  await run("git", ["init", "--bare", "-q", remote]);
  await ok("remote", "add", "origin", remote);
  await ok("push", "-q", "-u", "origin", "main");
  await writeFile(join(root, "a.txt"), "two\n");
  await ok("commit", "-qam", "second");

  calls.length = 0;
  const withUp = await readCheckout(root, null);
  assert.equal(withUp.branch, "main");
  assert.equal(withUp.ahead, 1);
  assert.equal(withUp.behind, 0);
  assert.equal(withUp.hasAheadBehind, true);
  assert.equal(calls.some(([, args]) => args.includes("status")), false);

  // includeAheadBehind: false skips rev-list completely.
  calls.length = 0;
  const inactive = await readCheckout(root, "wsl", { includeAheadBehind: false });
  assert.equal(inactive.branch, "main");
  assert.equal(inactive.ahead, 0);
  assert.equal(inactive.behind, 0);
  assert.equal(inactive.hasAheadBehind, false);
  assert.equal(calls.some(([, args]) => args.includes("rev-list")), false);
  assert.equal(calls.some(([, args]) => args.includes("status")), false);
});

test("detached HEAD and linked worktree are detected accurately", posix, async (t) => {
  const { root, ok } = await makeRepo(t);
  await writeFile(join(root, "a.txt"), "one\n");
  await ok("add", "-A");
  await ok("commit", "-qm", "first");
  await ok("checkout", "-q", "--detach", "HEAD");

  const calls = useHost();
  const det = await readCheckout(root, null);
  assert.equal(det.branch, "(detached)");
  assert.equal(det.linked, false);

  const wtDir = join(await mkdtemp(join(tmpdir(), "ade-wt-")), "feat");
  t.after(() => rm(join(wtDir, ".."), { recursive: true, force: true }));
  await ok("worktree", "add", "-q", "-b", "feat/wt", wtDir);

  calls.length = 0;
  const wt = await readCheckout(wtDir, null);
  assert.equal(wt.branch, "feat/wt");
  assert.equal(wt.linked, true);
  assert.equal(wt.repo, det.repo);
  assert.equal(calls.some(([, args]) => args.includes("status")), false);
});

test("non-git directory returns null", posix, async (t) => {
  const plain = await mkdtemp(join(tmpdir(), "ade-nongit-"));
  t.after(() => rm(plain, { recursive: true, force: true }));
  useHost();
  const res = await readCheckout(plain, null);
  assert.equal(res, null);
});
