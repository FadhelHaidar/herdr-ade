// The right panel's open/closed state belongs to the window, not to the space.
// Switching spaces used to restore a space's remembered choice, so a space that
// was recorded while the panel was closed hid a panel the user had just opened.
import assert from "node:assert/strict";
import { test } from "node:test";

const { loadPanel } = await import("./panelHarness.mjs");
const { default: Tabs } = await loadPanel("../mods/my-tabs/main.js");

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
