// Regression tests for the layout/mod audit fixes: scroll containers, runtime crash guards,
// host command deduplication, editor ID uniqueness, and cross-platform URI/hook helpers.
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { loadPanel, context, walk } from "./panelHarness.mjs";
import { folderUri, uriPath } from "../mods/open-vscode/uri.js";
import { yamlScript, hookEnv } from "../mods/new-worktree/hooks.js";
import { yamlScript as psYamlScript, hookEnv as psHookEnv } from "../mods/project-settings/hooks.js";

globalThis.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };

async function listJsFiles(dir, out = []) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) await listJsFiles(full, out);
    else if (entry.name.endsWith(".js")) out.push(full);
  }
  return out;
}

test("no mod calls overflow_y_scrollbar() or overflow_x_scrollbar()", async () => {
  const root = join(import.meta.dirname, "..", "mods");
  const files = await listJsFiles(root);
  const hits = [];
  for (const file of files) {
    const src = await readFile(file, "utf8");
    const stripped = src.replace(/\/\/[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
    if (/\.overflow_[xy]_scrollbar\s*\(/.test(stripped)) hits.push(file);
  }
  assert.deepEqual(hits, [], `overflow_*_scrollbar() breaks GPUI scroll sizing: ${hits.join(", ")}`);
});

test("every mod import from fs/promises, gpui-kit, gpui-base, and herdr exists in Herdr d.ts", async () => {
  const repoRoot = join(import.meta.dirname, "..");
  const gpuiDts = await readFile(join(repoRoot, "mods/herdr-ade/gpui-kit.d.ts"), "utf8");
  const herdrDts = await readFile(join(repoRoot, "mods/herdr-ade/herdr.d.ts"), "utf8");

  const moduleExports = (text, modName) => {
    const start = text.indexOf(`declare module "${modName}" {`);
    assert.ok(start >= 0, `missing declare module "${modName}"`);
    let i = text.indexOf("{", start) + 1;
    let depth = 1;
    while (i < text.length && depth > 0) {
      if (text[i] === "{") depth += 1;
      else if (text[i] === "}") depth -= 1;
      i += 1;
    }
    const body = text.slice(text.indexOf("{", start) + 1, i - 1);
    const names = new Set();
    for (const m of body.matchAll(/export\s+(?:declare\s+)?(?:async\s+)?(?:function|const|let|var|class|interface|type|enum)\s+(\w+)/g)) {
      names.add(m[1]);
    }
    for (const m of body.matchAll(/export\s*\{([^}]+)\}/g)) {
      for (const item of m[1].split(",")) {
        const trimmed = item.trim();
        if (!trimmed) continue;
        names.add(trimmed.includes(" as ") ? trimmed.split(" as ").pop().trim() : trimmed);
      }
    }
    return names;
  };

  const allowed = {
    "fs/promises": moduleExports(gpuiDts, "fs/promises"),
    "gpui-kit": new Set([...moduleExports(gpuiDts, "gpui-kit"), "View"]),
    "gpui-base": moduleExports(gpuiDts, "gpui-base"),
    "herdr": new Set(
      [...herdrDts.matchAll(/export\s+(?:declare\s+)?(?:async\s+)?(?:function|const|let|var|class|interface|type|enum)\s+(\w+)/g)].map((m) => m[1]),
    ),
  };

  const files = await listJsFiles(join(repoRoot, "mods"));
  const missing = [];
  for (const file of files) {
    const src = await readFile(file, "utf8");
    for (const m of src.matchAll(/import\s*\{([^}]+)\}\s*from\s*["']([^"']+)["']/g)) {
      const mod = m[2];
      if (!allowed[mod]) continue;
      for (const raw of m[1].split(",")) {
        const trimmed = raw.trim();
        if (!trimmed) continue;
        const name = trimmed.split(/\s+as\s+/)[0].trim();
        if (!allowed[mod].has(name)) missing.push(`${file}: ${mod}.${name}`);
      }
    }
    for (const m of src.matchAll(/\bfs\.(\w+)\s*\(/g)) {
      if (!allowed["fs/promises"].has(m[1])) missing.push(`${file}: fs.${m[1]}()`);
    }
  }
  assert.deepEqual(missing, [], `unsupported Herdr runtime exports: ${missing.join(", ")}`);
});

test("Search.takeCommand does not shadow Search.prototype.command", async () => {
  const sharedState = { "herdr-ade.command": { name: "search", nonce: "n-1" } };
  const { Search } = await loadPanel("../mods/herdr-ade/parts/search.js", {
    shared: (k) => sharedState[k],
    setShared: (k, v) => { sharedState[k] = v; },
    spaces: () => [{ id: "s1", active: true, folder: "/repo", tabs: [] }],
  });
  const part = new Search();
  const cx = context();
  part.init({}, cx);
  assert.equal(typeof part.command, "function");
  part.takeCommand(cx);
  assert.equal(typeof part.command, "function", "takeCommand must not overwrite Search.prototype.command");
  assert.equal(part.lastCommandNonce, "n-1");
  assert.doesNotThrow(() => part.command("search", cx));
});

test("non-Host HerdrAde parts skip TAB_COMMANDS when ade-host is mounted in layout", async () => {
  const runs = [];
  const sharedState = {};
  const queue = ["search"];
  const { default: HerdrAde } = await loadPanel("../mods/herdr-ade/main.js?dedup=1", {
    nextCommand: () => (queue.length ? Promise.resolve(queue.shift()) : new Promise(() => {})),
    layout: () => ({ id: "root", children: [{ id: "ade-host" }] }),
    run: (name, args) => { runs.push([name, args]); },
    setShared: (k, v) => { sharedState[k] = v; },
    shared: (k) => sharedState[k],
    props: () => ({ part: "files" }),
  });
  const view = new HerdrAde();
  view.init({ part: "files" }, context());
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(runs, [], "files copy should let ade-host handle TAB_COMMANDS");
  assert.equal(sharedState["herdr-ade.command"], undefined);
});

test("EditorPart gives split instances distinct IDs and defers handleRequest out of render()", async () => {
  const sharedState = {
    "herdr-ade.editorRequest": { key: ":/repo/a.js", action: "save", nonce: "req-1" },
  };
  const { EditorPart } = await loadPanel("../mods/herdr-ade/parts/editor.js?unique=1", {
    shared: (k) => sharedState[k],
    setShared: (k, v) => { sharedState[k] = v; },
    readTextFile: async () => "hello\nworld\n",
  });

  let notifyCount = 0;
  let scheduled = 0;
  const cx = {
    ...context(),
    notify() { notifyCount += 1; },
    timer: {
      after: (_ms, fn) => { scheduled += 1; cx._pending = fn; return { cancel() {} }; },
      every: () => ({ cancel() {} }),
    },
  };

  const a = new EditorPart();
  const b = new EditorPart();
  a.init({ path: "/repo/a.js", on: null, root: "/repo", space: "s1" }, cx);
  b.init({ path: "/repo/a.js", on: null, root: "/repo", space: "s1" }, cx);
  await new Promise((r) => setTimeout(r, 10));

  assert.notEqual(a.id, b.id, "two editor copies of the same file must have distinct GPUI scroll IDs");
  assert.equal(a.recoveryKey, b.recoveryKey, "recoveryKey stays deterministic per file");

  const beforeNotify = notifyCount;
  const beforeSched = scheduled;
  a.render(cx);
  assert.equal(notifyCount, beforeNotify, "render() must not synchronously call cx.notify() for editorRequest");
  assert.ok(scheduled > beforeSched, "handleRequest should be deferred via cx.timer.after(0, ...)");
});

test("Files, Review, Finder, Spaces, Agents, and ProjectSettings render native scroll + paired Scrollbar", async () => {
  const cx = context();

  const { Files, nodeOf: filesNode } = await loadPanel("../mods/herdr-ade/parts/files.js?scroll=1", {
    spaces: () => [{ id: "s1", active: true, folder: "/repo", tabs: [] }],
  });
  const files = new Files();
  files.init({}, cx);
  const filesNodes = walk(filesNode, files.render(cx));
  assert.ok(filesNodes.some((x) => x.node.id === "files-tree" && x.node.calls.some(([m]) => m === "overflow_y_scroll")));
  assert.ok(filesNodes.some((x) => x.node.tag === "scrollbar" && x.node.id === "vertical:files-tree"));

  const { Review, nodeOf: revNode } = await loadPanel("../mods/herdr-ade/parts/review.js?scroll=1", {});
  const review = new Review();
  review.init({}, cx);
  const revNodes = walk(revNode, review.render(cx));
  assert.ok(revNodes.some((x) => x.node.id === "review-list" && x.node.calls.some(([m]) => m === "overflow_y_scroll")));
  assert.ok(revNodes.some((x) => x.node.tag === "scrollbar" && x.node.id === "vertical:review-list"));

  const { Finder, nodeOf: finNode } = await loadPanel("../mods/herdr-ade/parts/finder.js?scroll=1", {
    spaces: () => [{ id: "s1", active: true, folder: "/repo", tabs: [] }],
  });
  const finder = new Finder();
  finder.init({}, cx);
  const finNodes = walk(finNode, finder.render(cx));
  assert.ok(finNodes.some((x) => x.node.id === "finder-list" && x.node.calls.some(([m]) => m === "overflow_y_scroll")));
  assert.ok(finNodes.some((x) => x.node.tag === "scrollbar" && x.node.id === "vertical:finder-list"));

  const { Spaces, nodeOf: spNode } = await loadPanel("../mods/better-sidebar/views/spaces.js?scroll=1", {
    spaces: () => [{ id: "s1", name: "app", active: true, folder: "/repo", tabs: [] }],
  });
  const spacesView = new Spaces();
  spacesView.init({}, cx);
  const spNodes = walk(spNode, spacesView.render(cx));
  assert.ok(spNodes.some((x) => x.node.id === "spaces-list" && x.node.calls.some(([m]) => m === "overflow_y_scroll")));
  assert.ok(spNodes.some((x) => x.node.tag === "scrollbar" && x.node.id === "vertical:spaces-list"));

  const { Agents, nodeOf: agNode } = await loadPanel("../mods/better-sidebar/views/agents.js?scroll=1", {
    agents: () => [],
  });
  const agentsView = new Agents();
  agentsView.init({}, cx);
  const agNodes = walk(agNode, agentsView.render(cx));
  assert.ok(agNodes.some((x) => x.node.id === "ag-list" && x.node.calls.some(([m]) => m === "overflow_y_scroll")));
  assert.ok(agNodes.some((x) => x.node.tag === "scrollbar" && x.node.id === "vertical:ag-list"));

  const { default: ProjectSettings, nodeOf: psNode } = await loadPanel("../mods/project-settings/main.js?scroll=1", {
    props: () => ({ folder: "/repo", overlay: "ov1" }),
  });
  const psView = new ProjectSettings();
  psView.init({}, cx);
  const psNodes = walk(psNode, psView.render(cx));
  assert.ok(psNodes.some((x) => x.node.id === "ps-body" && x.node.calls.some(([m]) => m === "overflow_y_scroll")));
  assert.ok(psNodes.some((x) => x.node.tag === "scrollbar" && x.node.id === "vertical:ps-body"));
});

test("open-vscode uri helpers handle WSL authority, UNC paths, and drive letters", () => {
  assert.equal(uriPath("C:\\Users\\dev\\my app"), "/C:/Users/dev/my%20app");
  assert.equal(uriPath("\\\\wsl$\\Ubuntu\\home\\dev"), "//wsl%24/Ubuntu/home/dev");
  assert.equal(folderUri("/home/dev/repo", { kind: "wsl", distro: "Ubuntu" }), "vscode-remote://wsl+Ubuntu/home/dev/repo");
  assert.equal(folderUri("/home/dev/repo", "devbox"), "vscode-remote://ssh-remote+devbox/home/dev/repo");
});

test("hooks.js yamlScript ignores nested setup: keys and normalizes Windows slashes in hookEnv", () => {
  const yaml = [
    "scripts:",
    "  other: |",
    "    echo hi",
    "    setup: not-a-script",
    "  setup: |",
    "    pnpm install",
    "    pnpm build",
  ].join("\n");
  assert.equal(yamlScript(yaml), "pnpm install\npnpm build");
  assert.equal(psYamlScript(yaml), "pnpm install\npnpm build");

  const env = hookEnv("C:\\repos\\my-app", "C:\\worktrees\\feat-1");
  assert.deepEqual(env, [
    "HERDR_ROOT_PATH=C:\\repos\\my-app",
    "HERDR_WORKTREE_PATH=C:\\worktrees\\feat-1",
    "HERDR_WORKSPACE_NAME=feat-1",
    "ORCA_ROOT_PATH=C:\\repos\\my-app",
    "ORCA_WORKTREE_PATH=C:\\worktrees\\feat-1",
    "ORCA_WORKSPACE_NAME=feat-1",
    "CONDUCTOR_ROOT_PATH=C:\\repos\\my-app",
  ]);
  assert.deepEqual(psHookEnv("C:\\repos\\my-app", "C:\\worktrees\\feat-1"), env);
});

test("new-worktree/git.js tilde respects path boundaries and indexPRsByIssue indexes PR links", async () => {
  const { tilde, indexPRsByIssue } = await loadPanel("../mods/new-worktree/git.js?util=1", {});
  assert.equal(tilde("/home/alice/repo", "/home/alice"), "~/repo");
  assert.equal(tilde("/home/alice2/repo", "/home/alice"), "/home/alice2/repo");
  assert.equal(tilde("C:\\Users\\alice\\repo", "C:\\Users\\alice"), "~/repo");
  assert.equal(tilde("/repo", null), "/repo");

  const prs = [
    { number: 10, headRefName: "feat/x", body: "", closingIssuesReferences: [{ number: 1 }] },
    { number: 11, headRefName: "fix/y", body: "Fixes #2", closingIssuesReferences: [] },
    { number: 12, headRefName: "dev/feat/3", body: "", closingIssuesReferences: [] },
  ];
  const issues = [
    { number: 1, title: "One" },
    { number: 2, title: "Two" },
    { number: 3, title: "Three" },
    { number: 4, title: "Four" },
  ];
  const map = indexPRsByIssue(prs, issues, (i) => `dev/feat/${i.number}`);
  assert.equal(map.get(1)?.number, 10);
  assert.equal(map.get(2)?.number, 11);
  assert.equal(map.get(3)?.number, 12);
  assert.equal(map.get(4), undefined);
});

test("better-sidebar Spaces click-to-select and drag-to-reorder survive capture-phase on_window_mouse_up", async () => {
  const runs = [];
  const spaceList = [
    { id: "s1", name: "proj-a", active: true, folder: "/repo-a", tabs: [] },
    { id: "s2", name: "proj-b", active: false, folder: "/repo-b", tabs: [] },
  ];
  const { Spaces, nodeOf } = await loadPanel("../mods/better-sidebar/views/spaces.js?select=1", {
    spaces: () => spaceList,
    panes: () => [],
    run: (name, args) => { runs.push([name, args]); },
  });

  const pendingTimers = [];
  const makeCx = () => ({
    ...context(),
    stop_propagation() {},
    notify() {},
    timer: {
      after: (_ms, fn) => {
        const entry = { fn, cancelled: false };
        pendingTimers.push(entry);
        return { cancel() { entry.cancelled = true; } };
      },
      every: () => ({ cancel() {} }),
    },
  });
  const flushTimers = () => {
    while (pendingTimers.length) {
      const entry = pendingTimers.shift();
      if (!entry.cancelled) entry.fn(makeCx());
    }
  };

  const view = new Spaces();
  view.init({}, makeCx());
  const nodes = walk(nodeOf, view.render(makeCx()));
  const callOf = (node, name, button) =>
    node.calls.find(([m, args]) => m === name && (button === undefined || args[0] === button))?.[1]?.at(-1);

  const winUpNode = nodes.find((x) => x.node.calls.some(([m, args]) => m === "on_window_mouse_up" && args[0] === "left"));
  const row1 = nodes.find((x) => x.node.id === "space-s1");
  const row2 = nodes.find((x) => x.node.id === "space-s2");
  assert.ok(winUpNode && row1 && row2, "expected window mouse-up container and both space rows");

  const winMouseUp = callOf(winUpNode.node, "on_window_mouse_up", "left");

  // 1. Normal click on second project: on_window_mouse_up fires BEFORE row on_mouse_up.
  callOf(row2.node, "on_mouse_down", "left")({}, makeCx());
  winMouseUp({}, makeCx());
  callOf(row2.node, "on_mouse_up", "left")({}, makeCx());
  flushTimers();
  assert.deepEqual(runs, [["space.select", { id: "s2" }]]);
  assert.equal(view.pressed, null);

  // 2. Drag project 1 onto project 2: on_window_mouse_up fires BEFORE row2 on_mouse_up.
  runs.length = 0;
  callOf(row1.node, "on_mouse_down", "left")({}, makeCx());
  callOf(row2.node, "on_mouse_move")({ pressed_button: "left" }, makeCx());
  winMouseUp({}, makeCx());
  callOf(row2.node, "on_mouse_up", "left")({}, makeCx());
  flushTimers();
  assert.deepEqual(runs, [["space.move", { id: "s1", index: 2 }]]);
  assert.equal(view.pressed, null);
  assert.equal(view.dragging, false);

  // 3. Release outside sidebar: only on_window_mouse_up fires, deferred timer clears drag state.
  runs.length = 0;
  callOf(row1.node, "on_mouse_down", "left")({}, makeCx());
  callOf(row2.node, "on_mouse_move")({ pressed_button: "left" }, makeCx());
  assert.equal(view.pressed, "s1");
  winMouseUp({}, makeCx());
  assert.equal(view.pressed, "s1", "must not clear press synchronously before bubble phase");
  flushTimers();
  assert.equal(view.pressed, null);
  assert.equal(view.dragging, false);
  assert.deepEqual(runs, []);
});

test("my-tabs drag-to-reorder survives capture-phase on_window_mouse_up", async () => {
  const runs = [];
  const spaceList = [
    {
      id: "s1",
      name: "proj-a",
      active: true,
      folder: "/repo-a",
      tabs: [
        { id: "t1", name: "tab-1", active: true },
        { id: "t2", name: "tab-2", active: false },
      ],
    },
  ];
  const { default: Tabs, nodeOf } = await loadPanel("../mods/my-tabs/main.js?drag=1", {
    spaces: () => spaceList,
    panes: () => [],
    run: (name, args) => { runs.push([name, args]); },
  });

  const pendingTimers = [];
  const makeCx = () => ({
    ...context(),
    stop_propagation() {},
    notify() {},
    timer: {
      after: (_ms, fn) => {
        const entry = { fn, cancelled: false };
        pendingTimers.push(entry);
        return { cancel() { entry.cancelled = true; } };
      },
      every: () => ({ cancel() {} }),
    },
  });
  const flushTimers = () => {
    while (pendingTimers.length) {
      const entry = pendingTimers.shift();
      if (!entry.cancelled) entry.fn(makeCx());
    }
  };

  const view = new Tabs();
  view.init({}, makeCx());
  const nodes = walk(nodeOf, view.render(makeCx()));
  const callOf = (node, name, button) =>
    node.calls.find(([m, args]) => m === name && (button === undefined || args[0] === button))?.[1]?.at(-1);

  const winUpNode = nodes.find((x) => x.node.calls.some(([m, args]) => m === "on_window_mouse_up" && args[0] === "left"));
  const tab1 = nodes.find((x) => x.node.id === "tab-t1");
  const tab2 = nodes.find((x) => x.node.id === "tab-t2");
  assert.ok(winUpNode && tab1 && tab2);

  const winMouseUp = callOf(winUpNode.node, "on_window_mouse_up", "left");

  // Drag tab 1 onto tab 2 with capture-phase on_window_mouse_up firing first.
  callOf(tab1.node, "on_mouse_down", "left")({ click_count: 1 }, makeCx());
  winMouseUp({}, makeCx());
  callOf(tab2.node, "on_mouse_up", "left")({}, makeCx());
  flushTimers();
  assert.deepEqual(runs, [["tab.move", { id: "t1", index: 2 }]]);
  assert.equal(view.pressed, null);

  // Release outside tabs clears pressed state on next tick.
  runs.length = 0;
  callOf(tab1.node, "on_mouse_down", "left")({ click_count: 1 }, makeCx());
  winMouseUp({}, makeCx());
  flushTimers();
  assert.equal(view.pressed, null);
  assert.deepEqual(runs, []);
});
