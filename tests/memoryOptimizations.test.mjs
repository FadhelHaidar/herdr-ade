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
async function waitFor(predicate, timeoutMs = 1000) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 5));
  }
}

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

  // Re-opening panel with a fresh Drawer ignores stale persisted herdr-ade.command,
  // honors a fresh live command during lazy init, clears consumed commands outside render,
  // clears pendingSearchFocus on tab switch, and forwards focus to Scm.
  panelHidden = false;
  store.clear();
  sharedMap["herdr-ade.command"] = { name: "search", nonce: "stale-boot", at: Date.now() - 10_000 };
  const freshDrawer = new Drawer();
  freshDrawer.init({}, cx);
  assert.equal(freshDrawer.activeTab, "scm", "stale persisted command is ignored on boot");
  freshDrawer.render(cx);
  assert.equal(freshDrawer.activeTab, "scm");

  afterTimers.length = 0;
  sharedMap["herdr-ade.command"] = { name: "search", nonce: "live-mount", at: Date.now() };
  const lazyDrawer = new Drawer();
  lazyDrawer.init({}, cx);
  lazyDrawer.render(cx);
  assert.equal(lazyDrawer.activeTab, "search", "fresh live command is NOT swallowed when Drawer mounts lazily");
  lazyDrawer.select("files", cx);
  assert.equal(lazyDrawer.pendingFocusTab, null, "switching tabs cancels pendingFocusTab");
  await lazyDrawer.close(cx);

  afterTimers.length = 0;
  sharedMap["herdr-ade.command"] = { name: "scm", nonce: "live-scm", at: Date.now() };
  freshDrawer.activeTab = "files";
  let scmAutoFocused = 0;
  freshDrawer.children.scm = { command: (name) => { if (name === "focus") scmAutoFocused++; }, render: () => ({}), close() {} };
  freshDrawer.render(cx);
  assert.equal(freshDrawer.activeTab, "scm");
  const clearTimer = afterTimers.find((t) => t.ms === 0 && !t.cancelled);
  assert.ok(clearTimer, "clears consumed command via timer.after(0)");
  clearTimer.fn(cx);
  assert.equal(sharedMap["herdr-ade.command"], null);
  const scmFocusTimer = afterTimers.find((t) => t.ms === 30 && !t.cancelled);
  assert.ok(scmFocusTimer, "schedules auto-focus for scm command");
  scmFocusTimer.fn(cx);
  assert.equal(scmAutoFocused, 1, "scm auto-focuses on herdr-ade.scm");

  afterTimers.length = 0;
  sharedMap["herdr-ade.command"] = { name: "files", nonce: "live-files", at: Date.now() };
  let filesAutoFocused = 0;
  freshDrawer.children.files = { command: (name) => { if (name === "focus") filesAutoFocused++; }, render: () => ({}), close() {} };
  freshDrawer.render(cx);
  assert.equal(freshDrawer.activeTab, "files");
  const filesFocusTimer = afterTimers.find((t) => t.ms === 30 && !t.cancelled);
  assert.ok(filesFocusTimer, "schedules auto-focus for files command");
  filesFocusTimer.fn(cx);
  assert.equal(filesAutoFocused, 1, "files auto-focuses on herdr-ade.files");

  let scmFocused = 0;
  freshDrawer.activeTab = "scm";
  freshDrawer.children.scm = { command: (name) => { if (name === "focus") scmFocused++; }, render: () => ({}), close() {} };
  freshDrawer.command("focus", cx);
  assert.equal(scmFocused, 1, "Drawer forwards focus to Scm");

  await freshDrawer.close(cx);
  await drawer.close(cx);
});

test("EditorPart releases find inputs, avoids duplicate recovery strings, and hibernates only clean background tabs", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "ade-ed-mem-"));
  t.after(async () => {
    await flush();
    rmSync(home, { recursive: true, force: true, maxRetries: 5 });
  });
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

test("EditorPart retains a per-kind ScrollHandle and restores Markdown preview scroll across unmounts", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "ade-ed-scroll-"));
  t.after(async () => {
    await flush();
    rmSync(home, { recursive: true, force: true, maxRetries: 5 });
  });
  let tabActive = true;
  let activePath = "/repo/README.md";
  const sharedMap = { "herdr-ade.editors": { "tab-md": { path: "/repo/README.md", on: null, space: "s1" } } };
  const afterTimers = [];
  const longMd = Array.from({ length: 20 }, (_, i) => `## Section ${i}\n\nParagraph ${i} with enough detail to span multiple lines in the preview.\nSecond line of section ${i}.\nThird line of section ${i}.\nFourth line of section ${i}.`).join("\n\n");
  const host = {
    appHome: () => home,
    shared: (k) => sharedMap[k],
    setShared: (k, v) => { sharedMap[k] = v; },
    spaces: () => [{ id: "s1", active: true, tabs: [{ id: "tab-md", active: tabActive }] }],
    settings: () => ({ dark: true, font_family: "Mono", zoom: 1 }),
    readTextFile: async (path) => {
      if (path.endsWith(".svg")) return '<svg width="100" height="80"></svg>';
      if (path.endsWith(".mmd")) return "flowchart TD\n  A --> B\n";
      if (path.endsWith(".md")) return longMd;
      return "const x = 1;\n";
    },
    exec: async () => ({ code: 1, stdout: "", stderr: "" }),
  };
  const { EditorPart, HIBERNATE_MS, pickScrollRestoreIndex, nodeOf } = await loadPanel("../mods/herdr-ade/parts/editor.js?scroll=1", host);
  const { splitMarkdownScrollBlocks } = await loadPanel("../mods/herdr-ade/lib/mermaid.js?scroll=1", host);
  globalThis.__adePanelHost = host;
  let notifyCount = 0;
  const cx = {
    ...context(),
    notify() { notifyCount++; },
    timer: {
      after: (ms, fn) => {
        const entry = { ms, fn, cancelled: false, cancel() { this.cancelled = true; } };
        afterTimers.push(entry);
        return entry;
      },
      every: () => ({ cancel() {} }),
    },
  };

  // Pure splitter keeps short docs as one chunk, bounds huge docs to coarse chunks,
  // and keeps indented continuations, HTML blocks, and reference links intact.
  const splitSample = splitMarkdownScrollBlocks([
    "# Heading",
    "",
    "First paragraph with [link][ref].",
    "",
    "- item 1",
    "",
    "  indented continuation of item 1",
    "",
    "<details>",
    "<summary>More</summary>",
    "",
    "Hidden text",
    "</details>",
    "",
    "[ref]: https://example.com",
  ].join("\n"));
  assert.equal(splitSample.length, 1, "short doc stays a single TextView chunk");
  assert.ok(splitSample[0].text.includes("indented continuation of item 1"));
  assert.ok(splitSample[0].text.includes("</details>"));
  assert.ok(splitSample[0].text.includes("[ref]: https://example.com"));

  const hugeMd = Array.from({ length: 200 }, (_, i) => `## Heading ${i}\n\nParagraph ${i} with [link][ref].`).join("\n\n") + "\n\n[ref]: https://example.com";
  const hugeChunks = splitMarkdownScrollBlocks(hugeMd);
  assert.ok(hugeChunks.length >= 6 && hugeChunks.length <= 16, `huge doc coalesced into bounded chunks (got ${hugeChunks.length})`);
  assert.ok(hugeChunks[0].text.includes("[ref]: https://example.com"), "reference link definition attached to referencing chunk");

  // Narrow fenced code blocks stay inline inside prose; wide ones stay separate horizontal-scroll code segments.
  const mixedCode = splitMarkdownScrollBlocks([
    "Intro text.",
    "",
    "```sh",
    "npm test",
    "```",
    "",
    "Middle text.",
    "",
    "```js",
    "const wideLine = computeSomethingFromManyArguments(alpha, beta, gamma, delta, epsilon);",
    "```",
  ].join("\n"));
  assert.equal(mixedCode.length, 2, "narrow code block stays inline with prose; wide code block stays separate");
  assert.equal(mixedCode[0].kind, "markdown");
  assert.ok(mixedCode[0].text.includes("```sh\nnpm test\n```"));
  assert.equal(mixedCode[1].kind, "code");

  // Pure restore index helper picks the direct child whose bottom reveal lands closest to targetY.
  const uniformHeights = Array(10).fill(100);
  assert.equal(pickScrollRestoreIndex({ y: 0, viewportH: 400, contentH: 1148 }, uniformHeights, 10, 400, "split"), null);
  assert.equal(pickScrollRestoreIndex({ y: 350, viewportH: 400, contentH: 1148, topIdx: 3, mode: "split" }, uniformHeights, 10, 400, "split"), 6);
  // Across a mode/width switch where blocks became half as tall, topIdx=3 (top=206, targetY=186) lands closest on block 8 (166 vs 228).
  const widerHeights = Array(10).fill(50);
  const crossModeIdx = pickScrollRestoreIndex({ y: 350, viewportH: 400, contentH: 1148, topIdx: 3, mode: "split" }, widerHeights, 10, 400, "preview");
  assert.equal(crossModeIdx, 8);

  const trackHandleOf = (tree, id) => {
    const entry = walk(nodeOf, tree).find((x) => x.node.id === id);
    assert.ok(entry, `expected element #${id}`);
    const call = entry.node.calls.find(([m]) => m === "track_scroll");
    return call ? call[1][0] : undefined;
  };
  const callHandlerOf = (tree, id, method) => {
    const entry = walk(nodeOf, tree).find((x) => x.node.id === id);
    assert.ok(entry, `expected element #${id}`);
    const call = entry.node.calls.find(([m]) => m === method);
    assert.ok(call, `expected ${method} on #${id}`);
    return call[1][0];
  };

  // Markdown tab allocates only mdScroll and renders top-level blocks as direct children of md-${id}.
  const md = new EditorPart();
  md.init({ path: activePath, on: null, root: "/repo", space: "s1" }, cx);
  await waitFor(() => md.kind === "markdown");
  assert.ok(md.mdScroll, "markdown allocates mdScroll");
  assert.equal(md.mermaidScroll, null, "markdown does not allocate mermaidScroll");
  assert.equal(md.imageScroll, null, "markdown does not allocate imageScroll");
  const originalHandle = md.mdScroll;
  let released = 0;
  let simulatedOffsetY = 0;
  const scrolledTo = [];
  originalHandle.release = () => { released++; return true; };
  originalHandle.offset = () => ({ x: 0, y: simulatedOffsetY });
  originalHandle.viewport_size = () => ({ width: 500, height: 400 });
  originalHandle.content_size = () => ({ width: 500, height: 2700 });
  originalHandle.scroll_to_item = (idx) => { scrolledTo.push(idx); simulatedOffsetY = 600; };

  md.mode = "split";
  const initialTree = md.render(cx);
  assert.equal(trackHandleOf(initialTree, `md-${md.id}`), originalHandle);
  const mdContainer = walk(nodeOf, initialTree).find((x) => x.node.id === `md-${md.id}`)?.node;
  const chunkCount = mdContainer.children.length;
  assert.ok(chunkCount >= 3 && chunkCount <= 8, `long doc coalesced into coarse chunks (got ${chunkCount})`);
  assert.equal(mdContainer.calls.some(([m]) => m === "on_scroll_wheel"), false, "no per-tick JS wheel listener on scroll container");
  const firstBlock = walk(nodeOf, initialTree).find((x) => x.node.id === `md-blk-${md.id}-0`)?.node;
  assert.equal(firstBlock.calls.some(([m]) => m === "overflow_x_hidden"), false, "no per-block GPU clip mask");

  // Simulate layout measuring every chunk at 300px.
  for (let i = 0; i < chunkCount; i++) {
    callHandlerOf(initialTree, `md-blk-${md.id}-${i}`, "on_size_change")({ width: 460, height: 300 }, cx);
  }

  // User scrolls down to y = 900px; hiding the tab captures the scroll offset from GPUI's retained ScrollHandle.
  simulatedOffsetY = 900;

  // 1. Hide tab (render returns empty div) -> captures offset while hidden -> GPUI resets offset to 0 on remount -> returning restores via scroll_to_item.
  afterTimers.length = 0;
  tabActive = false;
  assert.equal(nodeOf(md.render(cx)).children.length, 0);
  afterTimers.filter((t) => t.ms === 0 && !t.cancelled).forEach((t) => t.fn(cx));
  assert.ok(md.savedMdScroll && md.savedMdScroll.y === 900, "hiding tab captures last scroll offset");
  simulatedOffsetY = 0;
  scrolledTo.length = 0;
  afterTimers.length = 0;
  tabActive = true;
  assert.equal(trackHandleOf(md.render(cx), `md-${md.id}`), originalHandle);
  const restoreTimer = afterTimers.find((t) => t.ms === 0 && !t.cancelled);
  assert.ok(restoreTimer, "remounting preview schedules deferred scroll restore");
  restoreTimer.fn(cx);
  assert.equal(scrolledTo.length, 1, "scroll_to_item called to restore position after tab switch");
  assert.ok(scrolledTo[0] > 0, "restores to a non-zero chunk index");
  // Settle verify timer.
  const verifyTimer = afterTimers.find((t) => t.ms === 60 && !t.cancelled);
  assert.ok(verifyTimer);
  verifyTimer.fn(cx);
  assert.equal(md.restoringMdScroll, false);

  // 2. Remount detected solely via on_size_change (when Herdr skips hidden render completely).
  simulatedOffsetY = 0;
  scrolledTo.length = 0;
  afterTimers.length = 0;
  const remountTree = md.render(cx);
  callHandlerOf(remountTree, `md-${md.id}`, "on_size_change")({ width: 500, height: 400 }, cx);
  const remountRestore = afterTimers.find((t) => t.ms === 0 && !t.cancelled);
  assert.ok(remountRestore, "on_size_change at offset 0 triggers restore even without hidden render");
  remountRestore.fn(cx);
  assert.equal(scrolledTo.length, 1);
  afterTimers.find((t) => t.ms === 60 && !t.cancelled)?.fn(cx);

  // 3. Switch split -> edit (unmounts preview) -> preview -> same ScrollHandle re-attached and scroll restored.
  simulatedOffsetY = 900;
  scrolledTo.length = 0;
  afterTimers.length = 0;
  const splitTree = md.render(cx);
  walk(nodeOf, splitTree).find((x) => x.node.id === "m-edit").node.onClick({}, cx);
  assert.equal(walk(nodeOf, md.render(cx)).some((x) => x.node.id === `md-${md.id}`), false);
  simulatedOffsetY = 0;
  const editTree = md.render(cx);
  walk(nodeOf, editTree).find((x) => x.node.id === "m-preview").node.onClick({}, cx);
  assert.equal(trackHandleOf(md.render(cx), `md-${md.id}`), originalHandle);
  afterTimers.filter((t) => t.ms === 0 && !t.cancelled).forEach((t) => t.fn(cx));
  assert.equal(scrolledTo.length, 1, "switching edit -> preview restores scroll position");
  afterTimers.filter((t) => t.ms === 60 && !t.cancelled).forEach((t) => t.fn(cx));

  // 4. Hibernate & wake -> ScrollHandle and savedMdScroll survive and restore after reload.
  tabActive = false;
  md.hiddenSince = Date.now() - HIBERNATE_MS - 1000;
  md.poll(cx);
  assert.equal(md.hibernated, true);
  assert.equal(released, 0, "hibernate keeps mdScroll alive");
  assert.equal(md.mdScroll, originalHandle);

  simulatedOffsetY = 0;
  scrolledTo.length = 0;
  tabActive = true;
  afterTimers.length = 0;
  md.render(cx);
  const wakeTimer = afterTimers.find((t) => t.ms === 0 && !t.cancelled);
  assert.ok(wakeTimer);
  wakeTimer.fn(cx);
  await flush();
  assert.equal(md.hibernated, false);
  afterTimers.length = 0;
  assert.equal(trackHandleOf(md.render(cx), `md-${md.id}`), originalHandle);
  afterTimers.filter((t) => t.ms === 0 && !t.cancelled).forEach((t) => t.fn(cx));
  assert.equal(scrolledTo.length, 1, "waking from hibernation restores scroll position");
  afterTimers.filter((t) => t.ms === 60 && !t.cancelled).forEach((t) => t.fn(cx));

  // 5. Scrolling back to top (y = 0) clears saved offset so later tab switches stay at top.
  simulatedOffsetY = 0;
  md.captureMdScroll();
  assert.equal(md.savedMdScroll.y, 0);
  tabActive = false;
  md.render(cx);
  scrolledTo.length = 0;
  afterTimers.length = 0;
  tabActive = true;
  md.render(cx);
  afterTimers.filter((t) => t.ms === 0 && !t.cancelled).forEach((t) => t.fn(cx));
  assert.equal(scrolledTo.length, 0, "no jump when user intentionally returned to top");

  // Close releases once and clears the reference.
  await md.close();
  await md.close();
  assert.equal(released, 1, "close releases mdScroll exactly once");
  assert.equal(md.mdScroll, null);

  // Standalone .mmd allocates only mermaidScroll; .svg allocates only imageScroll; plain .js allocates none.
  const mmd = new EditorPart();
  mmd.init({ path: "/repo/diagram.mmd", on: null, root: "/repo", space: "s1" }, cx);
  await waitFor(() => mmd.kind === "mermaid");
  assert.equal(mmd.mdScroll, null);
  assert.ok(mmd.mermaidScroll);
  assert.equal(mmd.imageScroll, null);
  mmd.mode = "preview";
  assert.equal(trackHandleOf(mmd.render(cx), `mmd-${mmd.id}`), mmd.mermaidScroll);
  await mmd.close();

  const svgPart = new EditorPart();
  svgPart.init({ path: "/repo/logo.svg", on: null, root: "/repo", space: "s1" }, cx);
  await waitFor(() => svgPart.kind === "svg");
  assert.equal(svgPart.mdScroll, null);
  assert.equal(svgPart.mermaidScroll, null);
  assert.ok(svgPart.imageScroll);
  svgPart.mode = "preview";
  assert.equal(trackHandleOf(svgPart.render(cx), `img-scroll-${svgPart.id}`), svgPart.imageScroll);
  await svgPart.close();

  const jsPart = new EditorPart();
  jsPart.init({ path: "/repo/index.js", on: null, root: "/repo", space: "s1" }, cx);
  await waitFor(() => jsPart.kind === "text");
  assert.equal(jsPart.mdScroll, null);
  assert.equal(jsPart.mermaidScroll, null);
  assert.equal(jsPart.imageScroll, null);
  await jsPart.close();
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

test("ade-tabs consolidates tabs, actions, panel-toggle, window buttons, and commands", async () => {
  const runs = [];
  const sharedMap = {
    "ade.actions": { list: [{ id: "a1", name: "Dev", command: "npm run dev", icon: "play", place: "tab" }], last: "a1" },
    "ade.space-order": ["s1", "s2"],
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
  const { default: Tabs, nodeOf } = await loadPanel("../mods/ade-tabs/main.js?consolidated=1", host);
  globalThis.__adePanelHost = host;
  const cx = context();
  const tabs = new Tabs();
  tabs.init({}, cx);
  const nodes = walk(nodeOf, tabs.render(cx));
  const ids = nodes.map((x) => x.node.id).filter(Boolean);
  for (const id of ["tab-t1", "tab-select-t1", "tab-strip", "tab-scroll", "close-t1", "tab-new", "action-run", "action-more", "panel-toggle", "minimize", "maximize", "close-window"]) {
    assert.ok(ids.includes(id), `consolidated top bar renders #${id}`);
  }
  const focusHandle = tabs.tabFocus;
  const closeFocusHandle = tabs.closeFocus;
  const scrollHandle = tabs.tabScroll;
  let focusReleases = 0;
  let closeFocusReleases = 0;
  const releaseFocus = focusHandle.release;
  const releaseCloseFocus = closeFocusHandle.release;
  focusHandle.release = () => { focusReleases++; return releaseFocus(); };
  closeFocusHandle.release = () => { closeFocusReleases++; return releaseCloseFocus(); };

  // Test command handling hosted in ade-tabs.
  nextCmdResolve("toggle-panel");
  await flush();
  assert.deepEqual(runs.pop(), ["layout.toggle", { id: "panel" }]);

  nextCmdResolve("next-space");
  await flush();
  assert.deepEqual(runs.pop(), ["space.select", { id: "s2" }]);

  nextCmdResolve("delete-action:a1");
  await flush();
  assert.deepEqual(sharedMap["ade.actions"].list, []);
  tabs.close();
  assert.equal(focusReleases, 1);
  assert.equal(closeFocusReleases, 1);
  assert.deepEqual(scrollHandle.calls.at(-1), ["release", []]);
  assert.equal(tabs.tabFocus, null);
  assert.equal(tabs.closeFocus, null);
  assert.equal(tabs.tabScroll, null);
  assert.equal(tabs.tabBounds.size, 0);
  assert.equal(tabs.contentBounds.size, 0);
});

test("ade-status consolidates status bar and runs adaptive ade-ports cadence", async () => {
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
  const { default: WorkspaceStatus, nodeOf } = await loadPanel("../mods/ade-status/main.js?consolidated=1", host);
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

test("ade-sidebar Spaces embeds Footer reusing agents.view and drops 500ms loop", async () => {
  const everyIntervals = [];
  const host = {
    spaces: () => [{ id: "s1", name: "app", active: true, folder: "/repo", tabs: [{ id: "t1", name: "Claude" }] }],
    panes: () => [{ pane: "p1", tab: "t1", cwd: "/repo" }],
    agents: () => [{ address: "t1", space: "s1", tab: "t1", pane: "p1", status: "blocked", focused: true, program: { name: "Claude" } }],
    terminals: () => [{ address: "t1", state: "live" }],
  };
  const { Spaces, nodeOf } = await loadPanel("../mods/ade-sidebar/views/spaces.js?embeddedfooter=1", host);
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
