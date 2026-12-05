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

// ── Owner of a listening port ───────────────────────────────────────────────
// A port belongs to the space whose checkout the process sits in. One stray terminal,
// or a process that changes folder after it starts listening, must not move it to
// another project's row.

// A host standing in for this computer: listeners, pid folders and git roots are given.
function scanner(script) {
  const state = { listeners: script.listeners ?? "", cwds: { ...(script.cwds ?? {}) }, git: { ...(script.git ?? {}) } };
  const exec = async (cmd, args, opts = {}) => {
    if (cmd === "git") {
      const root = state.git[opts.cwd];
      return root ? { code: 0, stdout: `${root}\n`, stderr: "" } : { code: 128, stdout: "", stderr: "not a git repository" };
    }
    if (cmd === "lsof" && args.includes("cwd")) {
      const pids = args.at(-1).split(",").map(Number);
      return { code: 0, stdout: pids.filter((p) => state.cwds[p]).map((p) => `p${p}\nn${state.cwds[p]}`).join("\n"), stderr: "" };
    }
    if (cmd === "lsof") return { code: 0, stdout: state.listeners, stderr: "" };
    return { code: 1, stdout: "", stderr: "" };
  };
  return { state, exec };
}

const SYNC = { bySpace: {}, external: [] };

test("a stray terminal in another checkout does not steal that project's ports", async () => {
  // ppt-master comes first and has a terminal that `cd`ed into recon-graphrag.
  const { exec } = scanner({
    listeners: "p77\ncgunicorn\nn127.0.0.1:5173\n",
    cwds: { 77: "/work/recon" },
    git: { "/work/ppt": "/work/ppt", "/work/recon": "/work/recon" },
  });
  const { scanPorts, resetToolCache } = await loadPanel("../mods/live-ports/scan.js?stray=1", { exec });
  resetToolCache();
  const spaces = [
    { id: "ppt", name: "ppt-master", machine: null, folder: "/work/ppt", tabs: [{ id: "t1" }, { id: "t2" }] },
    { id: "recon", name: "recon-graphrag", machine: null, folder: "/work/recon", tabs: [{ id: "t3" }] },
  ];
  const panes = [
    { tab: "t1", cwd: "/work/ppt", terminal: true },
    { tab: "t2", cwd: "/work/recon", terminal: true },
    { tab: "t3", cwd: "/work/recon", terminal: true },
  ];
  const out = await scanPorts(spaces, panes, [], "linux", SYNC);
  assert.deepEqual(Object.keys(out.bySpace), ["recon"]);
  assert.equal(out.external.length, 0);
});

test("a project whose own folder is the checkout keeps it over a space made there", async () => {
  // A space made inside recon-graphrag and then used in ppt-master still names the old folder.
  const { exec } = scanner({
    listeners: "p77\ncvite\nn127.0.0.1:5173\n",
    cwds: { 77: "/work/recon" },
    git: { "/work/ppt": "/work/ppt", "/work/recon": "/work/recon" },
  });
  const { scanPorts, resetToolCache } = await loadPanel("../mods/live-ports/scan.js?made=1", { exec });
  resetToolCache();
  const spaces = [
    { id: "ppt", name: "ppt-master", machine: null, folder: "/work/recon", tabs: [{ id: "t1" }] },
    { id: "recon", name: "recon-graphrag", machine: null, folder: "/work/recon", tabs: [{ id: "t2" }] },
  ];
  const panes = [
    { tab: "t1", cwd: "/work/ppt", terminal: true },
    { tab: "t2", cwd: "/work/recon", terminal: true },
  ];
  const out = await scanPorts(spaces, panes, [], "linux", SYNC);
  assert.deepEqual(Object.keys(out.bySpace), ["recon"]);
});

test("a process that changes folder takes its port with it", async (t) => {
  // A dev agent binds its ports where it was started, then chdirs into its project.
  const { state, exec } = scanner({
    listeners: "p42\ncagy\nn127.0.0.1:40655\n",
    cwds: { 42: "/work/ppt" },
    git: { "/work/ppt": "/work/ppt", "/work/recon": "/work/recon" },
  });
  const { scanPorts, resetToolCache } = await loadPanel("../mods/live-ports/scan.js?chdir=1", { exec });
  resetToolCache();
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const spaces = [
    { id: "ppt", name: "ppt-master", machine: null, folder: "/work/ppt", tabs: [{ id: "t1" }] },
    { id: "recon", name: "recon-graphrag", machine: null, folder: "/work/recon", tabs: [{ id: "t2" }] },
  ];
  const panes = [
    { tab: "t1", cwd: "/work/ppt", terminal: true },
    { tab: "t2", cwd: "/work/recon", terminal: true },
  ];
  const first = await scanPorts(spaces, panes, [], "linux", SYNC);
  assert.deepEqual(Object.keys(first.bySpace), ["ppt"], "the port starts in the folder it was bound in");
  state.cwds[42] = "/work/recon"; // the agent moves its own cwd, and keeps the same socket
  const second = await scanPorts(spaces, panes, [], "linux", first);
  assert.deepEqual(Object.keys(second.bySpace), ["ppt"], "the cached folder holds until it expires");
  t.mock.timers.tick(20_000);
  const third = await scanPorts(spaces, panes, [], "linux", second);
  assert.deepEqual(Object.keys(third.bySpace), ["recon"], "the port follows the process after the cache expires");
});
