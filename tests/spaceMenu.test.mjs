// The space menu is a popup: opening it must leave nothing else of this mod's own on
// screen. The host only dismisses a popup on a press beside it, and a right-click lands
// on the row that opened the menu, so the hover card and the live-ports popup would
// otherwise stay up — including under the Project settings dialog the menu opens.
import assert from "node:assert/strict";
import { test } from "node:test";

const { context } = await import("./panelHarness.mjs");
const sharedMap = {};
const overlays = { opened: [], closed: [] };
const { Spaces } = await import("./panelHarness.mjs").then((h) => h.loadPanel("../mods/better-sidebar/views/spaces.js", {
  shared: (key) => sharedMap[key],
  setShared: (key, value) => { sharedMap[key] = value; return null; },
  openOverlay: (spec) => { overlays.opened.push(spec); return `ov-${overlays.opened.length}`; },
  closeOverlay: (id) => { overlays.closed.push(id); return null; },
  spaces: () => [],
  panes: () => [],
  machines: () => [],
}));

/** The row's `this`, without running init: only what `menu()` touches. */
function menu(w) {
  const part = Object.create(Spaces.prototype);
  part.card = { id: "card-1", space: "w0" };
  Spaces.prototype.menu.call(part, w);
  return part;
}

test("the space menu closes the hover card and the ports popup first", () => {
  overlays.closed.length = 0;
  overlays.opened.length = 0;
  sharedMap["live-ports.popup"] = { id: "ports-7" };
  const part = menu({ id: "w1" });

  assert.deepEqual(overlays.closed, ["card-1", "ports-7"], "the card, then the ports popup");
  assert.equal(sharedMap["live-ports.popup"], null, "the button forgets the closed popup");
  assert.equal(part.card, null);
  assert.equal(overlays.opened.length, 1);
  assert.equal(overlays.opened[0].mod, "my-menu");
  assert.deepEqual(overlays.opened[0].props, { tab: "space", target: { id: "w1" } });
});

test("a menu opened with no card and no ports popup closes nothing else", () => {
  overlays.closed.length = 0;
  overlays.opened.length = 0;
  sharedMap["live-ports.popup"] = { closedAt: 1 };
  const part = Object.create(Spaces.prototype);
  part.card = null;
  Spaces.prototype.menu.call(part, { id: "w1" });
  assert.deepEqual(overlays.closed, [], "a closed popup is not closed twice");
  assert.equal(overlays.opened.length, 1);
});
