// Right-panel mode switcher: Files, Source Control, and Search in `panel-body`.
import assert from "node:assert/strict";
import { test } from "node:test";

const harness = await import("./panelHarness.mjs");
let runCalls = [], layoutTree = {};
const { DrawerTabs, nodeOf } = await harness.loadPanel("../mods/herdr-ade/parts/drawerTabs.js", {
  run: (name, args) => { runCalls.push([name, args]); return null; },
  layout: () => layoutTree,
});
const { context, walk } = harness;

test("DrawerTabs switches between Files, Source Control, and Search in the right panel", () => {
  runCalls = [];
  layoutTree = {
    id: "root",
    children: [{ id: "panel", hidden: false, children: [{ id: "panel-body", active: "scm" }] }],
  };
  const cx = context();
  const tabs = new DrawerTabs();
  tabs.init({}, cx);
  const found = walk(nodeOf, tabs.render(cx));
  const ids = found.map((entry) => entry.node.id).filter(Boolean);
  for (const id of ["drawer-tabs", "drawer-tab-files", "drawer-tab-scm", "drawer-tab-search"]) {
    assert.ok(ids.includes(id), `missing ${id}`);
  }
  const borderOf = (id) => found.find((entry) => entry.node.id === id).node.calls.find(([prop]) => prop === "border_color")?.[1]?.[0];
  assert.equal(borderOf("drawer-tab-scm"), "#fff", "active tab underlined");
  assert.equal(borderOf("drawer-tab-files"), "#00000000");
  for (const id of ["drawer-tab-files", "drawer-tab-scm", "drawer-tab-search"]) {
    assert.equal(found.find((entry) => entry.node.id === id).node.bg, null, `${id} has no pill fill`);
  }

  found.find((entry) => entry.node.id === "drawer-tab-files").node.onClick({}, cx);
  found.find((entry) => entry.node.id === "drawer-tab-search").node.onClick({}, cx);
  assert.deepEqual(runCalls, [
    ["layout.show", { id: "panel" }],
    ["layout.select", { stack: "panel-body", child: "files" }],
    ["layout.show", { id: "panel" }],
    ["layout.select", { stack: "panel-body", child: "search" }],
  ]);
  assert.ok(!ids.includes("drawer-close"), "no close button: the layout toggle hides the panel");
});
