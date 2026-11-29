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

test("the panel puts its four parts side by side, not inside each other", () => {
  const { part, cx } = panel();
  const root = nodeOf(part.render(cx));
  assert.equal(root.id, "scm");
  assert.deepEqual(children(nodeOf, root).map((child) => child.tag), ["div", "div", "div", "div"]);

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
