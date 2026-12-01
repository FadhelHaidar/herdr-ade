// The ports button toggles its popup: a press opens it, the next press closes it.
// A popup also closes itself (Esc, a press beside it), so the press that dismissed it
// must not put it back — and the button must forget a popup the host closed.
import assert from "node:assert/strict";
import { test } from "node:test";
import { loadPanel, context, walk } from "./panelHarness.mjs";

const KEY = "live-ports.popup";
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function button(seed) {
  const store = {};
  const calls = [];
  const { default: LivePorts, nodeOf } = await loadPanel("../mods/live-ports/main.js", {
    shared: (k) => store[k],
    setShared: (k, v) => { store[k] = v; },
    openOverlay: (spec) => { calls.push({ open: spec }); return `ov${calls.length}`; },
    closeOverlay: (id) => { calls.push({ close: id }); },
  });
  const panel = new LivePorts();
  panel.init({}, context());
  // The button forgets the last session's popup when it starts, so seed it after init.
  if (seed !== undefined) store[KEY] = seed;
  const hit = walk(nodeOf, panel.render(context())).find(({ node }) => node.id === "ports-button");
  assert.ok(hit, "the status bar draws a ports-button");
  const node = hit.node;
  // The press handler the button installed, the way the other tests read one back.
  const onDown = node.calls.find(([name, args]) => name === "on_mouse_down" && args[0] === "left")[1].at(-1);
  return {
    store,
    calls,
    down: () => onDown({ bounds: { x: 900, y: 700, width: 32, height: 20 } }),
    press: () => node.onClick(),
    set: (value) => { store[KEY] = value; },
  };
}

test("a press opens the popup and remembers it", async () => {
  const { store, calls, down, press } = await button();
  down();
  press();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].open.kind, "popup");
  assert.equal(store[KEY].id, "ov1");
});

test("a press while the popup is open closes it instead of opening a second one", async () => {
  const { store, calls, down, press } = await button({ id: "ov9" });
  down();
  press();
  assert.deepEqual(calls, [{ close: "ov9" }]);
  assert.equal(store[KEY], null);
});

test("the press that dismissed the popup does not reopen it", async () => {
  const { calls, down, press, set } = await button();
  down();
  // The host closes the dismissed popup during that same press.
  set({ closedAt: Date.now() });
  press();
  assert.deepEqual(calls, []);
});

test("a click held long still does not reopen the popup it dismissed", async () => {
  const { calls, down, press, set } = await button();
  down();
  set({ closedAt: Date.now() });
  await wait(450);
  press();
  assert.deepEqual(calls, []);
});

test("a slow click still closes an open popup", async () => {
  const { store, calls, down, press } = await button({ id: "ov3" });
  down();
  await wait(450);
  press();
  assert.deepEqual(calls, [{ close: "ov3" }]);
  assert.equal(store[KEY], null);
});

test("a popup closed by something else opens again on the next press", async () => {
  const { calls, down, press, set } = await button();
  down();
  set({ closedAt: Date.now() - 5000 });
  press();
  assert.equal(calls.length, 1);
  assert.ok(calls[0].open);
});

test("the popup forgets itself when the host closes it", async () => {
  let wrote = null;
  const { default: LivePorts } = await loadPanel("../mods/live-ports/main.js?popup=close", {
    props: () => ({ view: "popup", overlay: "ov5" }),
    setShared: (k, v) => { wrote = [k, v]; },
  });
  const panel = new LivePorts();
  panel.init({}, context());
  panel.close(context());
  assert.equal(wrote[0], KEY);
  assert.ok(wrote[1].closedAt > 0);
});

test("the button's own copy leaves the popup flag alone when it closes", async () => {
  let wrote = 0;
  const { default: LivePorts } = await loadPanel("../mods/live-ports/main.js?button=close", {
    setShared: () => { wrote++; },
  });
  const panel = new LivePorts();
  panel.init({}, context());
  assert.equal(wrote, 1, "init forgets the last session's popup");
  panel.close(context());
  assert.equal(wrote, 1, "closing the button copy writes nothing");
});
