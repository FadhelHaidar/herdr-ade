// Project search: what the two tools print, how hits are grouped, and which tool
// answers when rg is missing or refuses.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const mock = "data:text/javascript," + encodeURIComponent(`
  export const exec = (...args) => globalThis.adeSearchHost.exec(...args);
  export const spaces = () => [];
  export const panes = () => [];
  export const focused = () => null;
`);
const hook = registerHooks({ resolve: (id, ctx, next) => id === "herdr" ? { url: mock, shortCircuit: true } : next(id, ctx) });
const { parseRgOutput, parseGitGrepOutput, groupByFile, search, MAX_HITS } = await import("../mods/herdr-ade/lib/search.js");
hook.deregister();

const run = (cmd, args, { cwd } = {}) => new Promise((resolve, reject) => {
  execFile(cmd, args, { cwd }, (error, stdout, stderr) => {
    if (error && typeof error.code !== "number") reject(error);
    else resolve({ code: error?.code ?? 0, stdout, stderr });
  });
});
const useHost = (exec) => { globalThis.adeSearchHost = { exec }; };
const posix = process.platform === "win32" ? { skip: "requires a POSIX Git fixture" } : {};

test("rg's vimgrep lines keep the path literal", () => {
  const hits = parseRgOutput("src/a.ts:12:7:const x = 1;\nC:/repo/b.ts:3:1:a: b: c\n\nnoise here\n");
  assert.deepEqual(hits, [
    { path: "src/a.ts", line: 12, column: 7, text: "const x = 1;" },
    { path: "C:/repo/b.ts", line: 3, column: 1, text: "a: b: c" },
  ]);
});

test("rg output stops at the limit", () => {
  const text = Array.from({ length: 50 }, (_, i) => `a.ts:${i + 1}:1:x`).join("\n");
  assert.equal(parseRgOutput(text, 5).length, 5);
  assert.equal(parseRgOutput(text, 0).length, 0);
  assert.equal(MAX_HITS, 300);
});

test("git grep has no column and keeps later colons in the text", () => {
  const hits = parseGitGrepOutput("src/a.ts:12:export const x: Foo = 1;\nbroken line\n");
  assert.deepEqual(hits, [{ path: "src/a.ts", line: 12, column: null, text: "export const x: Foo = 1;" }]);
});

test("hits are grouped by file without losing their order", () => {
  const grouped = groupByFile([
    { path: "b.ts", line: 2 }, { path: "a.ts", line: 5 }, { path: "b.ts", line: 9 },
  ]);
  assert.deepEqual(grouped.map((group) => [group.path, group.hits.map((hit) => hit.line)]), [["b.ts", [2, 9]], ["a.ts", [5]]]);
});

test("rg answers first, and its no-match exit code is not an error", async () => {
  const calls = [];
  useHost(async (cmd, args) => { calls.push(cmd); return { code: 0, stdout: "a.ts:1:2:needle\n", stderr: "" }; });
  const found = await search("/repo", "wsl", "needle");
  assert.deepEqual(found, { hits: [{ path: "a.ts", line: 1, column: 2, text: "needle" }], tool: "rg", limited: false });
  assert.deepEqual(calls, ["rg"]);

  useHost(async () => ({ code: 1, stdout: "", stderr: "" }));
  assert.deepEqual(await search("/repo", "wsl", "needle"), { hits: [], tool: "rg", limited: false });
});

test("an empty query asks nobody", async () => {
  const calls = [];
  useHost(async (cmd) => { calls.push(cmd); return { code: 0, stdout: "", stderr: "" }; });
  assert.deepEqual(await search("/repo", null, "   "), { hits: [], tool: null, limited: false });
  assert.deepEqual(calls, []);
});

test("a machine without rg falls back to git grep", posix, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "ade search "));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = (...args) => run("git", ["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", ...args], { cwd: root });
  const ok = async (...args) => { const r = await git(...args); assert.equal(r.code, 0, r.stderr || r.stdout); return r; };
  await ok("init", "-q", "-b", "main");
  await ok("config", "user.name", "Fixture");
  await ok("config", "user.email", "test@example.invalid");
  await writeFile(join(root, "a.ts"), "const needle = 1;\n");
  await writeFile(join(root, "b.ts"), "nothing here\n");
  await ok("add", "-A");
  await ok("commit", "-qm", "first");

  // rg is not installed: the exec rejects. git grep has to answer.
  useHost(async (cmd, args, options) => {
    if (cmd === "rg") throw new Error("no such program: rg");
    return run(cmd, args, options);
  });
  const found = await search(root, null, "needle");
  assert.equal(found.tool, "git");
  assert.deepEqual(found.hits, [{ path: "a.ts", line: 1, column: null, text: "const needle = 1;" }]);

  const none = await search(root, null, "absent");
  assert.deepEqual(none, { hits: [], tool: "git", limited: false });
});

test("when neither tool can search, the failure is reported", async () => {
  useHost(async (cmd) => (cmd === "rg"
    ? { code: 2, stdout: "", stderr: "regex parse error" }
    : { code: 128, stdout: "", stderr: "not a git repository" }));
  await assert.rejects(search("/nowhere", null, "x"), /not a git repository/);
  useHost(async (cmd) => {
    if (cmd === "rg") throw new Error("missing");
    throw new Error("missing git");
  });
  await assert.rejects(search("/nowhere", null, "x"), /neither rg nor git/);
});
