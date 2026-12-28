// A Diff tab re-targets itself from takeTarget(), which render() calls. The
// host refuses cx.notify() during render and drops the whole frame, so the
// reload it starts has to wait for the render phase to end — otherwise the tab
// draws its top bar and stays blank below it.
import assert from "node:assert/strict";
import { test } from "node:test";

const { loadPanel, context, walk } = await import("./panelHarness.mjs");
const { Diff, nodeOf } = await loadPanel("../mods/herdr-ade/parts/diff.js");

globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };

const target = { space: "s1", root: "/repo", file: "b.txt", staged: false, status: "M", nonce: "2" };
let diffTarget = null;

globalThis.__adePanelHost = {
  shared: (key) => (key === "herdr-ade.diffTarget" ? diffTarget : undefined),
  spaces: () => [{ id: "s1", active: true, machine: null, folder: "/repo", tabs: [{ id: "t1" }] }],
  here: () => ({ space: { id: "s1" }, cwd: "/repo", on: null, branch: "main" }),
  exec: async () => ({ code: 0, stdout: "", stderr: "" }),
};

test("render neither notifies nor applies the target; the init loop does", () => {
  const part = new Diff();
  const timers = [];
  const cx = {
    ...context(),
    notify() { throw new Error("cx.notify() is not allowed during the 'render' phase"); },
    timer: {
      every: (ms, fn) => { timers.push({ ms, fn }); return { cancel() {}, is_done: () => true }; },
      after: () => ({ cancel() {}, is_done: () => true }),
    },
  };
  diffTarget = null;
  part.init({ part: "diff", mode: "tab", space: "s1", root: "/repo" }, cx);
  const at = part.targetNonce;

  diffTarget = target;
  assert.doesNotThrow(() => part.render(cx), "render must not notify");
  assert.equal(part.targetNonce, at, "render does not apply the target itself");

  const watcher = timers.find((t) => t.ms <= 200);
  assert.ok(watcher, "init starts the target loop");
  watcher.fn(cx);
  assert.equal(part.targetNonce, "2");
  assert.equal(part.askedFile, "b.txt");
  assert.equal(part.staged, false);
  assert.equal(part.overview, false, "a tab for one file stays a single-file view");

  // Ctrl+Shift+D re-targets the same tab to the overview: list and commit box come back.
  diffTarget = { space: "s1", root: "/repo", nonce: "3" };
  watcher.fn(cx);
  assert.equal(part.overview, true);
  assert.ok(part.summary && part.body, "the overview has a commit box");
  part.close();
});

test("a Diff tab opened for no particular file lists every change and opens the first", async () => {
  globalThis.__adePanelHost = {
    shared: () => null,
    spaces: () => [{ id: "s1", active: true, machine: null, folder: "/repo-list", tabs: [{ id: "t1" }] }],
    exec: async (_cmd, args) => {
      if (args.includes("status")) return { code: 0, stdout: " M a.txt\0 M b.txt\0", stderr: "" };
      if (args.includes("--numstat")) return { code: 0, stdout: "1\t1\ta.txt\0" + "1\t0\tb.txt\0", stderr: "" };
      if (args.includes("rev-parse")) return { code: 0, stdout: "abc\n", stderr: "" };
      return { code: 0, stdout: "@@ -1,2 +1,2 @@\n one\n-two\n+two changed\n", stderr: "" };
    },
  };
  const part = new Diff();
  part.init({ part: "diff", mode: "tab", space: "s1", root: "/repo-list" }, context());
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.equal(part.overview, true);
  assert.equal(part.file?.path, "a.txt", "the first changed file opens");
  assert.deepEqual(part.files.map((f) => f.path), ["a.txt", "b.txt"]);
  const tree = JSON.stringify(walk(nodeOf, part.render(context())));
  assert.ok(tree.includes(`dlg-files-${part.uid}`), "the changed-file list is drawn");
  assert.ok(tree.includes("b.txt"), "every changed file is listed");
  assert.ok(part.summary && part.body, "with the commit box");
  part.close();
});

test("an overview Diff tab says so when the working tree is clean", async () => {
  globalThis.__adePanelHost = {
    shared: () => null,
    spaces: () => [{ id: "s1", active: true, machine: null, folder: "/repo-clean", tabs: [{ id: "t1" }] }],
    exec: async (_cmd, args) => (args.includes("rev-parse") ? { code: 0, stdout: "abc\n", stderr: "" } : { code: 0, stdout: "", stderr: "" }),
  };
  const part = new Diff();
  part.init({ part: "diff", mode: "tab", space: "s1", root: "/repo-clean" }, context());
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.equal(part.file, null);
  assert.equal(part.error ?? null, null);
  const tree = JSON.stringify(walk(nodeOf, part.render(context())));
  assert.ok(tree.includes("No changes detected"), "the body says there is nothing to diff");
  assert.equal(tree.includes("Select a file"), false, "and does not ask for a file it cannot show");
  part.close();
});

test("opening a changed file in a Diff tab reads the diff only, no status scan", async () => {
  const git = [];
  globalThis.__adePanelHost = {
    shared: () => null,
    spaces: () => [{ id: "s1", active: true, machine: null, folder: "/repo", tabs: [{ id: "t1" }] }],
    here: () => ({ space: { id: "s1" }, cwd: "/repo", on: null, branch: "main" }),
    exec: async (cmd, args) => {
      git.push(args.join(" "));
      if (args.includes("status")) return { code: 0, stdout: " M a.txt\0", stderr: "" };
      if (args.includes("--numstat")) return { code: 0, stdout: "1\t1\ta.txt\0", stderr: "" };
      if (args.includes("rev-parse")) return { code: 0, stdout: "abc\n", stderr: "" };
      return { code: 0, stdout: "@@ -1,2 +1,2 @@\n one\n-two\n+two changed\n", stderr: "" };
    },
  };
  const part = new Diff();
  part.init({ part: "diff", mode: "tab", space: "s1", root: "/repo", file: "a.txt", staged: false, status: "M" }, context());
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.equal(part.file?.path, "a.txt");
  assert.equal(part.rows.length, 4);
  assert.equal(part.error ?? null, null, "no reload error");
  assert.equal(part.file.add, 1, "the header counts the diff it shows");
  assert.equal(part.file.del, 1);
  assert.deepEqual(git.filter((c) => c.includes("status") || c.includes("numstat")), [], "no list scan for a hidden list");
  part.close();
});
