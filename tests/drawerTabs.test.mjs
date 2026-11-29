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
  for (const id of ["drawer-tabs", "drawer-tab-files", "drawer-tab-scm", "drawer-tab-search", "drawer-close"]) {
    assert.ok(ids.includes(id), `missing ${id}`);
  }
  assert.equal(found.find((entry) => entry.node.id === "drawer-tab-scm").node.bg, "#000", "active tab highlighted");
  assert.equal(found.find((entry) => entry.node.id === "drawer-tab-files").node.bg, "#111");

  found.find((entry) => entry.node.id === "drawer-tab-files").node.onClick({}, cx);
  found.find((entry) => entry.node.id === "drawer-tab-search").node.onClick({}, cx);
  found.find((entry) => entry.node.id === "drawer-close").node.onClick({}, cx);
  assert.deepEqual(runCalls, [
    ["layout.show", { id: "panel" }],
    ["layout.select", { stack: "panel-body", child: "files" }],
    ["layout.show", { id: "panel" }],
    ["layout.select", { stack: "panel-body", child: "search" }],
    ["layout.hide", { id: "panel" }],
  ]);
});
