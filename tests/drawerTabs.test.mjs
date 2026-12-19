// Right-panel mode switcher: Files, Source Control, and Search inside `Drawer`.
import assert from "node:assert/strict";
import { test } from "node:test";

const harness = await import("./panelHarness.mjs");
let layoutTree = {};
const { DrawerTabs, nodeOf } = await harness.loadPanel("../mods/herdr-ade/parts/drawerTabs.js", {
  layout: () => layoutTree,
});
const { context, walk } = harness;

test("DrawerTabs switches between Files, Source Control, and Search in the right panel", () => {
  const selected = [];
  let active = "scm";
  layoutTree = { id: "root", children: [{ id: "panel", hidden: false, children: [{ id: "drawer" }] }] };
  const cx = context();
  const tabs = new DrawerTabs();
  tabs.init({ activeTab: () => active, onSelect: (id) => { selected.push(id); active = id; } }, cx);
  const found = walk(nodeOf, tabs.render(cx));
  const ids = found.map((entry) => entry.node.id).filter(Boolean);
  for (const id of ["drawer-tabs", "drawer-tab-files", "drawer-tab-scm", "drawer-tab-search"]) {
    assert.ok(ids.includes(id), `missing ${id}`);
  }
  const borderOf = (id) => found.find((entry) => entry.node.id === id).node.calls.find(([prop]) => prop === "border_color")?.[1]?.[0];
  assert.equal(borderOf("drawer-tab-scm"), "#08f", "active tab underlined in the accent");
  assert.equal(borderOf("drawer-tab-files"), "#00000000");
  for (const id of ["drawer-tab-files", "drawer-tab-scm", "drawer-tab-search"]) {
    assert.equal(found.find((entry) => entry.node.id === id).node.bg, null, `${id} has no pill fill`);
  }

  found.find((entry) => entry.node.id === "drawer-tab-files").node.onClick({}, cx);
  found.find((entry) => entry.node.id === "drawer-tab-search").node.onClick({}, cx);
  assert.deepEqual(selected, ["files", "search"]);
  assert.ok(!ids.includes("drawer-close"), "no close button: the layout toggle hides the panel");
});

test("a squeezed panel keeps the icons and drops the labels", () => {
  const cx = context();
  const labels = (px) => {
    layoutTree = {
      id: "root",
      children: [{ id: "panel", hidden: false, size: { px }, children: [{ id: "drawer" }] }],
    };
    const tabs = new DrawerTabs();
    tabs.init({ activeTab: () => "files", onSelect: () => {} }, cx);
    const found = walk(nodeOf, tabs.render(cx));
    return found.find((entry) => entry.node.id === "drawer-tab-files").node.children.length;
  };
  assert.equal(labels(368), 2, "icon and label at the default width");
  assert.equal(labels(250), 2, "the label still fits at the threshold");
  assert.equal(labels(220), 1, "icons only when squeezed to the layout minimum");
});

test("a mouse press switches the mode at once; the click does not repeat it", () => {
  const selected = [];
  layoutTree = { id: "root", children: [{ id: "panel", hidden: false, children: [{ id: "drawer" }] }] };
  const cx = context();
  const tabs = new DrawerTabs();
  tabs.init({ activeTab: () => "scm", onSelect: (id) => { selected.push(id); } }, cx);
  const found = walk(nodeOf, tabs.render(cx));
  const node = found.find((entry) => entry.node.id === "drawer-tab-files").node;
  const down = node.calls.find(([prop, args]) => prop === "on_mouse_down" && args[0] === "left")[1][1];
  down({}, cx);
  assert.deepEqual(selected, ["files"], "press switches immediately, like a shortcut");
  node.onClick({}, cx);
  assert.equal(selected.length, 1, "the follow-up click must not select a second time");
});

