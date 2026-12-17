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
const { Scm, nodeOf, commitBodyPreview } = await import("./panelHarness.mjs").then((h) => h.loadPanel("../mods/herdr-ade/parts/scm.js", {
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

test("a long commit body is capped in the card and says how many lines are left out", () => {
  const body = Array.from({ length: 15 }, (_unused, i) => `line ${i}`).join("\n");
  const preview = commitBodyPreview(body);
  assert.equal(preview.shown.split("\n").length, 10);
  assert.equal(preview.more, 5);
  assert.equal(commitBodyPreview(""), null);
  const wide = commitBodyPreview("x".repeat(600));
  assert.equal(wide.shown.length, 500);
  assert.equal(wide.more, 1, "a line cut mid-way counts as one more line");
});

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
    props: { part: "diff", mode: "tab", space: "s1", root: "/repo", on: null, file: "src/b.ts", staged: false, status: "M", fresh: false },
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

test("the commit box splits its buttons at 220 instead of clipping the last one", () => {
  const { part, cx } = panel();
  part.root = "/repo";
  part.on = null;
  part.hasHead = true;
  // A fresh walk per width: every render builds new nodes.
  const nodesAt = (px) => {
    layoutTree = { id: "root", children: [{ id: "panel", size: { px } }] };
    return walk(nodeOf, part.render(cx)).map((entry) => entry.node);
  };
  const rowOf = (nodes, id) => nodes.find((n) => children(nodeOf, n).some((c) => c.id === id));
  const chipOf = (nodes, id) => nodes.find((n) => n.id === id);
  const wide = nodesAt(368);

  assert.equal(rowOf(wide, "scm-amend"), rowOf(wide, "scm-commit"));
  assert.equal(rowOf(wide, "scm-commit"), rowOf(wide, "scm-commit-push"), "all three share a row at 368");
  assert.ok(!chipOf(wide, "scm-commit-push").calls.some(([name]) => name === "w_full"),
    "nothing stretches when the row fits");

  const squeezed = nodesAt(220);
  assert.equal(rowOf(squeezed, "scm-amend"), rowOf(squeezed, "scm-commit"), "Amend and Commit keep the first line");
  assert.notEqual(rowOf(squeezed, "scm-commit"), rowOf(squeezed, "scm-commit-push"), "Commit & Push drops to its own line");
  assert.ok(chipOf(squeezed, "scm-commit-push").calls.some(([name]) => name === "w_full"),
    "the second line is full width, not a chip at the edge");
  for (const id of ["scm-amend", "scm-commit-push", "scm-commit"]) {
    assert.equal(squeezed.filter((n) => n.id === id).length, 1, `${id} appears once`);
  }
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

  const graphList = found.find((entry) => entry.node.id === "scm-graph").node;
  const onItemClick = graphList.calls.find(([m]) => m === "on_item_click")?.[1]?.[0];
  assert.equal(typeof onItemClick, "function", "virtualized scm-graph wires on_item_click");
  onItemClick("bbb222", cx);
  assert.equal(runCalls[0][0], "tab.new");
  assert.equal(runCalls[0][1].props.commit, "bbb222");
  assert.equal(runCalls[0][1].props.tab, "history");
  assert.equal(sharedMap["herdr-ade.diffTarget"].commit, "bbb222");
  assert.equal(sharedMap["herdr-ade.diffTarget"].tab, "history");
});

test("each graph row's hover card shows the commit message and details", () => {
  const { part, cx } = panel();
  part.root = "/repo";
  part.on = null;
  const rich = {
    hash: "aaa111", short: "aaa111", subject: "Refresh README and docs wording", author: "Ada",
    email: "ada@example.com", date: "2026-01-02T03:04:05+02:00", committer: "Grace", when: "1 hour ago",
    parents: ["bbb222", "ccc333"], body: "First paragraph.\n\nSecond paragraph.",
    refs: [{ name: "main", kind: "branch", head: true }, { name: "v1", kind: "tag", head: false }, { name: "origin/main", kind: "remote", head: false }],
    lane: 0, cols: 1, joins: [], lines: [],
  };
  const plain = {
    hash: "bbb222", short: "bbb222", subject: "Plain commit", author: "Ada", email: "",
    date: "", committer: "Ada", when: "2 hours ago", parents: [], body: "", refs: [],
    lane: 0, cols: 1, joins: [], lines: [],
  };
  part.commits = [rich, plain];
  const found = walk(nodeOf, part.render(cx));
  const tipOf = (all, short) => all.find((entry) => entry.node.id === `scm-graph-tip-${short}`).node;
  const textOf = (node) => {
    const out = [];
    const visit = (n) => { for (const child of n.children) { if (typeof child === "string") out.push(child); else visit(nodeOf(child)); } };
    visit(node);
    return out.join("\n");
  };

  // Each row is a HoverCard whose trigger is the row itself and whose content is the card.
  const tip = tipOf(found, "aaa111");
  assert.equal(tip.tag, "hover_card");
  assert.equal(tip.calls.find(([m]) => m === "open_delay")?.[1]?.[0], 2000);
  assert.equal(children(nodeOf, tip)[0].id, "scm-graph-aaa111", "the trigger keeps the row id, so clicks still resolve");
  const card = textOf(children(nodeOf, tip)[1]);
  assert.ok(card.includes("Refresh README and docs wording"), "the subject is in the card");
  assert.ok(card.includes("First paragraph.") && card.includes("Second paragraph."), "body paragraphs are in the card");
  assert.ok(card.includes("Ada <ada@example.com>"), "author and email");
  assert.ok(card.includes("1 hour ago · 2026-01-02T03:04:05+02:00"), "relative and absolute date");
  assert.ok(card.includes("Committed by Grace"), "a committer different from the author is named");
  assert.ok(card.includes("HEAD → main") && card.includes("v1") && card.includes("origin/main"), "one badge per ref");
  assert.ok(card.includes("aaa111 · Merge of 2 parents"), "short hash and merge line");
  assert.ok(!card.includes("Not pushed"), "the card does not repeat the dot's tooltip");

  // A commit with no body draws no body block and no committer line.
  const bare = textOf(children(nodeOf, tipOf(found, "bbb222"))[1]);
  assert.ok(bare.includes("Plain commit"));
  assert.ok(!bare.includes("Committed by"), "no committer line when committer equals author");
  assert.ok(!bare.includes("Merge of"), "no merge line on a single-parent commit");

  // With six rows the first two open the card downward, the last four upward.
  part.commits = Array.from({ length: 6 }, (_unused, i) => ({ ...plain, hash: `h00000${i}`, short: `h00000${i}`, subject: `Commit ${i}` }));
  const six = walk(nodeOf, part.render(cx));
  const anchorOf = (short) => tipOf(six, short).calls.find(([m]) => m === "anchor")?.[1]?.[0];
  assert.equal(anchorOf("h000000"), "top_center");
  assert.equal(anchorOf("h000001"), "top_center");
  assert.equal(anchorOf("h000002"), "bottom_center", "the last four visible rows open the card upward");
  assert.equal(anchorOf("h000005"), "bottom_center");
});

// The dot and the header count come from one set: the shown commits no remote has.
const cellOf = (found, short) => children(nodeOf, found.find((entry) => entry.node.id === `scm-graph-${short}`).node)[0];
// The dot is the cell's last child; a hollow one is drawn with a border.
const dotOf = (found, short) => children(nodeOf, cellOf(found, short)).at(-1);
const hollow = (found, short) => dotOf(found, short).calls.some(([prop]) => prop === "border_1");
const titled = (found, short) => cellOf(found, short).calls.some(([prop]) => prop === "tooltip");

test("an empty dot means no remote has the commit, a filled one means it does", () => {
  const { part, cx } = panel();
  part.root = "/repo";
  part.commits = commits;

  // Unknown: no fetched remote to compare against, so everything is filled.
  part.local = null;
  let found = walk(nodeOf, part.render(cx));
  assert.ok(!hollow(found, "aaa111") && !hollow(found, "bbb222"), "nothing is claimed");
  assert.ok(!titled(found, "aaa111") && !titled(found, "bbb222"));
  assert.ok(!found.some((entry) => entry.node.id === "scm-graph-unpushed"), "no count without a remote");

  // Everything pushed: filled dots, including HEAD, and nothing to count.
  part.local = new Set();
  found = walk(nodeOf, part.render(cx));
  assert.ok(!hollow(found, "aaa111") && !hollow(found, "bbb222"));
  assert.ok(!found.some((entry) => entry.node.id === "scm-graph-unpushed"), "nothing local, no count");

  // Two local commits: both dots empty, and the header says how many.
  part.local = new Set(commits.map((c) => c.hash));
  found = walk(nodeOf, part.render(cx));
  assert.ok(hollow(found, "aaa111") && hollow(found, "bbb222"));
  assert.ok(titled(found, "aaa111"), "an empty dot explains itself on hover");
  assert.deepEqual(cellOf(found, "aaa111").calls.find(([prop]) => prop === "tooltip")[1], ["Not pushed to remote"]);
  const count = found.find((entry) => entry.node.id === "scm-graph-unpushed").node;
  assert.equal(count.children[0], "↑2");
  assert.ok(count.calls.some(([prop, args]) => prop === "tooltip" && args[0] === "2 not pushed"));

  // One of each: the empty dot is the local commit, not the newest row.
  part.local = new Set([commits[0].hash]);
  found = walk(nodeOf, part.render(cx));
  assert.ok(hollow(found, "aaa111") && !hollow(found, "bbb222"));
  assert.ok(titled(found, "aaa111") && !titled(found, "bbb222"));
  assert.equal(found.find((entry) => entry.node.id === "scm-graph-unpushed").node.children[0], "↑1");
});

test("a collapsed or stale section hides the count, and local history past the window reads with a plus", () => {
  const { part, cx } = panel();
  part.root = "/repo";
  part.commits = commits;
  part.local = new Set([...commits.map((c) => c.hash), "outside-the-window"]);
  let found = walk(nodeOf, part.render(cx));
  assert.equal(found.find((entry) => entry.node.id === "scm-graph-unpushed").node.children[0], "↑2+");
  assert.ok(found.find((entry) => entry.node.id === "scm-graph-unpushed").node
    .calls.some(([prop, args]) => prop === "tooltip" && args[0] === "2+ not pushed"), "the tooltip says what the label says");

  // Collapsed: the rows are not refreshed on ref events, so the count waits with them.
  part.graphOpen = false;
  found = walk(nodeOf, part.render(cx));
  assert.ok(!found.some((entry) => entry.node.id === "scm-graph-unpushed"), "no count while collapsed");

  // Open but waiting on a refresh: same reason.
  part.graphOpen = true;
  part.graphNeedsRefresh = true;
  found = walk(nodeOf, part.render(cx));
  assert.ok(!found.some((entry) => entry.node.id === "scm-graph-unpushed"), "no stale count");
});

test("only the marker changing repaints, and a failed marker read is silence, not a panel error", async () => {
  const { part, cx } = panel();
  part.root = "/repo";
  part.commits = commits;
  part.local = null;
  const before = part.viewSnapshot();
  part.local = new Set([commits[0].hash]);
  assert.notEqual(part.viewSnapshot(), before);
  // Local history growing past the window turns ↑2 into ↑2+ without a new row.
  const all = new Set(commits.map((c) => c.hash));
  part.local = all;
  const two = part.viewSnapshot();
  part.local = new Set([...all, "outside"]);
  assert.notEqual(part.viewSnapshot(), two);

  // A log that fails is the section's error; a marker that fails is nothing.
  hostState.exec = async (_cmd, args) => {
    if (args.includes("log")) return { code: 128, stdout: "", stderr: "fatal: not a git repository" };
    if (args.includes("--remotes")) throw new Error("ssh: connection refused");
    return { code: 0, stdout: "abc1234\n", stderr: "" };
  };
  part.local = null;
  const { log, err, local } = await part.loadGraph("/repo-marker", null);
  assert.deepEqual(log, []);
  assert.match(err, /not a git repository/);
  assert.equal(local, null);
  hostState.exec = async () => ({ code: 0, stdout: "", stderr: "" });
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
      return { code: 0, stdout: `aaa1110\x1faaa111\x1f\x1fAda\x1fada@example.com\x1f2026-01-02T03:04:05+02:00\x1fAda\x1f1m ago\x1fHEAD -> ${currentBranch}\x1fcommit on ${currentBranch}\x1e`, stderr: "" };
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
      return { code: 0, stdout: "bbb2220\x1fbbb222\x1f\x1fAda\x1fada@example.com\x1f2026-01-02T03:04:05+02:00\x1fAda\x1f1m ago\x1fHEAD -> main\x1flocal commit\x1e", stderr: "" };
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

test("optimistic stage/unstage updates UI synchronously, serializes clicks, and skips git log/aheadBehind", async (t) => {
  const prevMachine = activeSpace.machine;
  const prevFolder = activeSpace.folder;
  const prevExec = hostState.exec;
  const prevWatch = hostState.watchFolder;
  t.after(() => {
    activeSpace.machine = prevMachine;
    activeSpace.folder = prevFolder;
    hostState.exec = prevExec;
    hostState.watchFolder = prevWatch;
  });

  activeSpace.machine = "ssh-opt";
  activeSpace.folder = "/opt-repo";
  hostState.watchFolder = async () => [];

  const gates = [];
  const calls = [];
  let statusPayload = " M a.txt\0?? b.txt\0";
  hostState.exec = (_cmd, args) => {
    calls.push(args);
    if (args.includes("--show-toplevel")) return Promise.resolve({ code: 0, stdout: "/opt-repo/.git\n/opt-repo\n", stderr: "" });
    if (args.includes("add") || args.includes("restore")) {
      return new Promise((resolve) => gates.push({ args, resolve }));
    }
    if (args.includes("status")) return Promise.resolve({ code: 0, stdout: statusPayload, stderr: "" });
    if (args.includes("rev-parse") && args.includes("HEAD")) return Promise.resolve({ code: 0, stdout: "abc\n", stderr: "" });
    if (args.includes("log")) return Promise.resolve({ code: 0, stdout: "aaaaaa1\x1faaaaaa1\x1f\x1fAda\x1fada@example.com\x1f2026-01-02T03:04:05+02:00\x1fAda\x1f1m\x1fHEAD -> main\x1finit\x1e", stderr: "" });
    return Promise.resolve({ code: 0, stdout: "", stderr: "" });
  };

  const cx = context();
  const part = new Scm();
  part.init({}, cx);
  await flush();

  const initialLogs = calls.filter((a) => a.includes("log")).length;
  const initialAb = calls.filter((a) => a.includes("@{u}")).length;
  const initialStatus = calls.filter((a) => a.includes("status")).length;

  // Stage a.txt and unstage/stage b.txt rapidly before git add resolves.
  part.stageEntry({ path: "a.txt", status: "M" }, cx);
  assert.deepEqual(part.staged.map((e) => e.path), ["a.txt"], "a.txt moved synchronously to staged");
  assert.deepEqual(part.unstaged, [], "a.txt removed synchronously from unstaged");

  part.stageEntry({ path: "b.txt", status: "?" }, cx);
  assert.deepEqual(part.staged.map((e) => e.path), ["a.txt", "b.txt"]);
  assert.deepEqual(part.untracked, []);
  assert.equal(gates.length, 1, "second mutation waits in FIFO queue while first runs");

  // Unstage a.txt while b.txt is still queued.
  part.unstageEntry({ path: "a.txt", status: "M" }, cx);
  assert.deepEqual(part.staged.map((e) => e.path), ["b.txt"]);
  assert.deepEqual(part.unstaged.map((e) => e.path), ["a.txt"]);
  assert.equal(gates.length, 1);

  statusPayload = "A  b.txt\0 M a.txt\0";
  gates.shift().resolve({ code: 0, stdout: "", stderr: "" });
  await flush();
  assert.equal(gates.length, 1, "second queued mutation starts after first finishes");
  gates.shift().resolve({ code: 0, stdout: "", stderr: "" });
  await flush();
  assert.equal(gates.length, 1, "third queued mutation starts after second finishes");
  gates.shift().resolve({ code: 0, stdout: "", stderr: "" });
  await flush();

  assert.equal(calls.filter((a) => a.includes("status")).length, initialStatus + 1, "one trailing reconciliation status");
  assert.equal(calls.filter((a) => a.includes("log")).length, initialLogs, "stage/unstage never re-runs git log");
  assert.equal(calls.filter((a) => a.includes("@{u}")).length, initialAb, "stage/unstage never re-runs aheadBehind");
  part.close();
});

test("failed stage reconciles back to actual Git state and shows part.note", async (t) => {
  const prevMachine = activeSpace.machine;
  const prevFolder = activeSpace.folder;
  const prevExec = hostState.exec;
  t.after(() => {
    activeSpace.machine = prevMachine;
    activeSpace.folder = prevFolder;
    hostState.exec = prevExec;
  });

  activeSpace.machine = "ssh-fail";
  activeSpace.folder = "/fail-repo";
  hostState.exec = async (_cmd, args) => {
    if (args.includes("--show-toplevel")) return { code: 0, stdout: "/fail-repo/.git\n/fail-repo\n", stderr: "" };
    if (args.includes("add")) return { code: 1, stdout: "", stderr: "index.lock exists" };
    if (args.includes("status")) return { code: 0, stdout: " M a.txt\0", stderr: "" };
    if (args.includes("HEAD")) return { code: 0, stdout: "abc\n", stderr: "" };
    return { code: 0, stdout: "", stderr: "" };
  };

  const cx = context();
  const part = new Scm();
  part.init({}, cx);
  await flush();
  part.stageEntry({ path: "a.txt", status: "M" }, cx);
  assert.equal(part.staged.length, 1, "optimistically moved");
  await flush();
  assert.match(part.note, /index\.lock exists/);
  assert.deepEqual(part.staged, [], "reconciled back to real Git state");
  assert.deepEqual(part.unstaged.map((e) => e.path), ["a.txt"]);
  part.close();
});

test("watch filter skips git log for .git/index and worktrees/<name>/index while preserving .git/HEAD and bare /.git", async (t) => {
  const { classifyWatchBatch } = await import("../mods/herdr-ade/parts/scm.js");
  assert.deepEqual(classifyWatchBatch(["/repo/.git/index"]), { refs: false, indexOnly: true });
  assert.deepEqual(classifyWatchBatch(["C:\\repo\\.git\\worktrees\\feat\\index.lock"]), { refs: false, indexOnly: true });
  assert.deepEqual(classifyWatchBatch(["/repo/.git/objects/ab/1234"]), { refs: false, indexOnly: true });
  assert.deepEqual(classifyWatchBatch(["/repo/.git/HEAD"]), { refs: true, indexOnly: false });
  assert.deepEqual(classifyWatchBatch(["/repo/.git"]), { refs: true, indexOnly: false });
  assert.deepEqual(classifyWatchBatch(["/repo/src/app.js"]), { refs: false, indexOnly: false });
});

test("collapsed graph skips git log until expanded, hidden tab skips poll, and rejected watchFolder backs off", async (t) => {
  const prevMachine = activeSpace.machine;
  const prevFolder = activeSpace.folder;
  const prevExec = hostState.exec;
  const prevWatch = hostState.watchFolder;
  const prevLayout = layoutTree;
  t.after(() => {
    activeSpace.machine = prevMachine;
    activeSpace.folder = prevFolder;
    hostState.exec = prevExec;
    hostState.watchFolder = prevWatch;
    layoutTree = prevLayout;
  });

  activeSpace.machine = null;
  activeSpace.folder = "/vis-repo";
  let logCalls = 0, statusCalls = 0, watchCalls = 0;
  const timers = [];
  hostState.watchFolder = async () => { watchCalls++; throw new Error("too many inotify watches"); };
  hostState.exec = async (_cmd, args) => {
    if (args.includes("--show-toplevel")) return { code: 0, stdout: "/vis-repo/.git\n/vis-repo\n", stderr: "" };
    if (args.includes("status")) { statusCalls++; return { code: 0, stdout: "", stderr: "" }; }
    if (args.includes("log")) { logCalls++; return { code: 0, stdout: "", stderr: "" }; }
    return { code: 0, stdout: "", stderr: "" };
  };

  const cx = context();
  cx.timer = {
    after: (ms, fn) => { const h = { ms, fn, cancelled: false, cancel() { this.cancelled = true; } }; timers.push(h); return h; },
    every: () => ({ cancel() {} }),
  };

  // Start hidden on Files tab with collapsed graph.
  layoutTree = { id: "root", children: [{ id: "panel", hidden: false, children: [{ id: "panel-body", active: "files" }] }] };
  const part = new Scm();
  part.init({}, cx);
  part.graphOpen = false;
  part.graphNeedsRefresh = true;
  await flush();
  assert.equal(statusCalls, 0, "hidden scm skips initial scan");

  // Poll tick while hidden is skipped.
  const pollTimer = timers.find((entry) => entry.ms === 10_000);
  pollTimer.fn(cx);
  await flush();
  assert.equal(statusCalls, 0, "hidden scm skips poll()");
  assert.equal(part.needsRefreshOnShow, true);

  // Switch stack to scm: render() refreshes immediately, still skipping git log while collapsed, and backs off rejected watchFolder.
  layoutTree = { id: "root", children: [{ id: "panel", hidden: false, children: [{ id: "panel-body", active: "scm" }] }] };
  part.render(cx);
  await flush();
  assert.equal(statusCalls, 1, "showing scm triggers refresh");
  assert.equal(logCalls, 0, "collapsed graph skips git log");
  assert.equal(watchCalls, 1, "watchFolder attempted once");

  // Second poll does not retry rejected watchFolder.
  part.refresh(cx);
  await flush();
  assert.equal(watchCalls, 1, "watchFailed backs off instead of retrying every poll");

  // Expanding graph loads git log on demand.
  part.toggleGraph(cx);
  await flush();
  assert.equal(logCalls, 1, "expanding graph fetches commit log");
  part.close();
});

test("Scm refresh() vs act() generation guard prevents stale overwrites and hidden render skips refresh", async () => {
  let statusDeferred = null;
  let statusCalls = 0;
  let actCount = 0;
  layoutTree = { id: "root", children: [{ id: "panel", hidden: false, children: [{ id: "panel-body", active: "scm" }] }] };
  activeSpace.folder = "/race-repo";
  activeSpace.tabs = [{ id: "t1" }];
  hostState.panes = [{ pane: "p1", tab: "t1", cwd: "/race-repo", branch: "main", terminal: "local/t1", status: "idle", program: { shell: true } }];
  hostState.watchFolder = async () => new Promise(() => {});
  hostState.exec = async (_cmd, args) => {
    if (args.includes("--show-toplevel")) return { code: 0, stdout: "/race-repo/.git\n/race-repo\n", stderr: "" };
    if (args.includes("status")) {
      statusCalls++;
      if (statusCalls === 1) {
        return new Promise((resolve) => { statusDeferred = resolve; });
      }
      return { code: 0, stdout: "", stderr: "" };
    }
    return { code: 0, stdout: "", stderr: "" };
  };

  const cx = context();
  const part = new Scm();
  part.init({}, cx);
  await flush();
  assert.equal(part.loading, true);
  assert.ok(statusDeferred, "first refresh is in flight");

  // Trigger act() while refresh #1 is still in flight; double-triggering while busy is ignored.
  let resolveWork;
  part.act(cx, async () => {
    actCount++;
    await new Promise((resolve) => { resolveWork = resolve; });
  });
  part.act(cx, async () => { actCount++; });
  assert.equal(actCount, 1, "act() ignores overlapping invocation while busy");

  // Stale refresh #1 resolves while act() is running / after act() finishes -> must NOT overwrite UI!
  resolveWork();
  await flush();
  statusDeferred({ code: 0, stdout: "M  stale.js\0", stderr: "" });
  await flush();
  assert.deepEqual(part.staged, [], "stale refresh #1 does not overwrite post-action empty staged list");

  // Hidden render on context switch does not trigger refresh() or detectExternalChanges().
  const beforeCalls = statusCalls;
  layoutTree = { id: "root", children: [{ id: "panel", hidden: false, children: [{ id: "panel-body", active: "files" }] }] };
  activeSpace.folder = "/other-hidden-repo";
  hostState.panes = [{ pane: "p1", tab: "t1", cwd: "/other-hidden-repo", branch: "main", terminal: "local/t1", status: "idle", program: { shell: true } }];
  part.render(cx);
  await flush();
  assert.equal(statusCalls, beforeCalls, "hidden Scm.render() skips refresh on context switch");
  assert.equal(part.needsRefreshOnShow, true);
  layoutTree = {};
  part.close();
});

test("the error strip scrolls under a cap and its clear button drops part.note", () => {
  const { part, cx } = panel();
  part.note = "Sync failed: hint: You have divergent branches";
  const found = walk(nodeOf, part.render(cx));

  const text = found.filter((entry) => entry.node.id === "scm-note");
  assert.equal(text.length, 1, "one message block");
  assert.ok(text[0].node.calls.some(([method]) => method === "overflow_y_scroll"), "long hints scroll");
  assert.ok(text[0].node.calls.some(([method, args]) => method === "max_h" && args[0] === 120), "under the cap");

  const button = found.filter((entry) => entry.node.id === "scm-note-clear");
  assert.equal(button.length, 1, "one clear button");
  button[0].node.onClick({}, cx);

  assert.equal(part.note, null, "cleared");
  const after = walk(nodeOf, part.render(cx)).filter((entry) => entry.node.id === "scm-note");
  assert.equal(after.length, 0, "strip gone");
  part.close();
});
