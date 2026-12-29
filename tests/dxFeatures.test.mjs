// Tests for the 6 DX features: Finder :line:col & recents, Diff hunk chips &
// Viewed marks, SCM Stash UI, Search & Replace panel, File Duplicate, and
// Back/Forward Navigation History.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { NavHistory, MAX_ENTRIES } from "../mods/herdr-ade/lib/navHistory.js";

const harness = await import("./panelHarness.mjs");
const { context, walk } = harness;

const memStorage = new Map();
globalThis.localStorage ??= {
  getItem: (k) => (memStorage.has(k) ? memStorage.get(k) : null),
  setItem: (k, v) => { memStorage.set(k, String(v)); },
  removeItem: (k) => { memStorage.delete(k); },
};

const posix = process.platform === "win32" ? { skip: "requires a POSIX fixture" } : {};
const runReal = (cmd, args, { cwd } = {}) => new Promise((resolve, reject) => {
  execFile(cmd, args, { cwd }, (error, stdout, stderr) => {
    if (error && typeof error.code !== "number") reject(error);
    else resolve({ code: error?.code ?? 0, stdout, stderr });
  });
});

// ---- Feature 1: Finder path:line[:col] & Recent Files First ----

test("Finder parses path:line[:col], prioritizes recent files when empty, loads live preview, and forwards line/col on pick", async () => {
  const runCalls = [];
  const sharedState = {
    "herdr-ade.recentFiles": { "\0/repo": ["src/recent.js", "src/missing.js"] },
  };
  const { Finder, parseFinderQuery, previewWindow, nodeOf } = await harness.loadPanel("../mods/herdr-ade/parts/finder.js", {
    shared: (k) => sharedState[k],
    setShared: (k, v) => { sharedState[k] = v; },
    spaces: () => [{ id: "s1", active: true, folder: "/repo", tabs: [] }],
    exec: async (_cmd, args) => {
      if (args.includes("--show-toplevel")) return { code: 0, stdout: "/repo\n", stderr: "" };
      if (args.includes("ls-files")) return { code: 0, stdout: "src/alpha.js\0src/recent.js\0src/zebra.js\0", stderr: "" };
      return { code: 0, stdout: "", stderr: "" };
    },
    readTextFile: async (path) => (path.endsWith("alpha.js")
      ? Array.from({ length: 40 }, (_, i) => `const line${i + 1} = ${i + 1};`).join("\n")
      : "export const recent = true;\n"),
    run: (name, args) => { runCalls.push([name, args]); return null; },
  });

  assert.deepEqual(parseFinderQuery("src/app.js:42"), { query: "src/app.js", line: 42, column: null });
  assert.deepEqual(parseFinderQuery("src/app.js:42:7"), { query: "src/app.js", line: 42, column: 7 });
  assert.deepEqual(parseFinderQuery("C:/repo/app.js:10:2"), { query: "C:/repo/app.js", line: 10, column: 2 });
  assert.deepEqual(parseFinderQuery("C:/repo/app.js"), { query: "C:/repo/app.js", line: null, column: null });
  assert.deepEqual(parseFinderQuery("foo.js:0"), { query: "foo.js:0", line: null, column: null });

  const win = previewWindow(Array.from({ length: 50 }, (_, i) => `\trow ${i + 1}`).join("\n"), 30, 10);
  assert.equal(win.totalLines, 50);
  assert.equal(win.lines.length, 10);
  assert.equal(win.lines[0].num, 18); // centered above line 30
  assert.equal(win.lines[0].text, "    row 18");
  const hitWin = previewWindow(Array.from({ length: 50 }, (_, i) => `row ${i + 1}`).join("\n"), 30, 20);
  assert.equal(hitWin.lines.find((l) => l.hit)?.num, 30);

  const cx = context();
  const part = new Finder();
  part.init({ space: "s1", cwd: "/repo", on: null }, cx);
  part.root = "/repo";
  part.files = ["src/alpha.js", "src/recent.js", "src/zebra.js"];

  // Empty query lists existing recent files first.
  const shownEmpty = part.shown();
  assert.equal(shownEmpty[0], "src/recent.js");
  assert.ok(!shownEmpty.includes("src/missing.js"));

  // Non-empty query with :line:col renders jump badge + live preview and forwards coordinates on pick.
  part.input.set_value("alpha:25:4");
  const shownQuery = part.shown();
  assert.deepEqual(shownQuery, ["src/alpha.js"]);
  part.schedulePreview(cx, 0);
  await new Promise((r) => setTimeout(r, 15));
  const tree = walk(nodeOf, part.render(cx));
  assert.ok(tree.some((e) => e.node.id === "finder-jump-badge"));
  assert.ok(tree.some((e) => e.node.id === "finder-preview"));
  assert.ok(JSON.stringify(tree.map((e) => e.node.children)).includes("const line25 = 25;"));

  part.pick("src/alpha.js", cx);
  assert.ok(runCalls.some(([cmd, args]) => cmd === "tab.new" && args.props?.path === "/repo/src/alpha.js" && args.props?.line === 25 && args.props?.column === 4));
  part.close();
});

// ---- Feature 2: Diff hunk chips (Unified & Split) & Viewed auto-reset ----

test("Diff renders hunk action chips in unified/split views and tracks Viewed with diffHash auto-reset", async () => {
  const sharedState = {};
  const { Diff, isFileViewed, setFileViewed, nodeOf } = await harness.loadPanel("../mods/herdr-ade/parts/diff.js", {
    shared: (k) => sharedState[k],
    setShared: (k, v) => { sharedState[k] = v; },
    spaces: () => [{ id: "s1", active: true, folder: "/repo", tabs: [] }],
  });

  const cx = context();
  const part = new Diff();
  part.init({ root: "/repo", staged: false }, cx);
  part.root = "/repo";
  part.file = { path: "src/a.js", status: "M", fresh: false, add: 1, del: 1 };
  part.patchHeader = ["diff --git a/src/a.js b/src/a.js", "--- a/src/a.js", "+++ b/src/a.js"];
  part.rawHunks = [{ index: 0, header: "@@ -1,2 +1,2 @@", raw: "@@ -1,2 +1,2 @@\n-old\n+new\n" }];
  part.diffHash = "hash-v1";
  part.rows = [
    { kind: "@", text: "@@ -1,2 +1,2 @@", hunkIndex: 0, idx: 0 },
    { kind: "-", old: 1, text: "old", idx: 1 },
    { kind: "+", new: 1, text: "new", idx: 2 },
  ];

  // Unified view shows Stage + Discard chips and Viewed pill.
  const unified = walk(nodeOf, part.render(cx));
  assert.ok(unified.some((e) => e.node.id === `hunk-stage-${part.uid}-0`));
  assert.ok(unified.some((e) => e.node.id === `hunk-discard-${part.uid}-0`));
  assert.ok(unified.some((e) => e.node.id === `diff-viewed-${part.uid}`));

  // Split view shows hunk chips too, and staged mode switches to Unstage.
  part.staged = true;
  part.setView("split");
  const split = walk(nodeOf, part.render(cx));
  assert.ok(split.some((e) => e.node.id === `hunk-unstage-${part.uid}-0`));
  assert.ok(!split.some((e) => e.node.id === `hunk-stage-${part.uid}-0`));

  // Viewed toggles on for hash-v1 and automatically reads false when hash changes to hash-v2.
  assert.equal(isFileViewed("/repo", "src/a.js", "hash-v1"), false);
  part.toggleViewed(cx);
  assert.equal(isFileViewed("/repo", "src/a.js", "hash-v1"), true);
  assert.equal(isFileViewed("/repo", "src/a.js", "hash-v2"), false);
  setFileViewed("/repo", "src/a.js", "hash-v1", false);
  assert.equal(isFileViewed("/repo", "src/a.js", "hash-v1"), false);
  part.close();
});

// ---- Feature 3: SCM Stash section & header button ----

test("Scm panel hides Stashes when empty and renders Stash header + Apply/Pop/two-click Drop when populated", async () => {
  const { Scm, nodeOf } = await harness.loadPanel("../mods/herdr-ade/parts/scm.js", {
    spaces: () => [{ id: "s1", active: true, folder: "/repo", tabs: [] }],
  });
  const cx = context();
  const part = new Scm();
  part.init({ isVisible: () => true }, cx);
  part.root = "/repo";
  part.context = ":/repo";
  part.unstaged = [{ path: "a.js", status: "M" }];
  part.stashes = [];

  const emptyTree = walk(nodeOf, part.render(cx));
  assert.ok(emptyTree.some((e) => e.node.id === "scm-stash-push"));
  assert.ok(!emptyTree.some((e) => e.node.id === "scm-stashes-header"));

  part.stashes = [{ ref: "stash@{0}", message: "WIP on main: test", when: "2 minutes ago" }];
  const withStashes = walk(nodeOf, part.render(cx));
  assert.ok(withStashes.some((e) => e.node.id === "scm-stashes-header"));
  assert.ok(withStashes.some((e) => e.node.id === "scm-stash-apply-stash@{0}"));
  assert.ok(withStashes.some((e) => e.node.id === "scm-stash-pop-stash@{0}"));
  assert.ok(withStashes.some((e) => e.node.id === "scm-stash-drop-stash@{0}"));

  // Two-click Drop arms first without running git.
  part.doStash("drop", "stash@{0}", cx);
  assert.equal(part.confirmStash, "stash@{0}");
  assert.equal(part.busy, false);

  part.toggleStashes(cx);
  assert.equal(part.stashesOpen, false);
  const collapsed = walk(nodeOf, part.render(cx));
  assert.ok(collapsed.some((e) => e.node.id === "scm-stashes-header"));
  assert.ok(!collapsed.some((e) => e.node.id === "scm-stash-stash@{0}"));
  part.close();
});

// ---- Feature 4: Search & Replace panel with live preview ----

test("Search panel toggles collapsible Replace row, Match Case, inline preview, and two-click Replace All", async () => {
  const { Search, nodeOf } = await harness.loadPanel("../mods/herdr-ade/parts/search.js", {
    spaces: () => [{ id: "s1", active: true, folder: "/repo", tabs: [] }],
  });
  const cx = context();
  const part = new Search();
  part.init({ isVisible: () => true }, cx);
  part.root = "/repo";
  part.query = "foo";
  part.hits = 2;
  part.groups = [
    { path: "a.js", hits: [{ path: "a.js", line: 1, column: 1, text: "const foo = 1;" }] },
    { path: "b.js", hits: [{ path: "b.js", line: 2, column: 1, text: "return foo;" }] },
  ];

  // Replace row is hidden and replaceInput is not allocated until expanded.
  assert.equal(part.replaceInput, null);
  let tree = walk(nodeOf, part.render(cx));
  assert.ok(!tree.some((e) => e.node.id === "search-replace-row"));
  assert.ok(tree.some((e) => e.node.id === "search-match-case"));

  // Expand Replace row and set replacement text.
  part.toggleReplace(cx);
  part.task?.cancel();
  part.busy = false;
  assert.ok(part.replaceInput);
  part.replaceValue = "bar";
  tree = walk(nodeOf, part.render(cx));
  assert.ok(tree.some((e) => e.node.id === "search-replace-row"));
  assert.ok(tree.some((e) => e.node.id === "sr-file-a.js"));
  const serialized = JSON.stringify(tree.map((e) => e.node.children));
  assert.ok(serialized.includes('"bar"'), "inline preview should render replacement text");

  // Two-click arming on Replace All when > 1 file.
  part.doReplaceAll(cx);
  assert.equal(part.confirmReplaceAll, true);
  assert.equal(part.replacing, false);
  part.close();
});

// ---- Feature 5: Duplicate File / Folder ----

test("suggestCopyName, duplicatePath (POSIX + Windows PowerShell), and FileMenu/FilePrompt duplicate flow", posix, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "ade-dup-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "app.js"), "console.log(1);\n");
  await mkdir(join(root, "sub"));
  await writeFile(join(root, "sub", "nested.txt"), "hello\n");

  let platform = "linux";
  const psCalls = [];
  const { suggestCopyName, duplicatePath } = await harness.loadPanel("../mods/herdr-ade/lib/fileops.js", {
    window: () => ({ platform }),
    exec: async (cmd, args, opts) => {
      if (platform === "windows") { psCalls.push([cmd, args]); return { code: 0, stdout: "", stderr: "" }; }
      return runReal(cmd, args, opts);
    },
  });

  assert.equal(suggestCopyName("foo.js"), "foo copy.js");
  assert.equal(suggestCopyName(".env"), ".env copy");
  assert.equal(suggestCopyName("README"), "README copy");
  assert.equal(suggestCopyName("src.v2", true), "src.v2 copy");

  // Duplicate file and directory on POSIX, and refuse overwriting existing target.
  await duplicatePath(join(root, "app.js"), join(root, "app copy.js"), null);
  assert.equal(await readFile(join(root, "app copy.js"), "utf8"), "console.log(1);\n");
  await assert.rejects(() => duplicatePath(join(root, "app.js"), join(root, "app copy.js"), null), /already exists/);

  await duplicatePath(join(root, "sub"), join(root, "sub copy"), null);
  assert.equal(await readFile(join(root, "sub copy", "nested.txt"), "utf8"), "hello\n");

  // Local Windows uses PowerShell Copy-Item -Recurse with overwrite check.
  platform = "windows";
  await duplicatePath("C:/repo/a'b.js", "C:/repo/a'b copy.js", null);
  assert.equal(psCalls.length, 1);
  assert.equal(psCalls[0][0], "powershell.exe");
  assert.ok(psCalls[0][1].join(" ").includes("Copy-Item"));
  assert.ok(psCalls[0][1].join(" ").includes("a''b.js"));

  // FileMenu includes Duplicate and FilePrompt prefills suggestCopyName.
  const { FileMenu, FilePrompt } = await harness.loadPanel("../mods/herdr-ade/parts/fileMenu.js", {
    window: () => ({ platform: "linux" }),
  });
  const menu = new FileMenu();
  menu.init({ path: "/repo/app.js", dir: false, root: "/repo", on: null, space: "s1" });
  assert.ok(menu.items().some(([, label]) => label === "Duplicate"));

  const cx = context();
  const prompt = new FilePrompt();
  prompt.init({ mode: "duplicate", path: "/repo/app.js", dir: false, root: "/repo", on: null }, cx);
  assert.equal(prompt.input.value(), "app copy.js");
  prompt.close();
});

// ---- Feature 7: Back / Forward Navigation History ----

test("NavHistory enforces cap, deduplicates consecutive entries, truncates forward stack, skips closed terminals, and reopens files", () => {
  const nav = new NavHistory(3);
  assert.equal(MAX_ENTRIES, 30);

  assert.equal(nav.push({ space: "s1", tab: "t1", pane: "p1" }), true);
  assert.equal(nav.push({ space: "s1", tab: "t1", pane: "p1" }), false); // dedup
  assert.equal(nav.push({ space: "s1", tab: "t2", path: "/repo/a.js", root: "/repo" }), true);
  assert.equal(nav.push({ space: "s1", tab: "t3", pane: "p3" }), true);
  assert.equal(nav.push({ space: "s1", tab: "t4", pane: "p4" }), true);
  assert.equal(nav.entries.length, 3); // capped at 3 (t1 evicted)

  // Suppose terminal t3 closed, editor t2 closed (but has path so can reopen), t4 is live.
  const live = new Set(["t4"]);
  const isLive = (e) => live.has(e.tab);
  const back1 = nav.step(-1, isLive);
  assert.equal(back1.path, "/repo/a.js"); // skipped closed terminal t3, landed on closed editor t2
  assert.equal(nav.step(-1, isLive), null);

  const fwd1 = nav.step(1, isLive);
  assert.equal(fwd1.tab, "t4");

  // Pushing after stepping back truncates forward entries.
  nav.step(-1, isLive);
  nav.push({ space: "s1", tab: "t5", pane: "p5" });
  assert.equal(nav.index, nav.entries.length - 1);
  assert.equal(nav.current().tab, "t5");
});

test("Host records focus transitions and dispatches navBack / navForward reopening closed files", async () => {
  const sharedState = {
    "herdr-ade.editors": {
      "t-ed": { space: "s1", path: "/repo/index.js", root: "/repo", on: null },
    },
  };
  const runCalls = [];
  let currentSpaces = [{ id: "s1", active: true, folder: "/repo", tabs: [{ id: "t-ed", active: true }, { id: "t-term", active: false }] }];
  let currentPanes = [{ pane: "p-term", tab: "t-term" }];
  let currentFocus = { space: "s1", tab: "t-ed", pane: null };

  const { PARTS } = await harness.loadPanel("../mods/herdr-ade/main.js", {
    shared: (k) => sharedState[k],
    setShared: (k, v) => { sharedState[k] = v; },
    spaces: () => currentSpaces,
    panes: () => currentPanes,
    focused: () => currentFocus,
    run: (cmd, args) => { runCalls.push([cmd, args]); return null; },
  });

  const cx = context();
  const host = new PARTS.host();
  host.init({}, cx);
  assert.ok(PARTS.host.COMMANDS.includes("navBack"));
  assert.ok(PARTS.host.COMMANDS.includes("navForward"));

  // Render on editor tab, then switch to terminal tab.
  host.render(cx);
  currentSpaces = [{ id: "s1", active: true, folder: "/repo", tabs: [{ id: "t-ed", active: false }, { id: "t-term", active: true }] }];
  currentFocus = { space: "s1", tab: "t-term", pane: "p-term" };
  host.render(cx);

  // Close the editor tab and navigate back -> should reopen /repo/index.js via tab.new!
  currentSpaces = [{ id: "s1", active: true, folder: "/repo", tabs: [{ id: "t-term", active: true }] }];
  delete sharedState["herdr-ade.editors"]["t-ed"];
  host.command("navBack", cx);
  assert.ok(runCalls.some(([cmd, args]) => cmd === "tab.new" && args.props?.path === "/repo/index.js"));

  // Navigate forward -> selects live terminal tab t-term!
  runCalls.length = 0;
  host.command("navForward", cx);
  assert.ok(runCalls.some(([cmd, args]) => cmd === "tab.select" && args.id === "t-term"));
  host.close();
});

test("Host ignores stale focused().tab/pane on editor tabs and enriches editor metadata without duplicating history", async () => {
  const sharedState = { "herdr-ade.editors": {} };
  const runCalls = [];
  let currentSpaces = [{
    id: "s1", active: true, folder: "/repo",
    tabs: [
      { id: "t1", active: true },
      { id: "t2", active: false },
      { id: "t3", active: false },
    ],
  }];
  let currentPanes = [{ pane: "p1", tab: "t1" }, { pane: "p3", tab: "t3" }];
  // Stale focus stays on terminal t1/p1 when editor tab t2 becomes active!
  let currentFocus = { space: "s1", tab: "t1", pane: "p1" };

  const { PARTS } = await harness.loadPanel("../mods/herdr-ade/main.js", {
    shared: (k) => sharedState[k],
    setShared: (k, v) => { sharedState[k] = v; },
    spaces: () => currentSpaces,
    panes: () => currentPanes,
    focused: () => currentFocus,
    run: (cmd, args) => { runCalls.push([cmd, args]); return null; },
  });

  const cx = context();
  const host = new PARTS.host();
  host.init({}, cx);

  // Visit t1 -> t2 (stale focus still says t1/p1!) -> editor metadata lands -> t3.
  host.render(cx);
  currentSpaces = [{
    id: "s1", active: true, folder: "/repo",
    tabs: [{ id: "t1", active: false }, { id: "t2", active: true }, { id: "t3", active: false }],
  }];
  host.render(cx);
  // Late adoptEditorTab populates path for t2: must enrich in place, not push duplicate.
  sharedState["herdr-ade.editors"]["t2"] = { space: "s1", path: "/repo/a.js", root: "/repo", on: null };
  host.render(cx);
  currentSpaces = [{
    id: "s1", active: true, folder: "/repo",
    tabs: [{ id: "t1", active: false }, { id: "t2", active: false }, { id: "t3", active: true }],
  }];
  currentFocus = { space: "s1", tab: "t3", pane: "p3" };
  host.render(cx);

  assert.deepEqual(host.nav.entries.map((e) => e.tab), ["t1", "t2", "t3"]);
  assert.equal(host.nav.entries[1].path, "/repo/a.js");
  assert.equal(host.nav.entries[1].pane, null);

  // Back from t3 -> t2 must call tab.select(t2) ONLY (never pane.focus(p1)!).
  runCalls.length = 0;
  host.command("navBack", cx);
  assert.deepEqual(runCalls, [["tab.select", { id: "t2" }]]);

  // Rapid second Back before render -> t1.
  runCalls.length = 0;
  host.command("navBack", cx);
  assert.deepEqual(runCalls, [["tab.select", { id: "t1" }]]);

  // Further Back stops cleanly (no cycle).
  runCalls.length = 0;
  host.command("navBack", cx);
  assert.deepEqual(runCalls, []);

  // Forward twice steps t1 -> t2 -> t3 cleanly.
  host.command("navForward", cx);
  assert.deepEqual(runCalls, [["tab.select", { id: "t2" }]]);
  runCalls.length = 0;
  host.command("navForward", cx);
  assert.deepEqual(runCalls, [["tab.select", { id: "t3" }]]);
  host.close();
});

test("Host suppresses metadata-less reopened tab until adopted and falls back to space:null when closed", async () => {
  const sharedState = {
    "herdr-ade.editors": {
      "t-ed": { space: "s1", path: "/repo/a.js", root: "/repo", on: "wsl" },
    },
  };
  const runCalls = [];
  let currentSpaces = [
    { id: "s1", machine: "wsl", active: true, folder: "/repo", tabs: [{ id: "t-ed", active: true }] },
    { id: "s2", machine: null, active: false, folder: "/local", tabs: [{ id: "t-local", active: true }] },
  ];
  let currentFocus = { space: "s1", tab: "t-ed", pane: null };

  const { PARTS } = await harness.loadPanel("../mods/herdr-ade/main.js?reopen=1", {
    shared: (k) => sharedState[k],
    setShared: (k, v) => { sharedState[k] = v; },
    spaces: () => currentSpaces,
    panes: () => [{ pane: "p-local", tab: "t-local" }],
    focused: () => currentFocus,
    run: (cmd, args) => { runCalls.push([cmd, args]); return null; },
  });

  const cx = context();
  const host = new PARTS.host();
  host.init({}, cx);
  host.render(cx);

  // Close s1 (including t-ed) and move to local space s2.
  currentSpaces = [{ id: "s2", machine: null, active: true, folder: "/local", tabs: [{ id: "t-local", active: true }] }];
  delete sharedState["herdr-ade.editors"]["t-ed"];
  currentFocus = { space: "s2", tab: "t-local", pane: "p-local" };
  host.render(cx);
  assert.equal(host.nav.entries.length, 2);

  // Add a second wsl space s3 so spaceFor(null, "wsl") can find it when s1 is gone.
  currentSpaces = [
    { id: "s2", machine: null, active: true, folder: "/local", tabs: [{ id: "t-local", active: true }] },
    { id: "s3", machine: "wsl", active: false, folder: "/repo2", tabs: [{ id: "t-wsl3", active: true }] },
  ];
  host.command("navBack", cx);
  assert.ok(runCalls.some(([cmd, args]) => cmd === "tab.new" && args.space === "s3" && args.props?.path === "/repo/a.js"));

  // Simulate new tab appearing BEFORE adoptEditorTab populates herdr-ade.editors.
  currentSpaces[1].tabs[0].active = false;
  currentSpaces[1].tabs.push({ id: "t-ed-new", active: true });
  currentSpaces[1].active = true;
  currentSpaces[0].active = false;
  host.render(cx);
  assert.equal(host.nav.entries.length, 2, "metadata-less reopened tab does not wipe forward stack");
  assert.equal(host.nav.index, 0);

  // Now adoptEditorTab lands: entry updates tab/space/pane in place and a subsequent
  // render must NOT push a duplicate or wipe the forward stack.
  sharedState["herdr-ade.editors"]["t-ed-new"] = { space: "s3", path: "/repo/a.js", root: "/repo", on: "wsl" };
  host.render(cx);
  host.render(cx);
  assert.equal(host.nav.entries.length, 2);
  assert.equal(host.nav.index, 0);
  assert.equal(host.nav.entries[0].tab, "t-ed-new");
  assert.equal(host.nav.entries[0].space, "s3");
  assert.equal(host.nav.entries[0].pane, null);
  host.close();
});

// ---- File copy / cut / paste helpers in lib/fileops.js ----

test("pathExists, copyName, freeName, distinctParents, transferPaths, and Windows/symlink guards", posix, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "ade-copy-"));
  const dest = join(root, "dest");
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(dest);
  await writeFile(join(root, "app.js"), "v1");
  await writeFile(join(dest, "app.js"), "existing");
  await writeFile(join(dest, "app copy.js"), "existing copy");
  await mkdir(join(root, "dir.v2"));
  await writeFile(join(root, "dir.v2", "inner.txt"), "inside");
  await symlink(join(root, "missing-target"), join(dest, "dangling"));

  let platform = "linux";
  const psCalls = [];
  let raceOnce = false;
  const ops = await harness.loadPanel("../mods/herdr-ade/lib/fileops.js?cp=1", {
    window: () => ({ platform }),
    exec: async (cmd, args, opts) => {
      if (platform === "windows") {
        psCalls.push([cmd, args]);
        if (args.join(" ").includes("Test-Path -LiteralPath $p)")) return { code: 0, stdout: "true\n", stderr: "" };
        return { code: 0, stdout: "", stderr: "" };
      }
      if (raceOnce && cmd === "sh" && args[1]?.includes("cp -R")) {
        raceOnce = false;
        return { code: 1, stdout: "", stderr: "already exists" };
      }
      return runReal(cmd, args, opts);
    },
  });

  // pathExists covers files, dirs, and broken symlinks; fileExists stays regular-file-only.
  assert.equal(await ops.pathExists(join(root, "app.js")), true);
  assert.equal(await ops.pathExists(join(root, "dir.v2")), true);
  assert.equal(await ops.pathExists(join(dest, "dangling")), true);
  assert.equal(await ops.fileExists(join(dest, "dangling")), false);
  assert.equal(await ops.pathExists(join(root, "nope")), false);

  // Broken symlink is never overwritten by duplicatePath or rename.
  await assert.rejects(() => ops.duplicatePath(join(root, "app.js"), join(dest, "dangling"), null), /already exists/);
  await assert.rejects(() => ops.rename(join(root, "app.js"), join(dest, "dangling"), null), /already exists/);

  // copyName formatting.
  assert.equal(ops.copyName("foo.js", false, 0), "foo.js");
  assert.equal(ops.copyName("foo.js", false, 1), "foo copy.js");
  assert.equal(ops.copyName("foo.js", false, 2), "foo copy 2.js");
  assert.equal(ops.copyName(".env", false, 2), ".env copy 2");
  assert.equal(ops.copyName("README", false, 2), "README copy 2");
  assert.equal(ops.copyName("src.v2", true, 2), "src.v2 copy 2");

  // freeName skips existing collisions.
  assert.equal(await ops.freeName(dest, "app.js", false, null), "app copy 2.js");

  // distinctParents drops descendants regardless of order, respects boundaries, and folds case on Windows.
  assert.deepEqual(
    ops.distinctParents([
      { path: "/repo/a/b.js", dir: false },
      { path: "/repo/a", dir: true },
      { path: "/repo/ab", dir: true },
      { path: "/repo/a/", dir: true },
    ]).map((x) => x.path),
    ["/repo/a", "/repo/ab"],
  );
  assert.deepEqual(
    ops.distinctParents([
      { path: "C:\\Repo\\Sub", dir: true },
      { path: "c:/repo/sub/file.js", dir: false },
    ], { windows: true }).map((x) => x.path),
    ["C:\\Repo\\Sub"],
  );

  // transferPaths copy auto-renames, handles a race retry, and preserves existing targets.
  raceOnce = true;
  const copied = await ops.transferPaths([{ path: join(root, "app.js"), dir: false }], dest, "copy", null);
  assert.deepEqual(copied.failed, []);
  assert.equal(copied.done.length, 1);
  assert.equal(copied.done[0].path, `${dest}/app copy 3.js`);
  assert.equal(await readFile(join(dest, "app.js"), "utf8"), "existing");
  assert.equal(await readFile(join(dest, "app copy 3.js"), "utf8"), "v1");

  // transferPaths cut into the same folder is a no-op recorded in unchanged (not done/pairs).
  const sameCut = await ops.transferPaths([{ path: join(root, "app.js"), dir: false }], root, "cut", null);
  assert.deepEqual(sameCut, { done: [], failed: [], pairs: [], unchanged: [{ path: join(root, "app.js"), dir: false }], cancelled: false });

  // transferPaths progress & shouldStop stops before item 2.
  const progress = [];
  await writeFile(join(root, "one.txt"), "1");
  await writeFile(join(root, "two.txt"), "2");
  let stop = false;
  const stopped = await ops.transferPaths(
    [{ path: join(root, "one.txt"), dir: false }, { path: join(root, "two.txt"), dir: false }],
    dest,
    "copy",
    null,
    {
      onProgress: (info) => { progress.push(info); stop = true; },
      shouldStop: () => stop,
    },
  );
  assert.equal(stopped.cancelled, true);
  assert.equal(stopped.done.length, 1);
  assert.equal(stopped.pairs.length, 1);
  assert.equal(stopped.pairs[0].from, join(root, "one.txt"));
  assert.equal(progress.length, 1);
  assert.equal(progress[0].index, 1);
  assert.equal(progress[0].total, 2);

  // copyInto/moveInto detailed mode returns per-item { from, to } pairs; default stays { done, skipped }.
  const basic = await ops.copyInto([join(root, "two.txt")], dest, null);
  assert.deepEqual(basic, { done: 1, skipped: 0 });
  const detailedMove = await ops.moveInto([join(root, "one.txt")], dest, null, { detailed: true });
  assert.equal(detailedMove.done, 0);
  assert.equal(detailedMove.skipped, 1);
  assert.deepEqual(detailedMove.items, []);
  const detailedMove2 = await ops.moveInto([join(root, "dir.v2")], dest, null, { detailed: true });
  assert.deepEqual(detailedMove2, { done: 1, skipped: 0, failed: 0, items: [{ from: join(root, "dir.v2"), to: `${dest}/dir.v2` }] });

  // batchInto index-based matching handles duplicate basenames, partial failures, and dangling symlinks.
  const dupA = join(root, "dupA"), dupB = join(root, "dupB"), dupDest = join(root, "dupDest");
  await mkdir(dupA); await mkdir(dupB); await mkdir(dupDest);
  await writeFile(join(dupA, "same.txt"), "A");
  await writeFile(join(dupB, "same.txt"), "B");
  const dupRes = await ops.copyInto([join(dupA, "same.txt"), join(dupB, "same.txt"), join(root, "missing-src")], dupDest, null, { detailed: true });
  assert.equal(dupRes.done, 1);
  assert.equal(dupRes.skipped, 1);
  assert.equal(dupRes.failed, 1);
  assert.deepEqual(dupRes.items, [{ from: join(dupA, "same.txt"), to: `${dupDest}/same.txt` }]);
  await symlink(join(root, "nowhere"), join(dupDest, "dangling-copy"));
  await writeFile(join(root, "dangling-copy"), "real");
  const symRes = await ops.copyInto([join(root, "dangling-copy")], dupDest, null, { detailed: true });
  assert.equal(symRes.done, 0);
  assert.equal(symRes.skipped, 1, "dangling symlink is never overwritten by batchInto");

  // transferPaths cut into another folder with collision auto-renames and moves.
  const moved = await ops.transferPaths([{ path: join(root, "app.js"), dir: false }], dest, "cut", null);
  assert.deepEqual(moved.failed, []);
  assert.equal(moved.done[0].path, `${dest}/app copy 2.js`);
  assert.equal(await readFile(join(dest, "app copy 2.js"), "utf8"), "v1");
  assert.equal(await ops.pathExists(join(root, "app.js")), false);

  // Windows pathExists and rename `already exists` guard (before capOps swaps the panel host).
  platform = "windows";
  assert.equal(await ops.pathExists("C:/repo/a'b.js", null), true);
  await ops.rename("C:/repo/a.js", "C:/repo/b.js", null);
  const renameCmd = psCalls.at(-1)[1].join(" ");
  assert.ok(renameCmd.includes("Test-Path -LiteralPath $to"), "Windows rename guards existing destination");
  assert.ok(renameCmd.includes("throw 'already exists'"));

  // freeName enforces hard cap of 1000.
  const capOps = await harness.loadPanel("../mods/herdr-ade/lib/fileops.js?cap=1", {
    window: () => ({ platform: "linux" }),
    exec: async () => ({ code: 0, stdout: "", stderr: "" }),
  });
  await assert.rejects(() => capOps.freeName("/dest", "x.txt", false, null), /No free name/);
});
