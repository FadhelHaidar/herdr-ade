// The Source Control panel's shape, without a window.
import assert from "node:assert/strict";
import { test } from "node:test";

const runCalls = [], sharedMap = {};
const activeSpace = { id: "s1", active: true, machine: null, folder: "/repo", tabs: [] };
const { Scm, nodeOf } = await import("./panelHarness.mjs").then((h) => h.loadPanel("../mods/herdr-ade/parts/scm.js", {
  spaces: () => [activeSpace],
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
