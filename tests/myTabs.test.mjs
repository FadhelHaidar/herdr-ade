// The right panel's open/closed state belongs to the window, not to the space.
// Switching spaces used to restore a space's remembered choice, so a space that
// was recorded while the panel was closed hid a panel the user had just opened.
import assert from "node:assert/strict";
import { test } from "node:test";

const { loadPanel } = await import("./panelHarness.mjs");
const { default: Tabs } = await loadPanel("../mods/ade-tabs/main.js");

// Herdr gives the mod a global localStorage; Node does not.
const store = new Map();
globalThis.localStorage = { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, String(value)), removeItem: (key) => store.delete(key) };

const body = { id: "panel-body", active: "files", children: [{ id: "files" }, { id: "scm" }, { id: "search" }] };
const enabled = ["files", "scm", "search"];
const live = [{ id: "a" }, { id: "b" }];

// Runs one render's worth of syncPanel and returns the commands it issued.
function enter(self, id, { hidden = false, active = "files" } = {}) {
  const calls = [];
  globalThis.__adePanelHost = { run: (name, args) => { calls.push([name, args]); return null; } };
  Tabs.prototype.syncPanel.call(self, { id }, { id: "panel", hidden }, { ...body, active }, enabled, live);
  return calls;
}

test("a space recorded while the panel was closed does not hide it", () => {
  const self = { panels: { b: null }, space: "a" };
  const calls = enter(self, "b");
  assert.deepEqual(calls, [], "switching spaces issues no layout command");
  assert.equal(self.panels.b, "files", "the open panel is what gets remembered");
});

test("a space that remembers another tab gets that tab, not a hidden panel", () => {
  const self = { panels: { b: "scm" }, space: "a" };
  const calls = enter(self, "b");
  assert.deepEqual(calls, [["layout.select", { stack: "panel-body", child: "scm" }]]);
  assert.equal(self.panels.b, "scm");
});

test("a hidden panel stays hidden and records no tab", () => {
  const self = { panels: {}, space: "a" };
  const calls = enter(self, "b", { hidden: true });
  assert.deepEqual(calls, []);
  assert.equal(self.panels.b, undefined);
});

test("a stale tab id cannot bring the panel back", () => {
  const self = { panels: { b: "changes" }, space: "a" };
  const calls = enter(self, "b");
  assert.deepEqual(calls, [], "changes is not a child of panel-body");
  assert.equal(self.panels.b, "files");
});

const { context, walk } = await import("./panelHarness.mjs");
const { nodeOf } = await loadPanel("../mods/ade-tabs/main.js");

// Press-to-select: a click must switch on mouse-down (like a shortcut), not on release.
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
        { id: "panel", hidden: true, children: [{ id: "panel-body", active: "files", children: [{ id: "files" }, { id: "scm" }, { id: "search" }] }] },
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
