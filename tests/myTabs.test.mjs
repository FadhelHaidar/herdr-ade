import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const { loadPanel, context, walk } = await import("./panelHarness.mjs");
const { default: Tabs, nodeOf, dropIndex } = await loadPanel("../mods/ade-tabs/main.js");

const ids = ["t1", "t2", "t3", "t4"];
const names = { t1: "one", t2: "two", t3: "three", t4: "four" };

function plainNode(value) {
  return Array.isArray(value?.calls) ? value : nodeOf(value);
}

function callOf(value, name, button) {
  const node = plainNode(value);
  if (!node) return undefined;
  if (name === "on_click") return node.onClick;
  return node.calls.find(([method, args]) => method === name && (button === undefined || args[0] === button))?.[1]?.at(-1);
}

function argsOf(value, name) {
  const node = plainNode(value);
  if (!node) return [];
  if (name === "bg") return node.bg == null ? [] : [[node.bg]];
  return node.calls.filter(([method]) => method === name).map(([, args]) => args);
}

function plainWalk(value, out = []) {
  const node = plainNode(value);
  if (!node) return out;
  out.push({ node });
  for (const child of node.children) plainWalk(child, out);
  return out;
}

function fixture(options = {}) {
  const zoom = options.zoom ?? 1;
  const space = {
    id: "s1",
    active: true,
    tabs: ids.map((id, index) => ({ id, name: names[id], named: true, active: index === 1, status: options.status?.[id] })),
  };
  const rawStrip = options.strip ?? { x: 100, y: 10, width: 500, height: 42 };
  const rawTabs = options.tabs ?? ids.map((id, index) => ({ id, x: 100 + index * 104, y: 17, width: 100, height: 28 }));
  const scale = (rect) => ({ x: rect.x * zoom, y: rect.y * zoom, width: rect.width * zoom, height: rect.height * zoom });
  const strip = scale(rawStrip);
  const rect = (id, content = false) => {
    const raw = rawTabs.find((tab) => tab.id === id);
    const result = scale({ x: raw.x + (content ? 10 : 0), y: raw.y, width: raw.width - (content ? 42 : 0), height: raw.height });
    return result;
  };
  const point = (x, y) => ({ x: x * zoom, y: y * zoom });
  const paneList = ids.map((id, index) => ({
    pane: `p${index + 1}`, tab: id, focused: index === 1, program: { name: names[id], icon: `icon-${id}.png`, tint: false },
  }));
  const editors = options.editors ?? {};
  const dirty = options.dirty ?? {};
  const diffTabs = options.diffTabs ?? {};
  const runs = [];
  const pending = [];
  let view;
  let notifications = 0;
  let stops = 0;
  const host = {
    spaces: () => [space],
    panes: () => paneList,
    layout: () => ({ id: "root", children: [{ id: "sidebar", hidden: false }, { id: "panel", hidden: true, children: [{ id: "drawer" }] }] }),
    window: () => ({ platform: "linux", active: true }),
    settings: () => ({ zoom, dark: true }),
    shared: (key) => ({ "herdr-ade.editors": editors, "herdr-ade.dirty": dirty, "herdr-ade.diffTabs": diffTabs })[key],
    run: (name, args) => {
      runs.push([name, args]);
      if (name === "tab.select") {
        for (const tab of space.tabs) tab.active = tab.id === args.id;
        for (const pane of paneList) pane.focused = pane.tab === args.id;
      } else if (name === "pane.focus") {
        view?.tabFocus.blur();
      } else if (name === "tab.move" && Number.isInteger(args?.index)) {
        const from = space.tabs.findIndex((tab) => tab.id === args.id);
        if (from >= 0) {
          const [tab] = space.tabs.splice(from, 1);
          space.tabs.splice(args.index - 1, 0, tab);
        }
      }
    },
  };
  if (options.theme) host.theme = () => options.theme;
  globalThis.__adePanelHost = host;
  const cx = context();
  cx.notify = () => { notifications++; };
  cx.stop_propagation = () => { stops++; };
  cx.timer = {
    after: (ms, fn) => {
      const entry = { ms, fn, cancelled: false };
      pending.push(entry);
      return { cancel() { entry.cancelled = true; }, is_done: () => false };
    },
    every: () => ({ cancel() {}, is_done: () => true }),
  };
  view = new Tabs();
  view.init({}, cx);
  let root;
  let nodes = new Map();
  const render = () => {
    root = view.render(cx);
    const found = walk(nodeOf, root);
    nodes = new Map(found.map((entry) => [entry.node.id, entry.node]).filter(([id]) => id));
    return root;
  };
  const node = (id) => nodes.get(id);
  const handler = (id, name, button) => callOf(node(id), name, button);
  const event = (id, x, y, content = false, pressedButton = "left") => {
    const bounds = rect(id, content);
    const position = point(x, y);
    return { position, local_position: { x: position.x - bounds.x, y: position.y - bounds.y }, bounds, pressed_button: pressedButton, click_count: 1 };
  };
  const stripEvent = (x, y, pressedButton = "left") => {
    const position = point(x, y);
    return { position, local_position: { x: position.x - strip.x, y: position.y - strip.y }, bounds: strip, pressed_button: pressedButton };
  };
  const measure = () => {
    render();
    for (const id of ids) {
      const raw = rawTabs.find((tab) => tab.id === id);
      callOf(node(`tab-select-${id}`), "on_mouse_move")(event(id, raw.x + 15, raw.y + 10, true, undefined), cx);
      callOf(node(`tab-${id}`), "on_mouse_move")(event(id, raw.x + 15, raw.y + 10, false, undefined), cx);
    }
    callOf(node("tab-strip"), "on_window_mouse_move")(stripEvent(rawStrip.x + 1, rawStrip.y + 1, undefined), cx);
  };
  const press = (id, clickCount = 1) => {
    const raw = rawTabs.find((tab) => tab.id === id);
    const e = event(id, raw.x + 20, raw.y + 10);
    e.click_count = clickCount;
    callOf(node(`tab-${id}`), "on_mouse_down", "left")(e, cx);
  };
  const move = (x, y, targetId = null, pressedButton = "left") => {
    callOf(node("tab-strip"), "on_window_mouse_move")(stripEvent(x, y, pressedButton), cx);
    if (targetId) callOf(node(`tab-${targetId}`), "on_mouse_move")(event(targetId, x, y, false, pressedButton), cx);
  };
  const flush = () => {
    while (pending.length) {
      const entry = pending.shift();
      if (!entry.cancelled) entry.fn(cx);
    }
  };
  const release = (targetId = null, x = 0, y = 0) => {
    callOf(root, "on_window_mouse_up", "left")({}, cx);
    if (targetId) callOf(node(`tab-${targetId}`), "on_mouse_up", "left")(event(targetId, x, y), cx);
    flush();
  };
  const drag = (fromId, targetId, before) => {
    measure();
    press(fromId);
    const raw = rawTabs.find((tab) => tab.id === targetId);
    const x = raw.x + raw.width * (before ? 0.25 : 0.75);
    const y = raw.y + raw.height / 2;
    move(x, y, targetId);
    release(targetId, x, y);
  };
  render();
  return {
    view, cx, space, rawTabs, rawStrip, rect, point, runs, pending, render, node, handler, measure, press, move, release, drag, flush,
    get root() { return root; },
    get notifications() { return notifications; },
    get stops() { return stops; },
    key: (key, modifiers = {}) => callOf(node("tab-scroll"), "on_key_down")({ key, modifiers }, cx),
    wheel: (delta) => callOf(root, "on_scroll_wheel")({ delta }, cx),
  };
}

const tabList = () => ids.map((id) => ({ id }));

test("dropIndex computes final one-based positions in both directions", () => {
  const shown = tabList();
  assert.equal(dropIndex(shown, "t1", "t3", true), 2);
  assert.equal(dropIndex(shown, "t1", "t3", false), 3);
  assert.equal(dropIndex(shown, "t4", "t2", true), 2);
  assert.equal(dropIndex(shown, "t4", "t2", false), 3);
  assert.equal(dropIndex(shown, "t2", "t1", true), 1);
  assert.equal(dropIndex(shown, "t2", "t4", false), 4);
});

test("dropIndex rejects source, missing, and unchanged destinations", () => {
  const shown = tabList();
  assert.equal(dropIndex(shown, "t1", "t1", true), null);
  assert.equal(dropIndex(shown, "t1", "missing", true), null);
  assert.equal(dropIndex(shown, "missing", "t2", true), null);
  assert.equal(dropIndex(shown, "t1", "t2", true), null);
  assert.equal(dropIndex(shown, "t2", "t1", false), null);
});

test("press selects immediately and release never selects twice or reorders without a drag", () => {
  const f = fixture();
  f.measure();
  f.press("t1");
  assert.deepEqual(f.runs, [["tab.select", { id: "t1" }]]);
  f.release("t2", 220, 27);
  assert.deepEqual(f.runs, [["tab.select", { id: "t1" }]]);
  f.release("t2", 220, 27);
  assert.deepEqual(f.runs.at(-1), ["tab.select", { id: "t2" }]);
});

test("four logical pixels activate a drag and double-click rename stays a click", () => {
  const f = fixture();
  f.measure();
  f.press("t1");
  f.move(123, 27, "t1");
  assert.equal(f.view.dragging, false);
  f.move(124, 27, "t1");
  assert.equal(f.view.dragging, true);
  f.render();
  assert.ok(f.node("tab-drag-ghost"));

  const double = fixture();
  double.measure();
  double.press("t1", 2);
  double.move(140, 27, "t1");
  assert.equal(double.view.dragging, false);
  assert.deepEqual(double.runs, [["tab.select", { id: "t1" }], ["tab.rename", { id: "t1" }]]);
  double.release("t2", 220, 27);
  assert.equal(double.runs.some(([name]) => name === "tab.move"), false);
});

test("before and after drops commit exact indices in both directions", () => {
  for (const [from, target, before, index] of [
    ["t1", "t3", true, 2], ["t1", "t3", false, 3],
    ["t4", "t2", true, 2], ["t4", "t2", false, 3],
  ]) {
    const f = fixture();
    f.drag(from, target, before);
    assert.deepEqual(f.runs.at(-1), ["tab.move", { id: from, index }], `${from} ${before ? "before" : "after"} ${target}`);
    assert.equal(f.runs.filter(([name]) => name === "tab.move").length, 1);
  }
});

test("outer edges and unchanged adjacent drops follow the no-op rule", () => {
  for (const [from, target, before, index] of [["t2", "t1", true, 1], ["t2", "t4", false, 4]]) {
    const f = fixture();
    f.drag(from, target, before);
    assert.deepEqual(f.runs.at(-1), ["tab.move", { id: from, index }]);
  }
  for (const [from, target, before] of [["t1", "t1", true], ["t1", "t2", true], ["t2", "t1", false]]) {
    const f = fixture();
    f.drag(from, target, before);
    assert.equal(f.runs.some(([name]) => name === "tab.move"), false);
  }
});

test("capture-phase release cleanup cannot duplicate a bubble-phase move", () => {
  const f = fixture();
  f.measure();
  f.press("t1");
  f.move(330, 27, "t3");
  callOf(f.root, "on_window_mouse_up", "left")({}, f.cx);
  assert.equal(f.view.pressed, "t1");
  callOf(f.node("tab-t3"), "on_mouse_up", "left")(f.rect("t3") && {
    position: f.point(330, 27), local_position: { x: 22, y: 10 }, bounds: f.rect("t3"), click_count: 1,
  }, f.cx);
  f.flush();
  assert.equal(f.runs.filter(([name]) => name === "tab.move").length, 1);
  assert.equal(f.view.pressed, null);
});

test("gaps retain the marker, outside release cancels, and lost buttons clean up", () => {
  const f = fixture();
  f.measure();
  f.press("t1");
  f.move(220, 27, "t2");
  const destination = f.view.destination;
  f.move(306, 27);
  assert.deepEqual(f.view.destination, destination);
  f.move(90, 27);
  assert.equal(f.view.destination, null);
  assert.equal(f.view.dragging, true);
  f.release();
  assert.equal(f.view.pressed, null);
  assert.equal(f.runs.some(([name]) => name === "tab.move"), false);

  const lost = fixture();
  lost.measure();
  lost.press("t1");
  lost.move(220, 27, "t2");
  lost.move(230, 27, "t2", null);
  assert.equal(lost.view.pressed, null);
  assert.equal(lost.view.dragging, false);
});

test("wheel cancels only an active drag and ordinary wheel navigation is unchanged", () => {
  const f = fixture();
  f.measure();
  f.press("t1");
  f.move(220, 27, "t2");
  f.wheel({ y: 1 });
  assert.equal(f.view.pressed, null);
  assert.equal(f.runs.some(([name]) => name === "tab.prev" || name === "tab.next"), false);
  assert.ok(f.stops > 0);
  f.wheel({ y: 1 });
  assert.equal(f.runs.at(-1)[0], "tab.prev");
});

test("source or target removal cancels the active drag", () => {
  const f = fixture();
  f.measure();
  f.press("t1");
  f.move(220, 27, "t2");
  f.space.tabs = f.space.tabs.filter((tab) => tab.id !== "t2");
  f.move(230, 27);
  assert.equal(f.view.pressed, null);
  assert.equal(f.view.dragging, false);
});

test("ghost and marker expose content, alpha surfaces, geometry, and no handlers", () => {
  const f = fixture({
    editors: { t1: { path: "/tmp/one", on: null } },
    dirty: { ":/tmp/one": true },
    status: { t1: "working" },
  });
  f.measure();
  f.press("t1");
  f.move(330, 27, "t3");
  f.render();
  const ghost = f.node("tab-drag-ghost");
  const marker = f.node("tab-drop-marker");
  const slot = f.node("tab-slot-t1");
  assert.ok(ghost && marker && slot);
  assert.deepEqual(argsOf(ghost, "bg"), [["#111111bf"]]);
  assert.deepEqual(argsOf(ghost, "border"), [[1]]);
  assert.deepEqual(argsOf(ghost, "border_color"), [["#888"]]);
  assert.deepEqual(argsOf(f.node("tab-t1"), "bg"), [["#0a0a0a"]]);
  assert.deepEqual(argsOf(slot, "border"), [[1]]);
  assert.deepEqual(argsOf(slot, "border_color"), [["#333"]]);
  assert.deepEqual(argsOf(f.node("tab-select-t1"), "opacity"), [[0]]);
  assert.deepEqual(argsOf(f.node("close-t1"), "opacity"), [[0]]);
  assert.equal(plainWalk(f.node("tab-select-t1")).some(({ node: n }) => n.calls.some(([method]) => method === "spin")), false);
  assert.deepEqual(argsOf(marker, "w"), [[2]]);
  assert.deepEqual(argsOf(marker, "h"), [[28]]);
  assert.deepEqual(argsOf(marker, "bg"), [["#08f"]]);
  assert.deepEqual(argsOf(marker, "left"), [[207]]);
  assert.deepEqual(argsOf(marker, "top"), [[7]]);
  assert.deepEqual(argsOf(ghost, "left"), [[210]]);
  assert.deepEqual(argsOf(ghost, "top"), [[13]]);
  assert.deepEqual(argsOf(ghost, "w"), [[80]]);
  assert.equal(argsOf(ghost, "shadow_md").length, 1);
  const ghostTree = plainWalk(ghost);
  assert.equal(ghostTree.some(({ node: n }) => n.id?.startsWith("close-")), false);
  assert.equal(ghostTree.some(({ node: n }) => ["on_mouse_down", "on_mouse_up", "on_mouse_move", "on_click"].some((name) => n.calls.some(([method]) => method === name) || (name === "on_click" && n.onClick))), false);
  assert.equal(ghostTree.some(({ node: n }) => n.calls.some(([method]) => method === "spin")), false);
  assert.equal(JSON.stringify(ghost).includes("one"), true);
  assert.equal(ghostTree.some(({ node: n }) => n.tag === "svg" && argsOf(n, "text_color").some((args) => args[0] === "#ff0")), true);
});

test("ghost follows cursor X, clamps at strip edges, and stays visible outside the strip", () => {
  const track = fixture();
  track.measure();
  track.press("t1");
  track.move(124, 27, "t1");
  track.render();
  assert.deepEqual(argsOf(track.node("tab-drag-ghost"), "left"), [[4]]);
  const before = track.notifications;
  track.move(134, 27, "t1");
  assert.ok(track.notifications > before);
  track.render();
  assert.deepEqual(argsOf(track.node("tab-drag-ghost"), "left"), [[14]]);
  track.move(330, 80);
  track.render();
  assert.equal(track.node("tab-drop-marker"), undefined);
  assert.deepEqual(argsOf(track.node("tab-drag-ghost"), "left"), [[210]]);
  assert.deepEqual(argsOf(track.node("tab-drag-ghost"), "top"), [[13]]);

  const left = fixture();
  left.measure();
  left.press("t1");
  left.move(110, 27, "t1");
  left.render();
  assert.deepEqual(argsOf(left.node("tab-drag-ghost"), "left"), [[0]]);
  assert.deepEqual(argsOf(left.node("tab-drop-marker"), "left"), [[-1]]);

  const tabs = ids.map((id, index) => ({ id, x: 100 + index * 104, y: 17, width: 100, height: 28 }));
  tabs[3].x = 500;
  const right = fixture({ tabs });
  right.measure();
  right.press("t1");
  right.move(590, 27, "t4");
  right.render();
  assert.deepEqual(argsOf(right.node("tab-drag-ghost"), "left"), [[420]]);
  assert.deepEqual(argsOf(right.node("tab-drop-marker"), "left"), [[499]]);
});

test("zoomed pointer coordinates still produce logical overlay geometry and exact drops", () => {
  const f = fixture({ zoom: 2 });
  f.drag("t1", "t2", false);
  assert.deepEqual(f.runs.at(-1), ["tab.move", { id: "t1", index: 2 }]);
  const g = fixture({ zoom: 2 });
  g.measure();
  g.press("t1");
  g.move(330, 27, "t3");
  g.render();
  assert.deepEqual(argsOf(g.node("tab-drop-marker"), "left"), [[207]]);
  assert.deepEqual(argsOf(g.node("tab-drop-marker"), "top"), [[7]]);
  assert.deepEqual(argsOf(g.node("tab-drag-ghost"), "left"), [[210]]);
  assert.deepEqual(argsOf(g.node("tab-drag-ghost"), "top"), [[13]]);
});

test("tab semantics, active close Tab stops, cursors, and focus ring are rendered", () => {
  const f = fixture();
  f.render();
  const list = f.node("tab-scroll");
  assert.deepEqual(argsOf(list, "role"), [["tab_list"]]);
  assert.deepEqual(argsOf(list, "accessibility_label"), [["Tabs"]]);
  assert.equal(argsOf(list, "track_focus").length, 1);
  assert.equal(argsOf(list, "track_scroll").length, 1);
  assert.deepEqual(argsOf(list, "tab_stop"), [[true]]);
  ids.forEach((id, index) => {
    const select = f.node(`tab-select-${id}`);
    const close = f.node(`close-${id}`);
    assert.deepEqual(argsOf(select, "role"), [["tab"]]);
    assert.deepEqual(argsOf(select, "accessibility_label"), [[names[id]]]);
    assert.deepEqual(argsOf(select, "aria_selected"), [[index === 1]]);
    assert.deepEqual(argsOf(select, "set_position"), [[index + 1, 4]]);
    assert.deepEqual(argsOf(select, "tab_stop"), [[false]]);
    assert.equal(close.tag, "button");
    assert.deepEqual(argsOf(close, "accessibility_label"), [[`Close ${names[id]}`]]);
    assert.deepEqual(argsOf(close, "tab_stop"), [[index === 1]]);
    assert.equal(argsOf(select, "cursor_pointer").length, 1);
    assert.equal(argsOf(close, "cursor_pointer").length, 1);
    assert.equal(argsOf(select, "cursor_grabbing").length, 0);
  });
  f.view.tabFocus.focus();
  f.view.tabHighlight = "t2";
  f.render();
  assert.equal(argsOf(f.node("tab-select-t2"), "aria_active_descendant").length, 1);
  const ring = f.node("tab-focus-t2");
  assert.ok(ring);
  assert.deepEqual(argsOf(ring, "border"), [[2]]);
  assert.deepEqual(argsOf(ring, "border_color"), [["#08f"]]);
  assert.equal(argsOf(ring, "absolute").length, 1);
  f.view.tabFocus.blur();
  f.view.closeFocus.focus();
  f.render();
  const closeRing = f.node("close-focus-t2");
  assert.ok(closeRing);
  assert.deepEqual(argsOf(closeRing, "border"), [[2]]);
  assert.deepEqual(argsOf(closeRing, "right"), [[10]]);
  assert.deepEqual(argsOf(closeRing, "top"), [[6]]);
});

test("keyboard arrows select and scroll, while Enter and Space return to the pane", () => {
  const f = fixture();
  f.render();
  f.view.tabFocus.focus();
  f.key("right");
  assert.deepEqual(f.runs.at(-1), ["tab.select", { id: "t3" }]);
  assert.deepEqual(f.view.tabScroll.calls.at(-1), ["scroll_to_item", [2]]);
  assert.equal(f.view.tabFocus.is_focused(), true);
  f.key("home");
  assert.deepEqual(f.runs.at(-1), ["tab.select", { id: "t1" }]);
  f.key("end");
  assert.deepEqual(f.runs.at(-1), ["tab.select", { id: "t4" }]);
  f.key("right");
  assert.deepEqual(f.runs.at(-1), ["tab.select", { id: "t1" }]);
  f.key("enter");
  assert.deepEqual(f.runs.at(-2), ["tab.select", { id: "t1" }]);
  assert.deepEqual(f.runs.at(-1), ["pane.focus", { pane: "p1" }]);
  assert.equal(f.view.tabFocus.is_focused(), false);
  f.view.tabFocus.focus();
  f.key("space");
  assert.deepEqual(f.runs.at(-1), ["pane.focus", { pane: "p1" }]);
});

test("close remains a native action and does not get captured by tab-list keys", () => {
  const f = fixture();
  f.render();
  const close = f.node("close-t2");
  assert.equal(typeof close.onClick, "function");
  f.view.tabFocus.blur();
  f.key("enter");
  assert.equal(f.runs.length, 0);
  close.onClick({}, f.cx);
  assert.deepEqual(f.runs.at(-1), ["tab.close", { id: "t2" }]);
});

test("Page-key move bindings preserve host direction arguments", () => {
  const keys = JSON.parse(readFileSync(new URL("../keys.json", import.meta.url), "utf8"))["layout:herdr-ade"];
  for (const [key, by] of [["cmd-alt-pageup", -1], ["cmd-alt-pagedown", 1], ["ctrl-alt-pageup", -1], ["ctrl-alt-pagedown", 1]]) {
    assert.deepEqual(keys[key], { command: "tab.move", args: { by } });
  }
  assert.equal(keys["shift-delete"], undefined);
  assert.equal(keys["ctrl-["], undefined);
  assert.equal(keys["ctrl-]"], undefined);
  assert.equal(keys["ctrl-alt-up"], "ade-tabs.prev-agent");
  assert.equal(keys["ctrl-alt-down"], "ade-tabs.next-agent");
  assert.equal(keys["alt-["], "tab.prev");
  assert.equal(keys["alt-]"], "tab.next");
});

test("keyTabs ignores modified chords so app shortcuts pass through", () => {
  const f = fixture();
  f.render();
  f.view.tabFocus.focus();
  for (const [key, modifiers] of [["left", { alt: true }], ["right", { control: true }], ["left", { shift: true }], ["home", { platform: true }]]) {
    f.key(key, modifiers);
  }
  assert.equal(f.runs.length, 0);
  assert.equal(f.stops, 0);
});

test("close-tab prefers active tab over stale focused() and closes clean editor/diff tabs without confirm", async () => {
  const overlays = [];
  const runs = [];
  let resolveCmd;
  const host = {
    spaces: () => [{
      id: "s1", active: true,
      tabs: [
        { id: "t-term", name: "term", active: false },
        { id: "t-ed", name: "app.js", active: true },
        { id: "t-diff", name: "Diff", active: false },
      ],
    }],
    panes: () => [{ pane: "p-term", tab: "t-term", focused: true }],
    focused: () => ({ space: "s1", tab: "t-term", pane: "p-term" }),
    layout: () => ({ id: "root", children: [] }),
    window: () => ({ platform: "macos", active: true }),
    settings: () => ({ zoom: 1, dark: true }),
    shared: (k) => ({
      "herdr-ade.editors": { "t-ed": { path: "/repo/app.js", on: null } },
      "herdr-ade.diffTabs": { "t-diff": { space: "s1", root: "/repo", on: null } },
      "herdr-ade.dirty": {},
    })[k],
    run: (name, args) => { runs.push([name, args]); },
    openOverlay: (spec) => { overlays.push(spec); return "ov"; },
    nextCommand: () => new Promise((resolve) => { resolveCmd = resolve; }),
  };
  const { default: TabsMod } = await loadPanel("../mods/ade-tabs/main.js?closetab=1", host);
  const cx = context();
  const view = new TabsMod();
  view.init({}, cx);
  // Bare close-tab targets active clean editor tab t-ed (not stale focused t-term) and closes immediately.
  resolveCmd("close-tab");
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(runs, [["tab.close", { id: "t-ed" }]]);
  assert.equal(overlays.length, 0);

  // Clean diff tab (active) closes immediately on bare close-tab (ask=true) without confirm dialog.
  host.spaces = () => [{
    id: "s1", active: true,
    tabs: [
      { id: "t-term", name: "term", active: false },
      { id: "t-ed", name: "app.js", active: false },
      { id: "t-diff", name: "Diff", active: true },
    ],
  }];
  resolveCmd("close-tab");
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(runs.at(-1), ["tab.close", { id: "t-diff" }]);
  assert.equal(overlays.length, 0);

  // An editor tab that contains a split terminal pane still asks before closing.
  host.spaces = () => [{
    id: "s1", active: true,
    tabs: [
      { id: "t-term", name: "term", active: false },
      { id: "t-ed", name: "app.js", active: true },
    ],
  }];
  host.panes = () => [
    { pane: "p-term", tab: "t-term", terminal: "term-1", focused: true },
    { pane: "p-ed", tab: "t-ed", mod: "herdr-ade", focused: false },
    { pane: "p-ed-term", tab: "t-ed", terminal: "term-2", focused: false },
  ];
  resolveCmd("close-tab");
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(overlays.length, 1);
  assert.equal(overlays[0].mod, "confirm");
  assert.deepEqual(overlays[0].props.command, { name: "tab.close", args: { id: "t-ed" } });

  // Bare close-pane with stale focused().pane targets active tab t-diff instead of background t-term.
  overlays.length = 0;
  runs.length = 0;
  host.spaces = () => [{
    id: "s1", active: true,
    tabs: [
      { id: "t-term", name: "term", active: false },
      { id: "t-diff", name: "Diff", active: true },
    ],
  }];
  host.panes = () => [
    { pane: "p-term", tab: "t-term", terminal: "term-1", focused: true },
    { pane: "p-diff", tab: "t-diff", mod: "herdr-ade", focused: false },
  ];
  resolveCmd("close-pane");
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(runs.at(-1), ["tab.close", { id: "t-diff" }]);
  assert.equal(overlays.length, 0);

  // Terminal tab still opens confirmation dialog when Cmd+W requests ask=true.
  host.spaces = () => [{
    id: "s1", active: true,
    tabs: [
      { id: "t-term", name: "term", active: true },
      { id: "t-ed", name: "app.js", active: false },
    ],
  }];
  host.panes = () => [{ pane: "p-term", tab: "t-term", terminal: "term-1", focused: true }];
  resolveCmd("close-tab");
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(overlays.length, 1);
  assert.equal(overlays[0].mod, "confirm");
  assert.deepEqual(overlays[0].props.command, { name: "tab.close", args: { id: "t-term" } });

  // Multi-pane tab with a dirty split editor pane prompts `unsaved` on both close-pane and close-tab.
  overlays.length = 0;
  runs.length = 0;
  host.spaces = () => [{
    id: "s1", active: true,
    tabs: [
      { id: "t-mix", name: "term", active: true },
      { id: "t-other", name: "other", active: false },
    ],
  }];
  host.panes = () => [
    { pane: "p-term", tab: "t-mix", terminal: "term-1", focused: false },
    { pane: "p-split-ed", tab: "t-mix", mod: "herdr-ade", focused: true },
  ];
  host.focused = () => ({ space: "s1", tab: "t-mix", pane: null });
  host.shared = (k) => ({
    "herdr-ade.editors": {},
    "herdr-ade.editorPanes": { "p-split-ed": { path: "/repo/split.js", on: null, space: "s1", tab: "t-mix" } },
    "herdr-ade.dirty": { ":/repo/split.js": true },
    "herdr-ade.diffTabs": {},
  })[k];
  resolveCmd("close-pane");
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(overlays.length, 1);
  assert.equal(overlays[0].props.part, "unsaved");
  assert.equal(overlays[0].props.path, "/repo/split.js");
  assert.equal(overlays[0].props.pane, "p-split-ed");
  assert.equal(overlays[0].props.tab, "t-mix");
  assert.equal(runs.some(([name]) => name === "pane.close"), false);

  overlays.length = 0;
  resolveCmd("close-tab");
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(overlays.length, 1);
  assert.equal(overlays[0].props.part, "unsaved");
  assert.equal(overlays[0].props.path, "/repo/split.js");
  assert.equal(overlays[0].props.tab, "t-mix");
  assert.equal(overlays[0].props.pane, undefined);

  // Closing the sibling terminal pane in the same tab still closes that pane immediately without prompting.
  overlays.length = 0;
  runs.length = 0;
  resolveCmd("close-pane:p-term");
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(overlays.length, 0);
  assert.deepEqual(runs, [["pane.close", { pane: "p-term" }]]);
  view.close();
});
