// The shared scan cache: one `git status` for every panel, a scan at a time,
// faster while an agent works, nothing while the window is away, and a fresh
// look the moment the last agent stops.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const mock = "data:text/javascript," + encodeURIComponent(`
  export const exec = (...args) => globalThis.adeCacheHost.exec(...args);
  export const readTextFile = (...args) => globalThis.adeCacheHost.readTextFile(...args);
  export const writeTextFile = (...args) => globalThis.adeCacheHost.writeTextFile?.(...args);
  export const hc = (...args) => globalThis.adeCacheHost.hc(...args);
  export const agents = () => globalThis.adeCacheHost.agents();
  export const window = () => globalThis.adeCacheHost.window();
  export const spaces = () => [];
  export const panes = () => [];
  export const focused = () => null;
  export const checking = () => false;
`);
const hook = registerHooks({ resolve: (id, ctx, next) => id === "herdr" ? { url: mock, shortCircuit: true } : next(id, ctx) });
const {
  readStatus, readDiffStat, readChangesCached, readGraphCached, readLocalOnlyCached, readAheadBehind, statusInterval, agentWorking, paused, invalidate, poll,
  FAST_MS, SLOW_MS, GRAPH_MS,
} = await import("../mods/herdr-ade/lib/repoCache.js");
hook.deregister();

const run = (cmd, args, { cwd } = {}) => new Promise((resolve, reject) => {
  execFile(cmd, args, { cwd }, (error, stdout, stderr) => {
    if (error && typeof error.code !== "number") reject(error);
    else resolve({ code: error?.code ?? 0, stdout, stderr });
  });
});

function useHost({ status = "working", active = true } = {}) {
  const calls = [];
  const host = {
    status, active,
    agents: () => [{ address: "wsl/t1", status: host.status }],
    window: () => ({ platform: "linux", active: host.active }),
    exec: (cmd, args, opts = {}) => { calls.push([cmd, args, opts]); return run(cmd, args, opts); },
    readTextFile: async (path) => globalThis.adeCacheHost.fs(path),
    fs: async () => null,
  };
  globalThis.adeCacheHost = host;
  return { calls, host };
}

const posix = process.platform === "win32" ? { skip: "requires a POSIX Git fixture" } : {};

async function repository(t) {
  const root = await mkdtemp(join(tmpdir(), "ade cache "));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = (...args) => run("git", ["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", ...args], { cwd: root });
  const ok = async (...args) => { const r = await git(...args); assert.equal(r.code, 0, r.stderr || r.stdout); return r; };
  await ok("init", "-q", "-b", "main");
  await ok("config", "user.name", "Fixture");
  await ok("config", "user.email", "test@example.invalid");
  return { root, ok };
}

test("the pace follows the agents", () => {
  const { host } = useHost({ status: "working" });
  invalidate();
  assert.equal(agentWorking(), true);
  assert.equal(statusInterval(), FAST_MS);
  host.status = "idle";
  assert.equal(agentWorking(), false);
  assert.equal(statusInterval(), SLOW_MS);
});

test("an inactive window pauses the panels", () => {
  const { host } = useHost();
  assert.equal(paused(), false);
  host.active = false;
  assert.equal(paused(), true);
});

test("panels asking together share one scan", posix, async (t) => {
  const repo = await repository(t);
  await writeFile(join(repo.root, "a.txt"), "one\n");
  const { calls } = useHost();
  invalidate();

  const [a, b] = await Promise.all([readStatus(repo.root, null), readStatus(repo.root, null)]);
  assert.deepEqual(a, b);
  const statusCalls = calls.filter(([, args]) => args.includes("status"));
  assert.equal(statusCalls.length, 1, "one git status for two panels");

  await readStatus(repo.root, null);
  assert.equal(calls.filter(([, args]) => args.includes("status")).length, 1, "still cached");
});

test("a finished agent makes the next read look again", posix, async (t) => {
  const repo = await repository(t);
  await writeFile(join(repo.root, "a.txt"), "one\n");
  const { calls, host } = useHost({ status: "working" });
  invalidate();

  const before = await readStatus(repo.root, null);
  assert.deepEqual(before.untracked.map((f) => f.path), ["a.txt"]);
  const scans = calls.filter(([, args]) => args.includes("status")).length;

  // The agent writes, then stops: the cache drops, and the next read sees the file.
  await writeFile(join(repo.root, "b.txt"), "two\n");
  host.status = "done";
  assert.equal(statusInterval(), SLOW_MS);
  const after = await readStatus(repo.root, null);
  assert.equal(calls.filter(([, args]) => args.includes("status")).length, scans + 1);
  assert.deepEqual(after.untracked.map((f) => f.path).sort(), ["a.txt", "b.txt"]);
});

test("the top bar's numbers come from one scan", posix, async (t) => {
  const repo = await repository(t);
  await writeFile(join(repo.root, "tracked.txt"), "one\n");
  await repo.ok("add", "-A");
  await repo.ok("commit", "-qm", "first");
  await writeFile(join(repo.root, "tracked.txt"), "one\ntwo\n");
  await writeFile(join(repo.root, "new.txt"), "a\nb\n");
  const { calls, host } = useHost();
  host.fs = async (path) => (path.endsWith("new.txt") ? "a\nb\n" : null);
  invalidate();

  const stat = await readDiffStat(repo.root, null);
  assert.deepEqual(stat, { add: 3, del: 0 });
  await readDiffStat(repo.root, null);
  assert.equal(calls.filter(([, args]) => args.includes("--numstat")).length, 1);
});

test("a paused window skips the tick and keeps the schedule", () => {
  const { host } = useHost({ status: "idle", active: false });
  const scheduled = [], ran = [];
  const cx = { timer: { after: (ms, fn) => { scheduled.push({ ms, fn }); } } };
  poll(cx, () => { ran.push(1); });
  assert.equal(scheduled[0].ms, SLOW_MS);
  scheduled.shift().fn(cx);
  assert.deepEqual(ran, [], "no work while the window is away");
  assert.equal(scheduled.length, 1, "still scheduled for later");
  host.active = true;
  scheduled.shift().fn(cx);
  assert.deepEqual(ran, [1]);
  assert.equal(scheduled.length, 1);
});

test("the Changes panel and the diff dialog share one scan too", posix, async (t) => {
  const repo = await repository(t);
  await writeFile(join(repo.root, "a.txt"), "one\n");
  await repo.ok("add", "-A");
  await repo.ok("commit", "-qm", "first");
  await writeFile(join(repo.root, "a.txt"), "one\ntwo\n");
  const { calls } = useHost();
  invalidate();

  // Both ask at once: the second waits for the first scan instead of starting one.
  const [a, b] = await Promise.all([readChangesCached(repo.root, null), readChangesCached(repo.root, null)]);
  assert.deepEqual(a.files.map((f) => f.path), ["a.txt"]);
  assert.equal(a.files[0].add, 1);
  assert.deepEqual(b, a);
  assert.equal(calls.filter(([, args]) => args.includes("status")).length, 1);
  assert.equal(calls.filter(([, args]) => args.includes("--numstat")).length, 1);

  // Opening the diff dialog right after the panel reuses the cached scan without running git again.
  const c = await readChangesCached(repo.root, null);
  assert.deepEqual(c, a);
  assert.equal(calls.filter(([, args]) => args.includes("status")).length, 1);
  assert.equal(calls.filter(([, args]) => args.includes("--numstat")).length, 1);

  // Invalidating drops the `changes` field too so the next read sees fresh edits.
  await writeFile(join(repo.root, "b.txt"), "fresh\n");
  invalidate(repo.root, null);
  const d = await readChangesCached(repo.root, null);
  assert.deepEqual(d.files.map((f) => f.path).sort(), ["a.txt", "b.txt"]);
  assert.equal(calls.filter(([, args]) => args.includes("status")).length, 2);
});

test("a mutation drops the scan instead of waiting out the pace", posix, async (t) => {
  const repo = await repository(t);
  await writeFile(join(repo.root, "a.txt"), "one\n");
  const { calls } = useHost();
  invalidate();

  await readStatus(repo.root, null);
  const scans = () => calls.filter(([, args]) => args.includes("status")).length;
  assert.equal(scans(), 1);
  // A commit or a stage lands: the panels ask again and must not get the old answer.
  await writeFile(join(repo.root, "b.txt"), "two\n");
  invalidate(repo.root, null);
  const after = await readStatus(repo.root, null);
  assert.equal(scans(), 2);
  assert.deepEqual(after.untracked.map((f) => f.path).sort(), ["a.txt", "b.txt"]);
});

test("two scans of one checkout read an untracked file once", posix, async (t) => {
  const repo = await repository(t);
  await writeFile(join(repo.root, "a.txt"), "one\ntwo\n");
  await writeFile(join(repo.root, "b.txt"), "three\n");
  const reads = new Map();
  const { host } = useHost();
  host.fs = async (path) => {
    reads.set(path, (reads.get(path) ?? 0) + 1);
    return readFile(path, "utf8");
  };
  invalidate();

  // The top bar scans first, then the Changes panel asks for the same paths.
  const stat = await readDiffStat(repo.root, null);
  const changes = await readChangesCached(repo.root, null);
  const fresh = changes.files.filter((file) => file.fresh);
  assert.equal(fresh.length, 2);
  assert.equal(stat.add, fresh.reduce((n, file) => n + file.add, 0));
  assert.equal(stat.add, 3);
  for (const [path, count] of reads) assert.equal(count, 1, `${path} is read once`);
  assert.equal(reads.size, 2);
});

test("the top bar and the Changes panel agree past 50 untracked files", posix, async (t) => {
  const repo = await repository(t);
  let expected = 0;
  for (let i = 0; i < 60; i++) {
    const lines = i + 1;
    expected += lines;
    await writeFile(join(repo.root, `u${i}.txt`), "line\n".repeat(lines));
  }
  const { host } = useHost();
  host.fs = async (path) => readFile(path, "utf8").catch(() => null);
  invalidate();

  const stat = await readDiffStat(repo.root, null);
  const changes = await readChangesCached(repo.root, null);
  const sum = changes.files.filter((file) => file.fresh).reduce((n, file) => n + file.add, 0);
  assert.equal(changes.files.length, 60);
  assert.equal(sum, expected);
  assert.equal(stat.add, sum);
});

test("a watcher-style invalidate does not force a graph re-read", posix, async (t) => {
  const repo = await repository(t);
  await writeFile(join(repo.root, "a.txt"), "one\n");
  await repo.ok("add", "-A");
  await repo.ok("commit", "-qm", "first");
  const { calls } = useHost({ status: "idle" });
  invalidate();

  const first = await readGraphCached(repo.root, "ssh-box");
  const logs = () => calls.filter(([, args]) => args.includes("log")).length;
  assert.equal(logs(), 1);

  // A working-tree edit: the watcher invalidates the checkout, but the graph
  // has its own TTL and no commit or ref changed.
  await writeFile(join(repo.root, "a.txt"), "one\ntwo\n");
  invalidate(repo.root, "ssh-box");
  const again = await readGraphCached(repo.root, "ssh-box");
  assert.deepEqual(again, first);
  assert.equal(logs(), 1, "one watcher debounce does not run git log again");

  // A ref event asks for the graph explicitly and does re-read it.
  invalidate(repo.root, "ssh-box", { refs: true });
  await readGraphCached(repo.root, "ssh-box");
  assert.equal(logs(), 2);
});

// The marker behind the graph's ring: cached like the graph, re-read only when a
// ref moved, and one scan for panels that ask together.
test("the pushed boundary is cached with the graph and re-read only on a ref event", posix, async (t) => {
  const repo = await repository(t);
  await writeFile(join(repo.root, "a.txt"), "one\n");
  await repo.ok("add", "-A");
  await repo.ok("commit", "-qm", "first");
  const first = (await repo.ok("rev-parse", "HEAD")).stdout.trim();
  await repo.ok("update-ref", "refs/remotes/origin/main", first);
  await writeFile(join(repo.root, "b.txt"), "two\n");
  await repo.ok("add", "-A");
  await repo.ok("commit", "-qm", "second");
  const second = (await repo.ok("rev-parse", "HEAD")).stdout.trim();

  const { calls } = useHost({ status: "idle" });
  invalidate();
  const reads = () => calls.filter(([, args]) => args.includes("--remotes")).length;

  const [a, b] = await Promise.all([readLocalOnlyCached(repo.root, null), readLocalOnlyCached(repo.root, null)]);
  assert.deepEqual([...a], [second], "only the commit past the remote tip is local");
  assert.deepEqual(a, b);
  assert.equal(reads(), 1, "one scan for two callers");

  // A working-tree tick leaves it alone, like the graph.
  await writeFile(join(repo.root, "a.txt"), "one\ntwo\n");
  invalidate(repo.root, null);
  assert.deepEqual([...await readLocalOnlyCached(repo.root, null)], [second]);
  assert.equal(reads(), 1, "a watcher debounce does not walk the refs again");

  // A fetch or push moves a ref: re-read, and the answer changes.
  await repo.ok("update-ref", "refs/remotes/origin/main", second);
  invalidate(repo.root, null, { refs: true });
  assert.deepEqual(await readLocalOnlyCached(repo.root, null), new Set());
  assert.equal(reads(), 2);
});

const revParseHeadCalls = (calls) => calls.filter(([, args]) => args.includes("rev-parse") && args.includes("--verify") && args.includes("HEAD")).length;

test("the stat scan reuses the status it is handed", posix, async (t) => {
  const repo = await repository(t);
  await writeFile(join(repo.root, "a.txt"), "one\n");
  const { calls, host } = useHost();
  host.fs = async (path) => readFile(path, "utf8").catch(() => null);
  invalidate();

  // The Source Control panel asks both at once; the stat must not ask Git
  // whether HEAD exists a second time beside the status read.
  const statusTask = readStatus(repo.root, null);
  const [status, stat] = await Promise.all([statusTask, readDiffStat(repo.root, null, statusTask)]);
  assert.equal(status.hasHead, false);
  assert.deepEqual(stat, { add: 1, del: 0 });
  assert.equal(revParseHeadCalls(calls), 1, "only the status read asks for HEAD");
});

test("ahead/behind is read once until a ref changes", posix, async (t) => {
  const repo = await repository(t);
  const { calls } = useHost({ status: "idle" });
  invalidate();
  const upstreamCalls = () => calls.filter(([, args]) => args.includes("--abbrev-ref") && args.includes("--symbolic-full-name")).length;

  const [a, b] = await Promise.all([readAheadBehind(repo.root, null), readAheadBehind(repo.root, null)]);
  assert.deepEqual(a, { upstream: null, ahead: 0, behind: 0 });
  assert.deepEqual(b, a);
  assert.equal(upstreamCalls(), 1, "two callers share one read");

  await readAheadBehind(repo.root, null);
  assert.equal(upstreamCalls(), 1, "a poll tick does not ask again");

  invalidate(repo.root, null);
  await readAheadBehind(repo.root, null);
  assert.equal(upstreamCalls(), 1, "a working-tree event keeps ahead/behind");

  invalidate(repo.root, null, { refs: true });
  await readAheadBehind(repo.root, null);
  assert.equal(upstreamCalls(), 2, "a ref change asks again");
});

test("the graph stays cached until its own TTL, not the poll pace", posix, async (t) => {
  const repo = await repository(t);
  await writeFile(join(repo.root, "a.txt"), "one\n");
  await repo.ok("add", "-A");
  await repo.ok("commit", "-qm", "first");
  const { calls } = useHost({ status: "idle" });
  invalidate();

  const realNow = Date.now;
  let now = 1_000_000;
  Date.now = () => now;
  t.after(() => { Date.now = realNow; });

  // Simulate a slow git log (e.g. over SSH/WSL) finishing 200 ms after it started.
  const realExec = globalThis.adeCacheHost.exec;
  globalThis.adeCacheHost.exec = async (...args) => {
    const res = await realExec(...args);
    now += 200;
    return res;
  };

  const first = await readGraphCached(repo.root, "ssh-box");
  assert.equal(first.length, 1);
  assert.equal(calls.filter(([, args]) => args.includes("log")).length, 1);

  // Immediately after, another caller still shares the cached graph.
  await readGraphCached(repo.root, "ssh-box");
  assert.equal(calls.filter(([, args]) => args.includes("log")).length, 1);

  // A new commit lands, and the next read is one graph TTL after the first scan started.
  await writeFile(join(repo.root, "b.txt"), "two\n");
  await repo.ok("add", "-A");
  await repo.ok("commit", "-qm", "second");
  now = 1_000_000 + GRAPH_MS;

  const second = await readGraphCached(repo.root, "ssh-box");
  assert.equal(second.length, 2);
  assert.equal(second[0].subject, "second");
  assert.equal(calls.filter(([, args]) => args.includes("log")).length, 2);
});

test("clean checkout readDiffStat short-circuits with 0 numstat/ls-files calls and reuses status.untracked", posix, async (t) => {
  const repo = await repository(t);
  await writeFile(join(repo.root, "a.txt"), "one\n");
  await repo.ok("add", "-A");
  await repo.ok("commit", "-qm", "first");
  const { calls, host } = useHost();
  host.fs = async (path) => readFile(path, "utf8").catch(() => null);
  invalidate();

  const statusTask = readStatus(repo.root, null);
  const stat = await readDiffStat(repo.root, null, statusTask);
  assert.deepEqual(stat, { add: 0, del: 0 });
  assert.equal(calls.filter(([, args]) => args.includes("--numstat")).length, 0);
  assert.equal(calls.filter(([, args]) => args.includes("ls-files")).length, 0);

  // Add an untracked file and re-scan with statusTask: reuses status.untracked without ls-files.
  await writeFile(join(repo.root, "fresh.txt"), "hello\nworld\n");
  invalidate(repo.root, null);
  calls.length = 0;
  const st2 = readStatus(repo.root, null);
  const stat2 = await readDiffStat(repo.root, null, st2);
  assert.deepEqual(stat2, { add: 2, del: 0 });
  assert.equal(calls.filter(([, args]) => args.includes("--numstat")).length, 0);
  assert.equal(calls.filter(([, args]) => args.includes("ls-files")).length, 0);
});

test("scoped invalidate keeps stat, graph, aheadBehind, and untrackedLines cached while refreshing status", posix, async (t) => {
  const repo = await repository(t);
  await writeFile(join(repo.root, "tracked.txt"), "one\n");
  await repo.ok("add", "-A");
  await repo.ok("commit", "-qm", "first");
  await writeFile(join(repo.root, "untracked.txt"), "u1\nu2\n");
  let reads = 0;
  const { calls, host } = useHost({ status: "idle" });
  host.fs = async (path) => { reads++; return readFile(path, "utf8").catch(() => null); };
  invalidate();

  const st = await readStatus(repo.root, null);
  await Promise.all([
    readDiffStat(repo.root, null, st),
    readGraphCached(repo.root, null),
    readAheadBehind(repo.root, null),
  ]);
  assert.equal(reads, 1);
  calls.length = 0;

  // Stage-only invalidation: keep stat, graph, aheadBehind, and untracked line memo.
  invalidate(repo.root, null, { refs: false, stat: false, untracked: false });
  const st2 = await readStatus(repo.root, null);
  await Promise.all([
    readDiffStat(repo.root, null, st2),
    readGraphCached(repo.root, null),
    readAheadBehind(repo.root, null),
  ]);
  assert.equal(calls.filter(([, args]) => args.includes("status")).length, 1, "status refreshed");
  assert.equal(calls.filter(([, args]) => args.includes("--numstat")).length, 0, "stat kept cached");
  assert.equal(calls.filter(([, args]) => args.includes("log")).length, 0, "graph kept cached");
  assert.equal(calls.filter(([, args]) => args.includes("rev-list")).length, 0, "aheadBehind kept cached");
  assert.equal(reads, 1, "untrackedLines memo preserved");
});

test("readChangesCached reuses fresh readStatus without running a second git status", posix, async (t) => {
  const repo = await repository(t);
  await writeFile(join(repo.root, "a.txt"), "one\n");
  await repo.ok("add", "-A");
  await repo.ok("commit", "-qm", "first");
  await writeFile(join(repo.root, "a.txt"), "one\ntwo\n");
  const { calls } = useHost();
  invalidate();

  await readStatus(repo.root, null);
  assert.equal(calls.filter(([, args]) => args.includes("status")).length, 1);
  const changes = await readChangesCached(repo.root, null);
  assert.deepEqual(changes.files.map((f) => [f.path, f.add]), [["a.txt", 1]]);
  assert.equal(calls.filter(([, args]) => args.includes("status")).length, 1, "reuses cached readStatus");
});

test("readDiffStat ignores expired status cache when called without a fresh status task", posix, async (t) => {
  const repo = await repository(t);
  await writeFile(join(repo.root, "a.txt"), "one\n");
  await repo.ok("add", "-A");
  await repo.ok("commit", "-qm", "first");
  useHost({ status: "idle" });
  invalidate();

  const realNow = Date.now;
  let now = 2_000_000;
  Date.now = () => now;
  t.after(() => { Date.now = realNow; });

  // Populate clean status cache, then let TTL expire naturally without calling invalidate().
  await readStatus(repo.root, null);
  const cleanStat = await readDiffStat(repo.root, null);
  assert.deepEqual(cleanStat, { add: 0, del: 0 });

  await writeFile(join(repo.root, "a.txt"), "one\ntwo\nthree\n");
  now += SLOW_MS + 1000;
  const freshStat = await readDiffStat(repo.root, null);
  assert.deepEqual(freshStat, { add: 2, del: 0 }, "expired clean status is not reused after TTL");
});
