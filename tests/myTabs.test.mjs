// Press-to-select: a click must switch on mouse-down (like a shortcut), not on release.
import assert from "node:assert/strict";
import { test } from "node:test";

const { loadPanel, context, walk } = await import("./panelHarness.mjs");
const { default: Tabs, nodeOf } = await loadPanel("../mods/ade-tabs/main.js");

function pressHarness() {
  const runCalls = [];
  globalThis.__adePanelHost = {
    run: (name, args) => { runCalls.push([name, args]); return null; },
    spaces: () => [{ id: "a", active: true, tabs: [
      { id: "t1", name: "one", active: false },
      { id: "t2", name: "two", active: true },
    ] }],
    panes: () => [],
    layout: () => ({
      id: "root",
      children: [
        { id: "sidebar", hidden: true },
        { id: "panel", hidden: true, children: [{ id: "drawer" }] },
      ],
    }),
  };
  return { runCalls };
}

function renderTabs() {
  const cx = context();
  const view = new Tabs();
  view.init({}, cx);
  const found = walk(nodeOf, view.render(cx));
  const tabNode = (id) => found.find((entry) => entry.node.id === `tab-${id}`).node;
  const handler = (node, prop) => node.calls.find(([name, args]) => name === prop && args[0] === "left")[1][1];
  return { cx, tabNode, handler };
}

test("a mouse press selects the tab at once; the release adds no second select", () => {
  const { runCalls } = pressHarness();
  const { cx, tabNode, handler } = renderTabs();
  handler(tabNode("t1"), "on_mouse_down")({ click_count: 1 }, cx);
  assert.deepEqual(runCalls, [["tab.select", { id: "t1" }]], "press switches immediately, like a shortcut");
  handler(tabNode("t1"), "on_mouse_up")({}, cx);
  assert.deepEqual(runCalls, [["tab.select", { id: "t1" }]], "the release must not select a second time");
});

test("pressing the active tab still selects it, so focus follows the click", () => {
  const { runCalls } = pressHarness();
  const { cx, tabNode, handler } = renderTabs();
  handler(tabNode("t2"), "on_mouse_down")({ click_count: 1 }, cx);
  assert.deepEqual(runCalls, [["tab.select", { id: "t2" }]]);
});

test("pressing one tab and releasing on another still reorders", () => {
  const { runCalls } = pressHarness();
  const { cx, tabNode, handler } = renderTabs();
  handler(tabNode("t1"), "on_mouse_down")({ click_count: 1 }, cx);
  handler(tabNode("t2"), "on_mouse_up")({}, cx);
  assert.deepEqual(runCalls, [
    ["tab.select", { id: "t1" }],
    ["tab.move", { id: "t1", index: 2 }],
  ]);
});

test("a release with no recorded press still selects, for presses that began outside", () => {
  const { runCalls } = pressHarness();
  const { cx, tabNode, handler } = renderTabs();
  handler(tabNode("t1"), "on_mouse_up")({}, cx);
  assert.deepEqual(runCalls, [["tab.select", { id: "t1" }]]);
});
