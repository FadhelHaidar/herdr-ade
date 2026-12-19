// Tests for the 7 DX features: Finder :line:col & recents, Diff hunk chips &
// Viewed marks, SCM Stash UI, Search & Replace panel, File Duplicate, Agent
// Unread in ade-sidebar, and Back/Forward Navigation History.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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

// ---- Feature 6: Mark Agent Unread in ade-sidebar ----

test("ade-sidebar agent unread persists across clicks, clears on working or exit, and shows clickable footer count", async () => {
  const sharedState = {};
  const runCalls = [];
  let currentAgents = [
    { address: "local/a1", space: "s1", pane: "p1", tab: "t1", status: "idle", focused: false, program: { name: "Claude" } },
    { address: "local/a2", space: "s1", pane: "p2", tab: "t2", status: "done", focused: false, program: { name: "Codex" } },
  ];
  let currentTerms = [
    { address: "local/a1", state: "live" },
    { address: "local/a2", state: "live" },
  ];
  const { readAgents, tally, isUnread, toggleUnread, syncUnread, SpaceAgents, nodeOf } = await harness.loadPanel("../mods/ade-sidebar/views/space-agents.js", {
    shared: (k) => sharedState[k],
    setShared: (k, v) => { sharedState[k] = v; },
    agents: () => currentAgents,
    terminals: () => currentTerms,
    spaces: () => [{ id: "s1", active: true, tabs: [{ id: "t1" }, { id: "t2" }] }],
    run: (cmd, args) => { runCalls.push([cmd, args]); return null; },
  });
  const { Footer, nodeOf: footerNodeOf } = await harness.loadPanel("../mods/ade-sidebar/views/footer.js", {
    shared: (k) => sharedState[k],
    setShared: (k, v) => { sharedState[k] = v; },
    agents: () => currentAgents,
    terminals: () => currentTerms,
    spaces: () => [{ id: "s1", active: true, tabs: [{ id: "t1" }, { id: "t2" }] }],
    updates: () => ({ app: { ready: false } }),
    layout: () => ({ id: "sidebar", size: { px: 240 } }),
    run: (cmd, args) => { runCalls.push([cmd, args]); return null; },
  });

  // Mark a1 unread; focusing it does NOT clear unread.
  assert.equal(toggleUnread("local/a1"), true);
  assert.equal(isUnread("local/a1"), true);
  const view1 = readAgents();
  assert.equal(tally(view1, ["s1"]).unread, 1);

  const sa = new SpaceAgents();
  sa.refresh([{ id: "s1", active: true, tabs: [{ id: "t1" }, { id: "t2" }] }], []);
  const rows = sa.rows("s1", { foreground: "#fff", muted: "#888", dim: "#666", accent: "#0af", hover: "#222", input: "#333", blocked: "#f90", working: "#0af" }, 35);
  const rowNodes = walk(nodeOf, rows[0]);
  assert.ok(rowNodes.some((e) => e.node.id === "sa-unread-local/a1"));
  // Clicking the row focuses pane without clearing unread.
  const rowClick = rowNodes.find((e) => e.node.id === "sa-local/a1")?.node.onClick;
  rowClick?.();
  assert.ok(runCalls.some(([cmd, args]) => cmd === "pane.focus" && args.pane === "p1"));
  assert.equal(isUnread("local/a1"), true);

  // Footer shows clickable "· 1 unread" and jumps to p1.
  runCalls.length = 0;
  const footer = new Footer();
  footer.init();
  const fNodes = walk(footerNodeOf, footer.render(view1));
  const unreadEl = fNodes.find((e) => e.node.id === "unread-agents");
  assert.ok(unreadEl);
  unreadEl.node.onClick?.();
  assert.deepEqual(runCalls, [["pane.focus", { pane: "p1" }]]);

  // Agent transitioning to "working" auto-clears unread.
  currentAgents = [
    { ...currentAgents[0], status: "working" },
    currentAgents[1],
  ];
  syncUnread(readAgents());
  assert.equal(isUnread("local/a1"), false);

  // Agent exiting auto-clears unread.
  toggleUnread("local/a2");
  assert.equal(isUnread("local/a2"), true);
  currentAgents = [currentAgents[0]];
  currentTerms = [currentTerms[0]];
  syncUnread(readAgents());
  assert.equal(isUnread("local/a2"), false);
});

// ---- Feature 7: Back / Forward Navigation History ----

test("NavHistory enforces cap, deduplicates consecutive entries, truncates forward stack, skips closed terminals, and reopens files", () => {
  const nav = new NavHistory(3);
  assert.equal(MAX_ENTRIES, 30);

  assert.equal(nav.push({ space: "s1", tab: "t1", pane: "p1", kind: "tab" }), true);
  assert.equal(nav.push({ space: "s1", tab: "t1", pane: "p1", kind: "tab" }), false); // dedup
  assert.equal(nav.push({ space: "s1", tab: "t2", path: "/repo/a.js", root: "/repo", kind: "editor" }), true);
  assert.equal(nav.push({ space: "s1", tab: "t3", pane: "p3", kind: "tab" }), true);
  assert.equal(nav.push({ space: "s1", tab: "t4", pane: "p4", kind: "tab" }), true);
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
  nav.push({ space: "s1", tab: "t5", pane: "p5", kind: "tab" });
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
