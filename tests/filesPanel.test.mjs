// The Files panel's root folder. An open file is a tab whose pane is a mod pane
// (`focused()` reports no terminal and no folder), so the tree has to keep the
// space's live folder instead of falling back to where the space was made.
import assert from "node:assert/strict";
import { test } from "node:test";

const { loadPanel, context } = await import("./panelHarness.mjs");
const { Files } = await loadPanel("../mods/herdr-ade/parts/files.js");

function rootWith({ folder = "/home/me", panes = [], focus = null } = {}) {
  globalThis.__adePanelHost = {
    spaces: () => [{ id: "s1", active: true, machine: null, folder, tabs: [{ id: "t1" }, { id: "t2" }] }],
    panes: () => panes,
    focused: () => focus,
    // Listing fails on purpose: the tree's root is decided before any folder is read.
    exec: async () => ({ code: 1, stdout: "", stderr: "no folder" }),
  };
  const part = new Files();
  part.init({}, context());
  return part.root;
}

test("a focused file tab keeps the space's live folder", () => {
  assert.equal(rootWith({
    folder: "/home/me",
    panes: [{ pane: "p1", tab: "t1", cwd: "/home/me/recon-graphrag" }],
    focus: { space: "s1", tab: "t2", pane: "p2", terminal: null, cwd: null },
  }), "/home/me/recon-graphrag");
});

test("a focused terminal still decides the folder", () => {
  assert.equal(rootWith({
    panes: [
      { pane: "p1", tab: "t1", cwd: "/repo" },
      { pane: "p2", tab: "t2", cwd: "/repo/sub" },
    ],
    focus: { space: "s1", tab: "t2", pane: "p2", terminal: "local/t2", cwd: "/repo/sub" },
  }), "/repo/sub");
});

test("a space with no terminal folder falls back to where it was made", () => {
  assert.equal(rootWith({
    folder: "/home/me",
    panes: [{ pane: "p2", tab: "t2", cwd: null }],
    focus: { space: "s1", tab: "t2", pane: "p2", terminal: null, cwd: null },
  }), "/home/me");
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

test("SSH/WSL Files panel refreshes immediately on CLI branch switch, command completion, and window refocus", async () => {
  let listCalls = 0, statusCalls = 0, watchCalls = 0;
  let currentEntries = "f\0a.txt\0";
  let currentStatus = " M a.txt\0";
  const space = { id: "s1", active: true, machine: "wsl", folder: "/repo", branch: "main", tabs: [{ id: "t1" }] };
  const pane = { pane: "p1", tab: "t1", terminal: "wsl/t1", cwd: "/repo", branch: "main", status: "idle", program: { shell: true, agent: false } };
  let win = { platform: "windows", active: true };

  globalThis.__adePanelHost = {
    spaces: () => [space],
    panes: () => [pane],
    focused: () => ({ space: "s1", tab: "t1", pane: "p1", terminal: "wsl/t1", cwd: "/repo" }),
    window: () => win,
    watchFolder: async () => { watchCalls++; return []; },
    exec: async (cmd, args) => {
      if (cmd === "sh") { listCalls++; return { code: 0, stdout: currentEntries, stderr: "" }; }
      if (args.includes("--show-toplevel")) return { code: 0, stdout: "/repo\n", stderr: "" };
      if (args.includes("status")) { statusCalls++; return { code: 0, stdout: currentStatus, stderr: "" }; }
      return { code: 0, stdout: "", stderr: "" };
    },
  };

  const cx = context();
  const part = new Files();
  part.init({}, cx);
  await flush();
  assert.equal(listCalls, 1);
  assert.equal(statusCalls, 1);
  assert.equal(watchCalls, 0, "WSL/SSH spaces do not start local watchFolder");
  assert.deepEqual(part.entries.get("").map((e) => e.name), ["a.txt"]);
  assert.equal(part.marks["/repo/a.txt"], "M");

  // 1. CLI checkout changes live branch.
  currentEntries = "f\0a.txt\0f\0b.txt\0";
  currentStatus = "";
  pane.branch = "feat/wsl";
  part.render(cx);
  await flush();
  assert.equal(listCalls, 2);
  assert.equal(statusCalls, 2, "branch switch invalidates repoCache so git marks update immediately");
  assert.deepEqual(part.entries.get("").map((e) => e.name), ["a.txt", "b.txt"]);
  assert.equal(part.marks["/repo/a.txt"], undefined);

  // 2. CLI file creation on same branch: non-shell command finishes back to shell.
  pane.program = { shell: false, agent: false };
  part.render(cx);
  await flush();
  assert.equal(listCalls, 2);

  currentEntries = "f\0a.txt\0f\0b.txt\0f\0c.txt\0";
  currentStatus = "?? c.txt\0";
  pane.program = { shell: true, agent: false };
  part.render(cx);
  await flush();
  assert.equal(listCalls, 3);
  assert.equal(statusCalls, 3);
  assert.equal(part.marks["/repo/c.txt"], "U");

  // 3. Window refocus after external CLI edit.
  win = { platform: "windows", active: false };
  part.render(cx);
  await flush();
  assert.equal(listCalls, 3);

  win = { platform: "windows", active: true };
  part.render(cx);
  await flush();
  assert.equal(listCalls, 4);
  assert.equal(statusCalls, 4);
  part.close();
});

test("local Files panel debounces watchFolder events and invalidates Git marks", async () => {
  let listCalls = 0, statusCalls = 0, watchCount = 0;
  let releaseWatch;
  const timers = [];
  const space = { id: "s1", active: true, machine: null, folder: "/local-repo", branch: "main", tabs: [{ id: "t1" }] };
  const pane = { pane: "p1", tab: "t1", terminal: "local/t1", cwd: "/local-repo", branch: "main", status: "idle", program: { shell: true, agent: false } };

  globalThis.__adePanelHost = {
    spaces: () => [space],
    panes: () => [pane],
    focused: () => ({ space: "s1", tab: "t1", pane: "p1", terminal: "local/t1", cwd: "/local-repo" }),
    window: () => ({ platform: "linux", active: true }),
    watchFolder: () => {
      watchCount++;
      if (watchCount === 1) {
        const p = new Promise((resolve) => { releaseWatch = resolve; });
        p.cancel = () => releaseWatch?.([]);
        return p;
      }
      const p = Promise.resolve([]);
      p.cancel = () => {};
      return p;
    },
    exec: async (cmd, args) => {
      if (cmd === "sh") { listCalls++; return { code: 0, stdout: "f\0a.txt\0", stderr: "" }; }
      if (args.includes("--show-toplevel")) return { code: 0, stdout: "/local-repo\n", stderr: "" };
      if (args.includes("status")) { statusCalls++; return { code: 0, stdout: statusCalls === 1 ? "" : " M a.txt\0", stderr: "" }; }
      return { code: 0, stdout: "", stderr: "" };
    },
  };

  const cx = context();
  cx.timer = {
    after: (ms, fn) => {
      const handle = { ms, fn, cancelled: false, cancel() { this.cancelled = true; } };
      timers.push(handle);
      return handle;
    },
    every: () => ({ cancel() {}, is_done: () => true }),
  };

  const part = new Files();
  part.init({}, cx);
  await flush();
  assert.equal(listCalls, 1);
  assert.equal(statusCalls, 1);
  assert.equal(part.marks["/local-repo/a.txt"], undefined);

  releaseWatch(["/local-repo/a.txt"]);
  await flush();
  const debounce = timers.find((entry) => entry.ms === 300 && !entry.cancelled);
  assert.ok(debounce, "watchFolder debounces bursts for 300 ms");
  debounce.fn(cx);
  await flush();
  assert.equal(listCalls, 2);
  assert.equal(statusCalls, 2, "watchFolder invalidates repoCache so Git marks refresh too");
  assert.equal(part.marks["/local-repo/a.txt"], "M");
  part.close();
});
