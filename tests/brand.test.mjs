// The sidebar's top strip: the Herdr mark, the picker and the hide-sidebar
// toggle. It replaces the stock `workspace-chrome` brand block, so the toggle
// must stay the same control as the right panel's and must hide the sidebar
// with one command.
import assert from "node:assert/strict";
import { test } from "node:test";

const harness = await import("./panelHarness.mjs");
let runCalls = [];
const { Brand, nodeOf } = await harness.loadPanel("../mods/herdr-ade/parts/brand.js", {
  run: (name, args) => { runCalls.push([name, args]); return null; },
});
const { context, walk } = harness;

const render = () => {
  runCalls = [];
  const cx = context();
  const found = walk(nodeOf, new Brand().render(cx));
  const byId = (id) => found.find((entry) => entry.node.id === id)?.node;
  const callOf = (node, prop) => node?.calls.find(([name]) => name === prop)?.[1];
  return { cx, found, byId, callOf };
};

test("the brand strip shows the mark, the picker and the sidebar toggle", () => {
  const { byId } = render();
  for (const id of ["brand", "brand-search", "brand-sidebar-toggle"]) {
    assert.ok(byId(id), `missing ${id}`);
  }
});

test("both buttons draw a 16 px glyph and carry a tooltip and a label", () => {
  const { byId, callOf } = render();
  for (const id of ["brand-search", "brand-sidebar-toggle"]) {
    const node = byId(id);
    assert.equal(callOf(node, "size")?.[0], 26, `${id} keeps the shared 26 px hit box`);
    assert.equal(callOf(node, "tooltip")?.[0], callOf(node, "accessibility_label")?.[0], `${id} names itself twice`);
    assert.ok(callOf(node, "hover"), `${id} hovers`);
  }
  // The glyph itself is the child svg, drawn at the header size.
  for (const id of ["brand-search", "brand-sidebar-toggle"]) {
    const glyph = byId(id).children[0];
    assert.equal(nodeOf(glyph).tag, "svg");
    assert.equal(nodeOf(glyph).calls.find(([name]) => name === "size")?.[1]?.[0], 16);
  }
});

test("the search button opens the picker and the toggle hides the sidebar", () => {
  const { cx, byId } = render();
  byId("brand-search").onClick({}, cx);
  byId("brand-sidebar-toggle").onClick({}, cx);
  assert.deepEqual(runCalls, [
    ["mod.open", { name: "picker" }],
    ["layout.toggle", { id: "sidebar" }],
  ]);
});
