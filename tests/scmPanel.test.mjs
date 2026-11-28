// The Source Control panel's shape, without a window.
import assert from "node:assert/strict";
import { test } from "node:test";

const { Scm, nodeOf } = await import("./panelHarness.mjs").then((h) => h.loadPanel("../mods/herdr-ade/parts/scm.js"));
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
  // A conflict row offers neither staging nor discarding, only its diff.
  assert.ok(ids.includes("scm-diff-conflict:merge.txt"));
  assert.ok(!ids.some((id) => id.includes("conflict:merge.txt") && (id.startsWith("scm-stage-") || id.startsWith("scm-unstage-"))));
});
