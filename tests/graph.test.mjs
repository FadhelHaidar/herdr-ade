// The commit graph's reading and lane math, without a window.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const mock = "data:text/javascript," + encodeURIComponent(`
  export const exec = (...args) => globalThis.adeGraphHost.exec(...args);
  export const spaces = () => [];
  export const panes = () => [];
  export const focused = () => null;
`);
const hook = registerHooks({ resolve: (id, ctx, next) => id === "herdr" ? { url: mock, shortCircuit: true } : next(id, ctx) });
const { graphLog, localOnly, assignLanes, parseCommit, parseLog, parseRefs } = await import("../mods/herdr-ade/lib/graph.js");
hook.deregister();

const run = (cmd, args, { cwd } = {}) => new Promise((resolve, reject) => {
  execFile(cmd, args, { cwd }, (error, stdout, stderr) => {
    if (error && typeof error.code !== "number") reject(error);
    else resolve({ code: error?.code ?? 0, stdout, stderr });
  });
});

async function repository(t) {
  const root = await mkdtemp(join(tmpdir(), "ade graph "));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = (...args) => run("git", ["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", ...args], { cwd: root });
  const ok = async (...args) => {
    const r = await git(...args);
    assert.equal(r.code, 0, r.stderr || r.stdout);
    return r;
  };
  await ok("init", "-q", "-b", "main");
  await ok("config", "user.name", "Fixture");
  await ok("config", "user.email", "fixture@example.com");
  const commit = async (message, file, body = "") => {
    await writeFile(join(root, file), `${message}\n`);
    await ok("add", "-A");
    await ok("commit", "-q", "-m", message, ...(body ? ["-m", body] : []));
    return (await ok("rev-parse", "HEAD")).stdout.trim();
  };
  return { root, ok, commit };
}

test("a log header becomes hash, parents, people, date, refs and a subject that may hold the separator", () => {
  const line = ["abc1234", "abc123", "p1 p2", "Ada", "ada@example.com", "2026-01-02T03:04:05+02:00", "Grace", "2 hours ago", "HEAD -> main, origin/main, tag: v1", "fix: a\u001fb"].join("\u001f");
  const commit = parseCommit(line);
  assert.equal(commit.hash, "abc1234");
  assert.equal(commit.short, "abc123");
  assert.deepEqual(commit.parents, ["p1", "p2"]);
  assert.equal(commit.author, "Ada");
  assert.equal(commit.email, "ada@example.com");
  assert.equal(commit.date, "2026-01-02T03:04:05+02:00");
  assert.equal(commit.committer, "Grace");
  assert.equal(commit.when, "2 hours ago");
  assert.equal(commit.subject, "fix: a\u001fb");
  assert.deepEqual(commit.refs, [
    { name: "main", kind: "branch", head: true },
    { name: "origin/main", kind: "remote", head: false },
    { name: "v1", kind: "tag", head: false },
  ]);
});

test("a root commit and a remote-only ref are read without inventing a parent", () => {
  const commit = parseCommit(["aaaaaa1", "aaaaaa1", "", "Ada", "", "now", "", "now", "origin/only", "first"].join("\u001f"));
  assert.deepEqual(commit.parents, []);
  assert.equal(commit.email, "");
  assert.deepEqual(commit.refs, [{ name: "origin/only", kind: "remote", head: false }]);
  assert.deepEqual(parseRefs(""), []);
});

test("a log read splits records after the %x1e git puts between them, not on the newline", () => {
  const h = (hash, subject) => [hash, hash.slice(0, 3), "", "Ada", "ada@example.com", "2026-01-02T03:04:05+02:00", "Ada", "1m ago", "HEAD -> main", subject].join("\u001f");
  // With `--pretty=format:` git writes the newline between commits, after the %x1e.
  const stdout = `${h("aaaaaa1", "newest")}\u001e\n${h("bbbbbb2", "middle")}\nbody line one\n\nbody line two\u001e\n${h("cccccc3", "oldest")}\u001e`;
  const commits = parseLog(stdout);
  assert.equal(commits.length, 3, "three records, no phantom fourth");
  assert.equal(commits[1].hash, "bbbbbb2");
  assert.equal(commits[1].subject, "middle");
  assert.equal(commits[1].body, "body line one\n\nbody line two");
  assert.equal(commits[2].hash, "cccccc3");
  assert.equal(commits[2].subject, "oldest");
  assert.equal(commits[0].body, "");
  assert.equal(parseLog("").length, 0);
});

test("a raw %x1e inside a body does not become a phantom commit", () => {
  const header = ["aaaaaa1", "aaaaaa1", "", "Ada", "ada@example.com", "now", "Ada", "1m ago", "HEAD -> main", "subject"].join("\u001f");
  const commits = parseLog(`${header}\npart one\u001epart two\u001e\n`);
  assert.equal(commits.length, 1, "the record without a hash header is dropped");
  assert.equal(commits[0].body, "part one");
});

test("a straight history stays in one lane with a line straight through", () => {
  const rows = assignLanes([
    { hash: "c", short: "c", subject: "c", author: "a", when: "", refs: [], parents: ["b"] },
    { hash: "b", short: "b", subject: "b", author: "a", when: "", refs: [], parents: ["a"] },
    { hash: "a", short: "a", subject: "a", author: "a", when: "", refs: [], parents: [] },
  ]);
  assert.deepEqual(rows.map((row) => row.lane), [0, 0, 0]);
  assert.deepEqual(rows.map((row) => row.cols), [1, 1, 1]);
  // The first dot has no line above it; the last commit (a root) has none below.
  assert.deepEqual(rows[0].lines, [{ c: 0, top: false, bottom: true }]);
  assert.deepEqual(rows[1].lines, [{ c: 0, top: true, bottom: true }]);
  assert.deepEqual(rows[2].lines, [{ c: 0, top: true, bottom: false }]);
  assert.deepEqual(rows.flatMap((row) => row.joins), []);
});

test("a merge opens a second lane, and the branch's line runs back into main", () => {
  // main: m ← b ← a, feature: d ← c branched at b, merged at m. Newest first,
  // which is the order `git log` itself hands over: a child before its parents.
  const rows = assignLanes([
    { hash: "m", short: "m", subject: "merge", author: "a", when: "", refs: [], parents: ["b", "d"] },
    { hash: "d", short: "d", subject: "d", author: "a", when: "", refs: [], parents: ["c"] },
    { hash: "c", short: "c", subject: "c", author: "a", when: "", refs: [], parents: ["b"] },
    { hash: "b", short: "b", subject: "b", author: "a", when: "", refs: [], parents: ["a"] },
    { hash: "a", short: "a", subject: "a", author: "a", when: "", refs: [], parents: [] },
  ]);
  assert.deepEqual(rows.map((row) => row.lane), [0, 1, 1, 0, 0]);
  assert.ok(rows.every((row) => row.cols === 2), "every row draws the same width");
  assert.deepEqual(rows[0].joins, [1], "the merge joins the feature lane it brought in");
  assert.deepEqual(rows[2].joins, [0], "the branch's first commit joins main where it started");
  // Below the join the right-hand lane is gone: nothing is drawn at column 1.
  for (const row of rows.slice(3)) {
    assert.ok(row.lines.every((line) => line.c !== 1), "the merged lane ends");
  }
  for (const row of rows) {
    for (const line of row.lines) assert.ok(line.c < row.cols, "a drawn column is inside the width");
    for (const join of row.joins) assert.ok(join < row.cols, "a join is inside the width");
  }
});

test("a lane is capped and a parent outside the window does not run off the bottom", () => {
  const commits = Array.from({ length: 4 }, (_unused, i) => ({
    hash: `h${i}`, short: `h${i}`, subject: `h${i}`, author: "a", when: "", refs: [], parents: [`h${i + 1}`, `gone${i}`],
  }));
  const rows = assignLanes(commits, 2);
  assert.ok(rows.every((row) => row.cols <= 2), "no more lanes than the cap");
  assert.ok(rows.every((row) => row.joins.every((c) => c < 2)), "no join past the cap");
  const last = rows[rows.length - 1];
  assert.ok(last.lines.every((line) => !line.bottom), "the oldest shown commit ends the lines");
});

test("graphLog reads a repository newest first, with the branch on the newest commit", async (t) => {
  const { root, ok, commit } = await repository(t);
  await commit("first", "a.txt");
  await commit("second", "b.txt");
  await ok("checkout", "-q", "-b", "feature");
  await commit("feature work", "c.txt", "first body line\nsecond body line");
  await ok("checkout", "-q", "main");
  await ok("merge", "-q", "--no-ff", "-m", "merge feature", "feature");

  const calls = [];
  globalThis.adeGraphHost = { exec: (cmd, args, opts = {}) => { calls.push([cmd, args]); return run(cmd, args, opts); } };
  const commits = await graphLog(root, null, 10);
  assert.ok(calls.length === 1 && calls[0][1].includes("log"), "one git log");
  assert.equal(commits.length, 4);
  assert.equal(commits[0].subject, "merge feature");
  assert.deepEqual(commits.map((c) => c.subject).sort(), ["feature work", "first", "merge feature", "second"]);
  const head = commits[0].refs.find((ref) => ref.head);
  assert.equal(head?.name, "main");
  assert.equal(commits[0].parents.length, 2, "a merge has two parents");
  assert.equal(commits[0].email, "fixture@example.com");
  assert.match(commits[0].date, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(commits[0].body, "");
  const feature = commits.find((c) => c.subject === "feature work");
  assert.equal(feature?.body, "first body line\nsecond body line", "the body survives the record split");

  const rows = assignLanes(commits);
  assert.equal(rows[0].joins.length, 1, "the merge in the real repository joins a lane");
  assert.ok(rows.every((row) => row.lane < row.cols));

  const window = await graphLog(root, null, 2);
  assert.equal(window.length, 2, "the window is what was asked for");
});

test("an unborn branch is an empty graph, a broken repository is an error", async (t) => {
  const { root } = await repository(t);
  // A fresh repository has no HEAD commit: nothing to draw, and no error to show.
  globalThis.adeGraphHost = { exec: (...args) => run(...args) };
  const commits = await (await import("../mods/herdr-ade/lib/graph.js")).graphLog(root, null, 5);
  assert.deepEqual(commits, []);
});

test("git log failing for any other reason reaches the panel", async () => {
  globalThis.adeGraphHost = { exec: async (_cmd, args) => args.includes("log")
    ? { code: 128, stdout: "", stderr: "fatal: detected dubious ownership" }
    : { code: 0, stdout: "abc1234\n", stderr: "" } };
  const { graphLog } = await import("../mods/herdr-ade/lib/graph.js");
  await assert.rejects(() => graphLog("/repo", null, 5), /dubious ownership/);
});

// The panel rings the newest commit a remote has and counts the ones above it,
// so the read has to agree with `graphLog` about which commits those are.
async function pushedRepository(t) {
  const repo = await repository(t);
  const first = await repo.commit("first", "a.txt");
  // A remote-tracking ref is all git needs: no network, no clone.
  await repo.ok("update-ref", "refs/remotes/origin/main", first);
  return { ...repo, first };
}

test("the local commits are the ones after the remote tip, in one read once everything is pushed", async (t) => {
  const { root, commit, first } = await pushedRepository(t);
  const second = await commit("second", "b.txt");
  const third = await commit("third", "c.txt");
  const calls = [];
  globalThis.adeGraphHost = { exec: (cmd, args, opts = {}) => { calls.push(args); return run(cmd, args, opts); } };

  const local = await localOnly(root);
  assert.deepEqual([...local].sort(), [second, third].sort());
  assert.ok(!local.has(first));
  assert.equal(calls.filter((args) => args.includes("--remotes")).length, 1);
  assert.equal(calls.filter((args) => args.includes("for-each-ref")).length, 1, "a boundary is confirmed against a real remote ref");
  // The cap is twice the window, whatever the repository holds.
  assert.equal((await localOnly(root, null, 1)).size, 2);

  // Steady state: the remote catches up and the answer is empty, in one call.
  await commit("fourth", "d.txt");
  await run("git", ["update-ref", "refs/remotes/origin/main", "HEAD"], { cwd: root });
  calls.length = 0;
  assert.deepEqual(await localOnly(root), new Set());
  assert.equal(calls.length, 1, "nothing local needs no second call");
});

test("no remote to compare against is unknown, not ‘everything is local’", async (t) => {
  const { root, commit, ok } = await repository(t);
  const first = await commit("first", "a.txt");
  await commit("second", "b.txt");
  assert.equal(await localOnly(root), null, "a checkout that never fetched claims nothing");

  // An unborn HEAD with a remote ref is the same answer.
  const fresh = await mkdtemp(join(tmpdir(), "ade graph unborn "));
  t.after(() => rm(fresh, { recursive: true, force: true }));
  await run("git", ["init", "-q", "-b", "main"], { cwd: fresh });
  await run("git", ["update-ref", "refs/remotes/origin/main", first], { cwd: fresh });
  assert.equal(await localOnly(fresh), null);
});

test("a detached HEAD is read like any other", async (t) => {
  const { root, ok, commit, first } = await pushedRepository(t);
  const second = await commit("second", "b.txt");
  await ok("checkout", "-q", "--detach", first);
  assert.deepEqual(await localOnly(root), new Set());
  await ok("checkout", "-q", "--detach", second);
  assert.deepEqual(await localOnly(root), new Set([second]));
});

test("a machine that cannot be reached rejects instead of answering null", async () => {
  globalThis.adeGraphHost = { exec: async () => { throw new Error("ssh: connect to host port 22: Connection refused"); } };
  await assert.rejects(() => localOnly("/repo", "ssh-box"), /Connection refused/);
});
