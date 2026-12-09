import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadPanel, context, walk } from "./panelHarness.mjs";

const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};

const flush = () => new Promise((r) => setTimeout(r, 15));

test("Drawer lazy-initializes tabs, avoids render-phase child init, stops watchers on hide, and evicts Search hits after 60s", async () => {
  store.clear();
  let activeTab = "t1";
  let activeSpace = "s1";
  let panelHidden = false;
  let cancelledWatches = 0;
  const sharedMap = {};
  const runCalls = [];
  const afterTimers = [];

  globalThis.__adePanelHost = {
    layout: () => ({ id: "root", children: [{ id: "panel", hidden: panelHidden, children: [{ id: "drawer" }] }] }),
    spaces: () => [
      { id: "s1", active: activeSpace === "s1", folder: "/repo1", tabs: [{ id: "t1", active: activeTab === "t1" }] },
      { id: "s2", active: activeSpace === "s2", folder: "/repo2", tabs: [{ id: "t2", active: true }] },
    ],
    panes: () => [{ pane: "p1", tab: "t1", cwd: "/repo1", terminal: "local/t1", status: "idle", program: { shell: true } }],
    focused: () => ({ space: activeSpace, tab: activeTab, pane: "p1", cwd: "/repo1" }),
    shared: (k) => sharedMap[k],
    setShared: (k, v) => { sharedMap[k] = v; },
    run: (name, args) => { runCalls.push([name, args]); },
    watchFolder: () => {
      const p = new Promise(() => {});
      p.cancel = () => { cancelledWatches++; };
      return p;
    },
    exec: async (_cmd, args) => {
      if (args?.includes("--show-toplevel")) return { code: 0, stdout: "/repo1/.git\n/repo1\n", stderr: "" };
      return { code: 0, stdout: "", stderr: "" };
    },
  };

  const { Drawer, nodeOf } = await loadPanel("../mods/herdr-ade/parts/drawer.js?mem=1", globalThis.__adePanelHost);
  const cx = {
    ...context(),
    timer: {
      after: (ms, fn) => {
        const entry = { ms, fn, cancelled: false, cancel() { this.cancelled = true; } };
        afterTimers.push(entry);
        return entry;
      },
      every: () => ({ cancel() {} }),
    },
  };

  const drawer = new Drawer();
  drawer.init({}, cx);
  assert.deepEqual(Object.keys(drawer.children), ["scm"], "only active tab initialized at startup");

  // Switch space s1 -> s2 where s2 remembers "files"; render() must defer child init via timer.after(0).
  drawer.tabsBySpace = { s1: "scm", s2: "files" };
  activeSpace = "s2";
  afterTimers.length = 0;
  const firstFrame = walk(nodeOf, drawer.render({ ...cx, notify() { throw new Error("render must not call notify"); } }));
  assert.equal(drawer.activeTab, "files");
  assert.equal(drawer.children.files, undefined, "render() never initializes child synchronously");
  const initTimer = afterTimers.find((t) => t.ms === 0 && !t.cancelled);
  assert.ok(initTimer, "render() schedules deferred child init");
  initTimer.fn(cx);
  assert.ok(drawer.children.files, "deferred init constructs Files");

  // Give Files a watchHandle and switch to Search -> watchHandle is cancelled.
  drawer.children.files.watchHandle = { cancel() { cancelledWatches++; } };
  drawer.select("search", cx);
  assert.equal(cancelledWatches, 1, "switching away cancels previous tab watcher");
  assert.ok(drawer.children.search);

  // Populate Search results, switch back to scm, and verify 60s cleanup clears hits while preserving query.
  const searchPart = drawer.children.search;
  searchPart.query = "needle";
  searchPart.input.set_value("needle");
  searchPart.groups = [{ path: "a.js", hits: [{ path: "a.js", line: 1, text: "needle" }] }];
  searchPart.hits = 1;
  drawer.select("scm", cx);
  drawer.tickCleanup(drawer.searchHiddenAt + 59_000);
  assert.equal(searchPart.groups.length, 1, "hits retained under 60s");
  drawer.tickCleanup(drawer.searchHiddenAt + 61_000);
  assert.equal(searchPart.groups.length, 0, "hits evicted after 60s hidden");
  assert.equal(searchPart.query, "needle", "query preserved across eviction");
  assert.equal(searchPart.clearedWhileHidden, true);

  // Returning to Search schedules an automatic re-search.
  drawer.select("search", cx);
  afterTimers.length = 0;
  drawer.render(cx);
  assert.ok(afterTimers.some((t) => t.ms === 0), "returning to evicted Search schedules re-search");

  // Hiding panel stops active watcher without toggling tab visibility.
  drawer.children.search.onHide = () => { cancelledWatches++; };
  panelHidden = true;
  const hiddenTree = nodeOf(drawer.render(cx));
  assert.deepEqual(hiddenTree.children, [], "hidden drawer short-circuits render");
  await drawer.close(cx);
});

test("EditorPart releases find inputs, avoids duplicate recovery strings, and hibernates only clean background tabs", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "ade-ed-mem-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  let tabActive = true;
  let reads = 0;
  const sharedMap = { "herdr-ade.editors": { "tab-1": { path: "/repo/app.js", on: null, space: "s1" } } };
  const afterTimers = [];
  const host = {
    appHome: () => home,
    shared: (k) => sharedMap[k],
    setShared: (k, v) => { sharedMap[k] = v; },
    spaces: () => [{ id: "s1", active: true, tabs: [{ id: "tab-1", active: tabActive }] }],
    readTextFile: async () => { reads++; return "const a = 1;\nconst b = 2;\n"; },
  };
  const { EditorPart, HIBERNATE_MS, nodeOf } = await loadPanel("../mods/herdr-ade/parts/editor.js?mem=1", host);
  globalThis.__adePanelHost = host;
  const cx = {
    ...context(),
    timer: {
      after: (ms, fn) => {
        const entry = { ms, fn, cancelled: false, cancel() { this.cancelled = true; } };
        afterTimers.push(entry);
        return entry;
      },
      every: () => ({ cancel() {} }),
    },
  };

  const ed = new EditorPart();
  ed.init({ path: "/repo/app.js", on: null, root: "/repo", space: "s1" }, cx);
  await flush();
  assert.equal(reads, 1);
  assert.ok(ed.state);

  // Opening and closing Find releases cached InputState instances.
  ed.openFind("find", cx);
  assert.ok(ed.inputs.find);
  ed.closeFind(cx);
  assert.equal(ed.inputs.find, undefined, "closeFind releases InputState");

  // Dirty tab in background NEVER hibernates.
  ed.state.set_value("const dirty = true;\n");
  ed.dirty = true;
  ed.keepRecovery();
  assert.equal(typeof ed.recoveredHash, "string", "recovery tracks compact hash, not duplicate text string");
  assert.equal(ed.recovered, undefined);
  tabActive = false;
  assert.equal(nodeOf(ed.render(cx)).children.length, 0, "hidden render short-circuits");
  ed.hiddenSince = Date.now() - HIBERNATE_MS - 1000;
  ed.poll(cx);
  assert.equal(ed.hibernated, false, "dirty tab never hibernates");
  assert.ok(ed.state, "dirty state preserved");

  // Clean tab in background hibernates after HIBERNATE_MS and wakes on return with cursor preserved.
  ed.dirty = false;
  ed.state.set_selected_range({ start: 6, end: 10 });
  ed.hiddenSince = Date.now() - HIBERNATE_MS - 1000;
  ed.poll(cx);
  assert.equal(ed.hibernated, true, "clean background tab hibernates");
  assert.equal(ed.state, null, "EditorState released");
  assert.equal(ed.saved, null, "saved text released");
  assert.deepEqual(ed.hibernatedCursor, { start: 6, end: 10 });

  tabActive = true;
  afterTimers.length = 0;
  ed.render(cx);
  const wakeTimer = afterTimers.find((t) => t.ms === 0 && !t.cancelled);
  assert.ok(wakeTimer, "returning to hibernated tab schedules wake via timer.after(0)");
  wakeTimer.fn(cx);
  await flush();
  assert.equal(ed.hibernated, false);
  assert.ok(ed.state);
  assert.deepEqual(ed.state.selected_range(), { start: 6, end: 10 });
  assert.equal(reads, 2, "woken editor reloads from disk");
  await ed.close();
});

test("Diff defers inputs & split rows, skips dialog targetTask, virtualizes commits, and hibernates background tabs", async () => {
  let tabActive = true;
  const sharedMap = { "herdr-ade.diffTabs": { "tab-d": { space: "s1", root: "/repo", on: null } } };
  const everyTimers = [];
  const afterTimers = [];
  const host = {
    shared: (k) => sharedMap[k],
    setShared: (k, v) => { sharedMap[k] = v; },
    spaces: () => [{ id: "s1", active: true, folder: "/repo", tabs: [{ id: "tab-d", active: tabActive }] }],
    here: () => ({ space: { id: "s1" }, cwd: "/repo", on: null, branch: "main" }),
    exec: async (_cmd, args) => {
      if (args.includes("log")) return { code: 0, stdout: "aaa111\x1faaa111\x1fInit\x1fAda\x1f1m ago\n", stderr: "" };
      return { code: 0, stdout: "@@ -1,1 +1,1 @@\n-old\n+new\n", stderr: "" };
    },
  };
  const { Diff, DIFF_HIBERNATE_MS, nodeOf } = await loadPanel("../mods/herdr-ade/parts/diff.js?mem=1", host);
  globalThis.__adePanelHost = host;
  const cx = {
    ...context(),
    timer: {
      every: (ms, fn) => { const h = { ms, fn, cancel() {} }; everyTimers.push(h); return h; },
      after: (ms, fn) => { const h = { ms, fn, cancelled: false, cancel() { this.cancelled = true; } }; afterTimers.push(h); return h; },
    },
  };

  // Dialog mode: no targetTask, eager commit inputs present, comment input lazy until select().
  const dlg = new Diff();
  dlg.init({ mode: "dialog", root: "/repo", tab: "history" }, cx);
  await flush();
  assert.equal(everyTimers.length, 0, "dialog mode does not start targetTask");
  assert.ok(dlg.summary && dlg.body, "dialog mode has commit inputs");
  assert.equal(dlg.comment, null, "comment input stays lazy before line selection");
  dlg.commits = [{ hash: "aaa111", short: "aaa111", subject: "Init", author: "Ada", when: "1m ago" }];
  const dlgNodes = walk(nodeOf, dlg.render(cx));
  const commitList = dlgNodes.find((x) => x.node.id === `dlg-commits-${dlg.uid}`)?.node;
  assert.equal(commitList.tag, "v_virtual_list", "dialog commit history uses v_virtual_list");
  dlg.close();

  // Tab mode: zero eager inputs, lazy split rows, hidden short-circuit, and hibernation.
  everyTimers.length = 0;
  const tab = new Diff();
  tab.init({ mode: "tab", space: "s1", root: "/repo", file: "a.js", staged: false, status: "M" }, cx);
  await flush();
  assert.equal(everyTimers.length, 1, "tab mode starts targetTask");
  assert.equal(tab.summary, null, "tab mode skips summary InputState");
  assert.equal(tab.body, null, "tab mode skips body TextareaState");
  assert.equal(tab.comment, null, "tab mode skips comment InputState");
  assert.equal(tab.split.length, 0, "unified mode skips building split array");

  tab.setView("split");
  assert.ok(tab.split.length > 0, "switching to split computes split rows lazily");
  tab.setView("unified");
  assert.equal(tab.split.length, 0, "switching back to unified drops split rows");

  tab.select({ idx: 1, kind: "+", new: 1, text: "new" }, cx);
  assert.ok(tab.comment, "selecting a diff line lazily allocates comment input");
  tab.comment.set_value("");

  tabActive = false;
  assert.equal(nodeOf(tab.render(cx)).children.length, 0, "hidden Diff tab short-circuits render");
  tab.hiddenSince = Date.now() - DIFF_HIBERNATE_MS - 1000;
  tab.tickTab(cx);
  assert.equal(tab.hibernated, true, "background Diff tab hibernates after 2m");
  assert.equal(tab.rows.length, 0);
  assert.equal(tab.comment, null, "empty lazy comment input released on hibernate");

  tabActive = true;
  afterTimers.length = 0;
  tab.render(cx);
  const wakeTimer = afterTimers.find((t) => t.ms === 0 && !t.cancelled);
  assert.ok(wakeTimer, "returning to hibernated Diff tab schedules wake");
  wakeTimer.fn(cx);
  await flush();
  assert.equal(tab.hibernated, false);
  assert.ok(tab.rows.length > 0, "woken Diff tab reloads diff");
  tab.close();
});

test("my-tabs consolidates tabs, actions, panel-toggle, window buttons, and commands", async () => {
  const runs = [];
  const sharedMap = {
    "t3-actions": { list: [{ id: "a1", name: "Dev", command: "npm run dev", icon: "play", place: "tab" }], last: "a1" },
    "better-sidebar.space-order": ["s1", "s2"],
  };
  let nextCmdResolve;
  const host = {
    spaces: () => [{ id: "s1", name: "app", active: true, tabs: [{ id: "t1", name: "sh", active: true }] }, { id: "s2", name: "api", active: false, tabs: [] }],
    panes: () => [{ pane: "p1", tab: "t1", cwd: "/repo" }],
    focused: () => ({ space: "s1", tab: "t1", pane: "p1" }),
    layout: () => ({ id: "root", children: [{ id: "panel", hidden: false, children: [{ id: "drawer" }] }] }),
    window: () => ({ platform: "linux", buttons: true, maximized: false }),
    keys: () => [],
    shared: (k) => sharedMap[k],
    setShared: (k, v) => { sharedMap[k] = v; },
    run: (name, args) => { runs.push([name, args]); },
    nextCommand: () => new Promise((r) => { nextCmdResolve = r; }),
  };
  const { default: Tabs, nodeOf } = await loadPanel("../mods/my-tabs/main.js?consolidated=1", host);
  globalThis.__adePanelHost = host;
  const cx = context();
  const tabs = new Tabs();
  tabs.init({}, cx);
  const nodes = walk(nodeOf, tabs.render(cx));
  const ids = nodes.map((x) => x.node.id).filter(Boolean);
  for (const id of ["tab-t1", "tab-new", "action-run", "action-more", "panel-toggle", "minimize", "maximize", "close-window"]) {
    assert.ok(ids.includes(id), `consolidated top bar renders #${id}`);
  }

  // Test command handling hosted in my-tabs.
  nextCmdResolve("toggle-panel");
  await flush();
  assert.deepEqual(runs.pop(), ["layout.toggle", { id: "panel" }]);

  nextCmdResolve("next-space");
  await flush();
  assert.deepEqual(runs.pop(), ["space.select", { id: "s2" }]);

  nextCmdResolve("delete-action:a1");
  await flush();
  assert.deepEqual(sharedMap["t3-actions"].list, []);
  tabs.close();
});

test("my-status consolidates status bar and runs adaptive live-ports cadence", async () => {
  const sharedMap = {};
  let nonAgentPane = null;
  let execCalls = 0;
  const afterTimers = [];
  const host = {
    spaces: () => [{ id: "s1", name: "app", active: true, branch: "main", machine: null, folder: "/repo", tabs: [{ id: "t1" }] }],
    panes: () => (nonAgentPane ? [nonAgentPane] : []),
    agents: () => [{ address: "a1", status: "working" }],
    machines: () => [],
    window: () => ({ platform: "linux", active: true, visible: true }),
    keys: () => [{ section: "global", action: "app.palette", keys: "ctrl-shift-p" }],
    shared: (k) => sharedMap[k],
    setShared: (k, v) => { sharedMap[k] = v; },
    exec: async () => { execCalls++; return { code: 0, stdout: "", stderr: "" }; },
  };
  const { default: WorkspaceStatus, nodeOf } = await loadPanel("../mods/my-status/main.js?consolidated=1", host);
  globalThis.__adePanelHost = host;
  const cx = {
    ...context(),
    timer: {
      after: (ms, fn) => { const h = { ms, fn, cancelled: false, cancel() { this.cancelled = true; } }; afterTimers.push(h); return h; },
      every: () => ({ cancel() {} }),
    },
  };
  const status = new WorkspaceStatus();
  status.init({}, cx);
  await flush();
  const nodes = walk(nodeOf, status.render(cx));
  assert.ok(nodes.some((x) => x.node.id === "palette"), "renders palette hint");
  assert.ok(nodes.some((x) => x.node.id === "ports-button"), "renders live-ports button");
  assert.equal(status.ports.scanInterval(), 20_000, "uses 20s background scan even while an agent is working");

  // Opening the popup switches immediately to 4s cadence and reschedules timer.
  status.ports.open(cx);
  assert.equal(status.ports.scanInterval(), 4000, "uses 4s cadence while popup is open");
  assert.ok(afterTimers.some((t) => t.ms === 4000 && !t.cancelled), "reschedules timer at 4s");

  // Starting a non-agent program schedules a 1200ms delayed scan.
  nonAgentPane = { pane: "p2", tab: "t1", terminal: "local/t2", program: { key: "node", shell: false, agent: false }, status: "running" };
  afterTimers.length = 0;
  status.render(cx);
  assert.ok(afterTimers.some((t) => t.ms === 1200 && !t.cancelled), "non-agent program start triggers delayed scan");
  status.close();
});

test("better-sidebar Spaces embeds Footer reusing agents.view and drops 500ms loop", async () => {
  const everyIntervals = [];
  const host = {
    spaces: () => [{ id: "s1", name: "app", active: true, folder: "/repo", tabs: [{ id: "t1", name: "Claude" }] }],
    panes: () => [{ pane: "p1", tab: "t1", cwd: "/repo" }],
    agents: () => [{ address: "t1", space: "s1", tab: "t1", pane: "p1", status: "blocked", focused: true, program: { name: "Claude" } }],
    terminals: () => [{ address: "t1", state: "live" }],
  };
  const { Spaces, nodeOf } = await loadPanel("../mods/better-sidebar/views/spaces.js?embeddedfooter=1", host);
  globalThis.__adePanelHost = host;
  const cx = {
    ...context(),
    timer: {
      after: () => ({ cancel() {} }),
      every: (ms, fn) => { everyIntervals.push(ms); return { cancel() {} }; },
    },
  };
  const view = new Spaces();
  view.init({}, cx);
  assert.ok(!everyIntervals.includes(500), "500ms busy loop removed");
  assert.ok(everyIntervals.includes(3000), "uses 3000ms checkNew interval");
  const nodes = walk(nodeOf, view.render(cx));
  assert.ok(nodes.some((x) => x.node.id === "sidebar-footer"), "Spaces embeds #sidebar-footer");
  assert.ok(nodes.some((x) => x.node.id === "needs-you"), "Footer displays agent summary from shared agents view");
  view.close();
});
