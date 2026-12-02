// The Source Control panel's shape, without a window.
import assert from "node:assert/strict";
import { test } from "node:test";

const runCalls = [], sharedMap = {};
const activeSpace = { id: "s1", active: true, machine: null, folder: "/repo", branch: "main", tabs: [] };
const hostState = {
  panes: [],
  window: { platform: "linux", active: true },
  exec: async () => ({ code: 0, stdout: "", stderr: "" }),
  watchFolder: async () => [],
};
// The right panel's width, as the layout block reports it: the rows read it.
let layoutTree = {};
const { Scm, nodeOf } = await import("./panelHarness.mjs").then((h) => h.loadPanel("../mods/herdr-ade/parts/scm.js", {
  spaces: () => [activeSpace],
  layout: () => layoutTree,
  panes: () => hostState.panes,
  window: () => hostState.window,
  exec: (...args) => hostState.exec(...args),
  watchFolder: (...args) => hostState.watchFolder(...args),
  run: (name, args) => { runCalls.push([name, args]); return null; },
  shared: (key) => sharedMap[key],
  setShared: (key, val) => { sharedMap[key] = val; return null; },
}));
const { context, walk, children } = await import("./panelHarness.mjs");

function panel() {
  const cx = context();
  const part = new Scm();
  part.init({}, cx);
  return { part, cx };
}

test("the panel stacks its parts as siblings, not inside each other", () => {
  const { part, cx } = panel();
  const root = nodeOf(part.render(cx));
  assert.equal(root.id, "scm");
  // header, sync row, changed files, graph section, commit box.
  assert.deepEqual(children(nodeOf, root).map((child) => child.tag), ["div", "div", "div", "div", "div"]);

  const found = walk(nodeOf, part.render(cx));
  for (const id of ["scm-summary", "scm-body", "scm-fetch", "scm-pull", "scm-push", "scm-list", "scm-commit"]) {
    const at = found.filter((entry) => entry.node.id === id);
    assert.equal(at.length, 1, `${id} appears once`);
    assert.ok(at[0].depth <= 4, `${id} is not buried (depth ${at[0].depth})`);
  }
  // The bug this guards: a chain that lost its closers nested the box in the header.
  assert.equal(found.find((entry) => entry.node.id === "scm-summary").depth, 2);
  assert.equal(found.find((entry) => entry.node.id === "scm-list").depth, 2);
});

test("staged and working-tree rows come from the two sides, not one list", () => {
  const { part, cx } = panel();
  part.root = "/repo";
  part.on = null;
  part.hasHead = true;
  part.staged = [{ path: "src/a.ts", status: "M" }, { path: "src/new.ts", status: "A" }];
  part.unstaged = [{ path: "src/b.ts", status: "M" }];
  part.untracked = [{ path: "notes.md", status: "?" }];
  part.conflicts = [{ path: "merge.txt", status: "UU" }];
  const found = walk(nodeOf, part.render(cx));
  const ids = found.map((entry) => entry.node.id).filter(Boolean);

  for (const row of ["conflict:merge.txt", "staged:src/a.ts", "staged:src/new.ts", "worktree:src/b.ts", "worktree:notes.md"]) {
    assert.ok(ids.includes(`scm-row-${row}`), `row ${row}`);
  }
  // A staged row offers unstage, not stage; a working-tree row the other way round.
  assert.ok(ids.includes("scm-unstage-staged:src/a.ts"));
  assert.ok(!ids.includes("scm-stage-staged:src/a.ts"));
  assert.ok(ids.includes("scm-stage-worktree:src/b.ts"));
  assert.ok(ids.includes("scm-discard-worktree:src/b.ts"));
  // A conflict row offers neither staging nor discarding, only its diff and open-file button.
  assert.ok(ids.includes("scm-diff-conflict:merge.txt"));
  assert.ok(ids.includes("scm-open-worktree:src/b.ts"));
  assert.ok(!ids.some((id) => id.includes("conflict:merge.txt") && (id.startsWith("scm-stage-") || id.startsWith("scm-unstage-"))));
});

test("clicking a row opens the diff in the main panel and header shows +/- line stats", () => {
  runCalls.length = 0;
  delete sharedMap["herdr-ade.diffTabs"];
  delete sharedMap["herdr-ade.diffTarget"];
  const { part, cx } = panel();
  part.root = "/repo";
  part.on = null;
  part.stats = { add: 12, del: 4 };
  part.staged = [{ path: "src/a.ts", status: "M" }];
  part.unstaged = [{ path: "src/b.ts", status: "M" }];

  const found = walk(nodeOf, part.render(cx));
  const texts = JSON.stringify(found.map((entry) => entry.node.children));
  assert.ok(texts.includes("+12") && texts.includes("-4"));
  assert.equal(found.find((entry) => entry.node.id === "scm-preview"), undefined, "diff lives in main panel, not right panel");

  found.find((entry) => entry.node.id === "scm-row-worktree:src/b.ts").node.onClick({}, cx);
  assert.equal(runCalls[0][0], "tab.new");
  assert.deepEqual(runCalls[0][1], {
    space: "s1",
    name: "Diff",
    mod: "herdr-ade",
    props: { part: "diff", mode: "tab", space: "s1", root: "/repo", on: null, file: "src/b.ts", staged: false },
  });
  assert.equal(sharedMap["herdr-ade.diffTarget"].file, "src/b.ts");
  assert.equal(sharedMap["herdr-ade.diffTarget"].staged, false);

  // Clicking a staged row reuses the existing Diff tab when tracked.
  activeSpace.tabs = [{ id: "tab-diff" }];
  sharedMap["herdr-ade.diffTabs"] = { "tab-diff": { space: "s1", root: "/repo", on: null } };
  runCalls.length = 0;
  found.find((entry) => entry.node.id === "scm-row-staged:src/a.ts").node.onClick({}, cx);
  assert.deepEqual(runCalls, [["tab.select", { id: "tab-diff" }]]);
  assert.equal(sharedMap["herdr-ade.diffTarget"].file, "src/a.ts");
  assert.equal(sharedMap["herdr-ade.diffTarget"].staged, true);
  activeSpace.tabs = [];
});

test("a squeezed panel gives the file name the width and the row actions wait for the pointer", () => {
  const ID_ACTIONS = /^scm-(open|diff|stage|unstage|discard)-/;
  const { part, cx } = panel();
  part.root = "/repo";
  part.on = null;
  part.hasHead = true;
  part.unstaged = [{ path: "mods/herdr-ade/parts/scm.js", status: "M" }];
  const path = "mods/herdr-ade/parts/scm.js";
  const ids = (px, hover) => {
    layoutTree = { id: "root", children: [{ id: "panel", size: { px } }] };
    part.hoverRow = hover ? `worktree:${path}` : null;
    return walk(nodeOf, part.render(cx)).map((entry) => entry.node.id).filter(Boolean);
  };

  const wide = ids(368, false);
  assert.ok(wide.includes(`scm-stage-worktree:${path}`), "actions always visible at the default width");
  assert.ok(wide.includes(`scm-open-worktree:${path}`));

  const squeezed = ids(220, false);
  assert.ok(!squeezed.some((id) => ID_ACTIONS.test(id) && id.endsWith(path)),
    "no action glyphs eat the name at 220");
  assert.ok(squeezed.includes(`scm-row-worktree:${path}`), "the row is still clickable");

  const hovered = ids(220, true);
  assert.ok(hovered.includes(`scm-stage-worktree:${path}`), "hover brings the actions back");
  assert.ok(hovered.includes(`scm-discard-worktree:${path}`));
  layoutTree = {};
});

// The shape `assignLanes` hands the panel: a branch that is merged at its second commit.
const commits = [
  {
    hash: "aaa111", short: "aaa111", subject: "Refresh README and docs wording", author: "Ada", when: "1 hour ago",
    parents: ["bbb222"], refs: [{ name: "main", kind: "branch", head: true }],
    lane: 0, cols: 2, joins: [], lines: [{ c: 0, top: false, bottom: true }, { c: 1, top: true, bottom: true }],
  },
  {
    hash: "bbb222", short: "bbb222", subject: "Merge the sidebar work", author: "Ada", when: "2 hours ago",
    parents: ["ccc333", "ddd444"], refs: [],
    lane: 0, cols: 2, joins: [1], lines: [{ c: 0, top: true, bottom: true }, { c: 1, top: true, bottom: true }],
  },
];

test("the graph section lists commits with their lanes, refs and a way into History", () => {
  runCalls.length = 0;
  const { part, cx } = panel();
  part.root = "/repo";
  part.on = null;
  part.commits = commits;
  const found = walk(nodeOf, part.render(cx));
  const ids = found.map((entry) => entry.node.id).filter(Boolean);
  assert.ok(ids.includes("scm-graph-header"), "section header");
  assert.ok(ids.includes("scm-graph"), "scrolling list");
  assert.ok(ids.includes("scm-graph-aaa111") && ids.includes("scm-graph-bbb222"), "one row per commit");
  // The merged commit's lane cell carries the lines, the join and the dot.
  const merged = found.find((entry) => entry.node.id === "scm-graph-bbb222");
  const cell = children(nodeOf, merged.node)[0];
  assert.ok(cell.children.length >= 5, `merged row draws lines, a join and a dot (${cell.children.length})`);

  found.find((entry) => entry.node.id === "scm-graph-bbb222").node.onClick({}, cx);
  assert.equal(runCalls[0][0], "tab.new");
  assert.equal(runCalls[0][1].props.commit, "bbb222");
  assert.equal(runCalls[0][1].props.tab, "history");
  assert.equal(sharedMap["herdr-ade.diffTarget"].commit, "bbb222");
  assert.equal(sharedMap["herdr-ade.diffTarget"].tab, "history");
});

test("the graph collapses, keeps a resizable height, and the divider drags it", () => {
  runCalls.length = 0;
  const { part, cx } = panel();
  part.root = "/repo";
  part.commits = commits;
  part.panelHeight = 800;

  // Collapsed: the header stays, the rows and the divider go.
  part.graphOpen = false;
  let ids = walk(nodeOf, part.render(cx)).map((entry) => entry.node.id).filter(Boolean);
  assert.ok(ids.includes("scm-graph-header"));
  assert.ok(!ids.includes("scm-graph") && !ids.includes("scm-graph-divider"));

  // Clicking the header opens it again.
  walk(nodeOf, part.render(cx)).find((entry) => entry.node.id === "scm-graph-header").node.onClick({}, cx);
  assert.equal(part.graphOpen, true);

  // Dragging the divider up grows the graph, and it is clamped to the panel.
  const before = part.graphHeight;
  const drag = (y, held = true) => part.dragTo({ position: { y }, ...(held ? { pressed_button: "left" } : {}) }, cx);
  part.startDrag({ position: { y: 400 } }, cx);
  drag(300);
  assert.equal(part.graphHeight, before + 100);
  drag(5000);
  assert.equal(part.graphHeight, 90, "never taller than the panel allows, never below the minimum");
  drag(-5000);
  assert.equal(part.graphHeight, 800 - 260, "leaves room for the changed files and the commit box");
  drag(700, false);
  assert.equal(part.drag, null, "a move with nothing held ends a drag whose release the window never saw");

  ids = walk(nodeOf, part.render(cx)).map((entry) => entry.node.id).filter(Boolean);
  assert.ok(ids.includes("scm-graph-divider"), "the divider comes back with the section");
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

test("SSH/WSL spaces refresh immediately on CLI branch switch, command completion, and window refocus", async (t) => {
  const prevMachine = activeSpace.machine;
  const prevBranch = activeSpace.branch;
  const prevTabs = activeSpace.tabs;
  const prevPanes = hostState.panes;
  const prevWindow = hostState.window;
  const prevExec = hostState.exec;
  const prevWatch = hostState.watchFolder;
  t.after(() => {
    activeSpace.machine = prevMachine;
    activeSpace.branch = prevBranch;
    activeSpace.tabs = prevTabs;
    hostState.panes = prevPanes;
    hostState.window = prevWindow;
    hostState.exec = prevExec;
    hostState.watchFolder = prevWatch;
  });

  let logCalls = 0, watchCalls = 0, currentBranch = "main";
  activeSpace.machine = "ssh-dev";
  activeSpace.branch = "main";
  activeSpace.tabs = [{ id: "t1" }];
  hostState.panes = [{ pane: "p1", tab: "t1", terminal: "ssh-dev/t1", cwd: "/repo", branch: "main", status: "idle", program: { shell: true, agent: false } }];
  hostState.window = { platform: "windows", active: true };
  hostState.watchFolder = async () => { watchCalls++; return []; };
  hostState.exec = async (_cmd, args) => {
    if (args.includes("--show-toplevel")) return { code: 0, stdout: "/repo/.git\n/repo\n", stderr: "" };
    if (args.includes("log")) {
      logCalls++;
      return { code: 0, stdout: `aaa111\x1faaa111\x1f\x1fAda\x1f1m ago\x1fHEAD -> ${currentBranch}\x1fcommit on ${currentBranch}\n`, stderr: "" };
    }
    return { code: 0, stdout: "", stderr: "" };
  };

  const { part, cx } = panel();
  await flush();
  assert.equal(logCalls, 1);
  assert.equal(watchCalls, 0, "remote SSH/WSL spaces do not start local watchFolder");
  assert.equal(part.commits[0]?.subject, "commit on main");

  // 1. Manual CLI checkout changes the live branch reported by Herdr.
  currentBranch = "feat/remote";
  hostState.panes[0].branch = "feat/remote";
  part.render(cx);
  await flush();
  assert.equal(logCalls, 2, "branch switch invalidates cache and refreshes graph immediately");
  assert.equal(part.commits[0]?.subject, "commit on feat/remote");

  // 2. Manual CLI git commit on the same branch: terminal runs non-shell program then returns to shell.
  hostState.panes[0].program = { shell: false, agent: false };
  part.render(cx);
  await flush();
  assert.equal(logCalls, 2, "starting a command does not scan prematurely");

  hostState.panes[0].program = { shell: true, agent: false };
  part.render(cx);
  await flush();
  assert.equal(logCalls, 3, "command completion refreshes graph even when branch name is unchanged");

  // 3. External terminal checkout while Herdr is inactive, then refocusing Herdr.
  hostState.window = { platform: "windows", active: false };
  part.render(cx);
  await flush();
  assert.equal(logCalls, 3);

  hostState.window = { platform: "windows", active: true };
  part.render(cx);
  await flush();
  assert.equal(logCalls, 4, "regaining window focus invalidates cache and refreshes");

  // 4. Branch change arriving while a remote scan is already in flight queues one fresh scan.
  part.loading = true;
  currentBranch = "hotfix";
  hostState.panes[0].branch = "hotfix";
  part.render(cx);
  assert.equal(part.pendingRefresh, true);
  assert.equal(logCalls, 4);
  part.loading = false;
  part.refresh(cx);
  await flush();
  assert.equal(logCalls, 5);
  assert.equal(part.commits[0]?.subject, "commit on hotfix");
});

test("local spaces debounce watchFolder events and refresh", async (t) => {
  const prevMachine = activeSpace.machine;
  const prevExec = hostState.exec;
  const prevWatch = hostState.watchFolder;
  t.after(() => {
    activeSpace.machine = prevMachine;
    hostState.exec = prevExec;
    hostState.watchFolder = prevWatch;
  });

  let logCalls = 0, watchCount = 0;
  let releaseWatch;
  const timers = [];
  activeSpace.machine = null;
  hostState.exec = async (_cmd, args) => {
    if (args.includes("--show-toplevel")) return { code: 0, stdout: "/repo/.git\n/repo\n", stderr: "" };
    if (args.includes("log")) {
      logCalls++;
      return { code: 0, stdout: "bbb222\x1fbbb222\x1f\x1fAda\x1f1m ago\x1fHEAD -> main\x1flocal commit\n", stderr: "" };
    }
    return { code: 0, stdout: "", stderr: "" };
  };
  hostState.watchFolder = () => {
    watchCount++;
    if (watchCount === 1) {
      const p = new Promise((resolve) => { releaseWatch = resolve; });
      p.cancel = () => resolveWatch([]);
      function resolveWatch(v) { releaseWatch?.(v); }
      return p;
    }
    const p = Promise.resolve([]);
    p.cancel = () => {};
    return p;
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

  const part = new Scm();
  part.init({}, cx);
  await flush();
  assert.equal(logCalls, 1);
  assert.equal(watchCount, 1);

  // Trigger a local filesystem change batch.
  releaseWatch(["/repo/.git/HEAD"]);
  await flush();
  const debounce = timers.find((entry) => entry.ms === 300 && !entry.cancelled);
  assert.ok(debounce, "watchFolder schedules a 300 ms debounce timer");
  debounce.fn(cx);
  await flush();
  assert.equal(logCalls, 2, "debounced watchFolder invalidates cache and refreshes graph");
  part.close();
});
