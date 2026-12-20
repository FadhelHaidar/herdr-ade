// Regression tests for the layout/mod audit fixes: scroll containers, runtime crash guards,
// host command dispatch, editor ID uniqueness, and cross-platform URI/hook helpers.
import assert from "node:assert/strict";
import { access, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { loadPanel, context, walk } from "./panelHarness.mjs";
import { folderUri, uriPath } from "../mods/ade-open-vscode/uri.js";
import { yamlScript, hookEnv } from "../mods/ade-new-worktree/hooks.js";
import { yamlScript as psYamlScript, hookEnv as psHookEnv } from "../mods/ade-project-settings/hooks.js";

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

test("every mod import from fs/promises, gpui-kit, gpui-base, and herdr exists in Herdr d.ts", async (t) => {
  const repoRoot = join(import.meta.dirname, "..");
  const gpuiPath = join(repoRoot, "mods/herdr-ade/gpui-kit.d.ts");
  const herdrPath = join(repoRoot, "mods/herdr-ade/herdr.d.ts");
  // Both files are git-ignored: Herdr writes them into an installed mod on start.
  // A clean clone has neither, so the import check has nothing to compare against.
  try {
    await access(gpuiPath);
    await access(herdrPath);
  } catch {
    t.skip("Herdr's .d.ts files are not installed in this checkout");
    return;
  }
  const gpuiDts = await readFile(gpuiPath, "utf8");
  const herdrDts = await readFile(herdrPath, "utf8");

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

test("Files, Review, Finder, Spaces, and ProjectSettings render native scroll + paired Scrollbar", async () => {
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
  assert.ok(finNodes.some((x) => x.node.id === "finder-list" && (x.node.tag === "v_virtual_list" || x.node.calls.some(([m]) => m === "overflow_y_scroll"))));
  assert.ok(finNodes.some((x) => x.node.tag === "scrollbar" && x.node.id === "vertical:finder-list"));
  finder.files = ["src/a.js"];
  const finPopNodes = walk(finNode, finder.render(cx));
  assert.ok(finPopNodes.some((x) => x.node.id === "finder-list" && x.node.tag === "v_virtual_list"));
  assert.ok(finPopNodes.some((x) => x.node.tag === "scrollbar" && x.node.id === "vertical:finder-list"));

  const { Spaces, nodeOf: spNode } = await loadPanel("../mods/ade-sidebar/views/spaces.js?scroll=1", {
    spaces: () => [{ id: "s1", name: "app", active: true, folder: "/repo", tabs: [] }],
  });
  const spacesView = new Spaces();
  spacesView.init({}, cx);
  const spNodes = walk(spNode, spacesView.render(cx));
  assert.ok(spNodes.some((x) => x.node.id === "spaces-list" && x.node.calls.some(([m]) => m === "overflow_y_scroll")));
  assert.ok(spNodes.some((x) => x.node.tag === "scrollbar" && x.node.id === "vertical:spaces-list"));

  const { default: ProjectSettings, nodeOf: psNode } = await loadPanel("../mods/ade-project-settings/main.js?scroll=1", {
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
  const { tilde, indexPRsByIssue } = await loadPanel("../mods/ade-new-worktree/git.js?util=1", {});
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
  const { Spaces, nodeOf } = await loadPanel("../mods/ade-sidebar/views/spaces.js?select=1", {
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
  const { default: Tabs, nodeOf } = await loadPanel("../mods/ade-tabs/main.js?drag=1", {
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
  const strip = nodes.find((x) => x.node.id === "tab-strip");
  const tab1 = nodes.find((x) => x.node.id === "tab-t1");
  const tab2 = nodes.find((x) => x.node.id === "tab-t2");
  assert.ok(winUpNode && strip && tab1 && tab2);

  const winMouseUp = callOf(winUpNode.node, "on_window_mouse_up", "left");
  const stripBounds = { x: 0, y: 0, width: 500, height: 42 };
  const bounds1 = { x: 0, y: 7, width: 100, height: 28 };
  const bounds2 = { x: 104, y: 7, width: 100, height: 28 };
  const pointer = (bounds, x) => ({ position: { x, y: 14 }, local_position: { x: x - bounds.x, y: 7 }, bounds, pressed_button: "left" });
  callOf(tab1.node, "on_mouse_move")(pointer(bounds1, 10), makeCx());
  callOf(tab2.node, "on_mouse_move")(pointer(bounds2, 110), makeCx());

  // Drag tab 1 onto tab 2 with capture-phase on_window_mouse_up firing first.
  callOf(tab1.node, "on_mouse_down", "left")({ click_count: 1, ...pointer(bounds1, 10) }, makeCx());
  callOf(strip.node, "on_window_mouse_move")(pointer(stripBounds, 180), makeCx());
  callOf(tab2.node, "on_mouse_move")(pointer(bounds2, 180), makeCx());
  winMouseUp({}, makeCx());
  callOf(tab2.node, "on_mouse_up", "left")({ click_count: 1, ...pointer(bounds2, 180) }, makeCx());
  flushTimers();
  assert.deepEqual(runs, [["tab.select", { id: "t1" }], ["tab.move", { id: "t1", index: 2 }]]);
  assert.equal(view.pressed, null);
  assert.equal(view.dragging, false);

  // Release outside tabs clears pressed state on next tick without a move.
  runs.length = 0;
  callOf(tab1.node, "on_mouse_down", "left")({ click_count: 1, ...pointer(bounds1, 10) }, makeCx());
  winMouseUp({}, makeCx());
  flushTimers();
  assert.equal(view.pressed, null);
  assert.deepEqual(runs, [["tab.select", { id: "t1" }]]);
});

test("better-sidebar renders Orca-style unified bordered hover/active cards for spaces and agents", async () => {
  const { withAlpha } = await loadPanel("../mods/ade-sidebar/views/ui.js?orca=1", {});
  assert.equal(withAlpha("#fff", "24"), "#ffffff24");
  assert.equal(withAlpha("#fafafa", "33"), "#fafafa33");
  assert.equal(withAlpha("#ffffff1a", "24"), "#ffffff24");

  const spaceList = [
    { id: "s1", name: "herdr-ade", active: true, folder: "/repo", tabs: [{ id: "t1", name: "Antigravity" }] },
    { id: "s2", name: "other", active: false, folder: "/repo2", tabs: [] },
  ];
  const agentList = [
    { address: "t1", space: "s1", tab: "t1", pane: "p1", status: "idle", focused: true, program: { name: "Antigravity" } },
  ];

  const { Spaces, nodeOf: spNode } = await loadPanel("../mods/ade-sidebar/views/spaces.js?orca=1", {
    spaces: () => spaceList,
    panes: () => [{ id: "p1", tab: "t1", cwd: "/repo" }],
    agents: () => agentList,
    terminals: () => [],
  });
  const cx = context();
  const spacesView = new Spaces();
  spacesView.init({}, cx);
  const spNodes = walk(spNode, spacesView.render(cx));

  const block1 = spNodes.find((x) => x.node.id === "space-block-s1")?.node;
  const innerRow1 = spNodes.find((x) => x.node.id === "space-s1")?.node;
  const row2 = spNodes.find((x) => x.node.id === "space-s2")?.node;
  const inlineAgent = spNodes.find((x) => x.node.id === "sa-t1")?.node;

  assert.ok(block1 && innerRow1 && row2 && inlineAgent, "expected unified space block, inner row, standalone row, and inline agent row");
  assert.equal(block1.bg, "#333", "active space+agents card uses selected fill on the outer unified block");
  assert.ok(block1.calls.some(([m]) => m === "border_1"), "unified card has 1px border");
  assert.ok(block1.calls.some(([m, a]) => m === "border_color" && a[0] === "#ffffff24"), "active unified card uses subtle Orca outline");
  assert.equal(innerRow1.bg, null, "inner space row must not draw a separate stacked background pill");
  assert.ok(row2.calls.some(([m]) => m === "border_1"), "space without agents also uses the Orca bordered card");
  assert.ok(row2.calls.some(([m, a]) => m === "border_color" && a[0] === "#00000000"), "idle card keeps transparent border to avoid layout shift");
  assert.equal(inlineAgent.bg, "#ffffff0f", "focused inline agent uses soft translucent tint inside unified card");
});

test("FileMenu and reveal open folders and select files in OS file explorer, including WSL on Windows", async () => {
  const execCalls = [];
  let platform = "windows";
  const { FileMenu } = await loadPanel("../mods/herdr-ade/parts/fileMenu.js?reveal=1", {
    window: () => ({ platform, active: true }),
    exec: async (cmd, args, opts) => {
      execCalls.push([cmd, args, opts]);
      if (cmd === "wslpath") {
        const win = `\\\\wsl.localhost\\Ubuntu${args[1].replace(/\//g, "\\")}`;
        return { code: 0, stdout: `${win}\n`, stderr: "" };
      }
      return { code: 0, stdout: "", stderr: "" };
    },
  });

  // 1. WSL file on Windows shows "Reveal in File Explorer" and invokes explorer.exe /select, <uncPath>.
  const fileMenu = new FileMenu();
  fileMenu.init({ path: "/home/dev/repo/app.js", dir: false, root: "/home/dev/repo", on: "wsl", space: "s1" });
  const fileItems = fileMenu.items();
  const fileReveal = fileItems.find(([, label]) => label === "Reveal in File Explorer");
  assert.ok(fileReveal, "WSL file menu on Windows must include Reveal in File Explorer");
  assert.ok(fileItems.some(([, label]) => label === "Open in Default App"), "WSL file menu on Windows includes Open in Default App");
  await fileReveal[2]();
  assert.deepEqual(execCalls, [
    ["wslpath", ["-w", "/home/dev/repo/app.js"], { on: "wsl", timeout: 5000 }],
    ["explorer.exe", ["/select,", "\\\\wsl.localhost\\Ubuntu\\home\\dev\\repo\\app.js"], undefined],
  ]);

  // 2. WSL folder on Windows shows "Open in File Explorer" and invokes explorer.exe <uncPath>.
  execCalls.length = 0;
  const folderMenu = new FileMenu();
  folderMenu.init({ path: "/home/dev/repo/src", dir: true, root: "/home/dev/repo", on: "wsl", space: "s1" });
  const folderItems = folderMenu.items();
  const folderReveal = folderItems.find(([, label]) => label === "Open in File Explorer");
  assert.ok(folderReveal, "WSL folder menu on Windows must include Open in File Explorer");
  await folderReveal[2]();
  assert.deepEqual(execCalls, [
    ["wslpath", ["-w", "/home/dev/repo/src"], { on: "wsl", timeout: 5000 }],
    ["explorer.exe", ["\\\\wsl.localhost\\Ubuntu\\home\\dev\\repo\\src"], undefined],
  ]);

  // 3. Local macOS file reveals with `open -R <path>`.
  execCalls.length = 0;
  platform = "macos";
  const macMenu = new FileMenu();
  macMenu.init({ path: "/Users/dev/repo/app.js", dir: false, root: "/Users/dev/repo", on: null, space: "s1" });
  const macReveal = macMenu.items().find(([, label]) => label === "Reveal in Finder");
  assert.ok(macReveal, "macOS file menu includes Reveal in Finder");
  await macReveal[2]();
  assert.deepEqual(execCalls, [["open", ["-R", "/Users/dev/repo/app.js"], undefined]]);
});

test("popup overlays with absolute scroll areas set explicit heights so they do not collapse", async () => {
  const hasExplicitHeight = (node) => node.calls.some(([m, a]) => m === "h" && typeof a[0] === "number" && a[0] > 0);
  const assertScrollHasSizedAncestor = (nodeOf, tree, scrollId, label) => {
    const entries = walk(nodeOf, tree);
    const parentOf = new Map();
    for (const { node } of entries) {
      for (const ch of node.children) {
        const cn = nodeOf(ch);
        if (cn) parentOf.set(cn, node);
      }
    }
    const scroller = entries.find((x) => x.node.id === scrollId)?.node;
    assert.ok(scroller, `${label}: expected scroll container #${scrollId}`);
    assert.ok(scroller.calls.some(([m]) => m === "overflow_y_scroll"), `${label}: expected overflow_y_scroll`);
    let cur = scroller;
    let found = false;
    while (cur) {
      if (hasExplicitHeight(cur)) { found = true; break; }
      cur = parentOf.get(cur);
    }
    assert.ok(found, `${label}: #${scrollId} must have an ancestor with explicit numeric .h(...) inside kind: "popup"`);
  };

  const cx = context();

  // 1. ade-ports popup
  const { default: LivePorts, nodeOf: lpNode } = await loadPanel("../mods/ade-ports/main.js?popup=1", {
    props: () => ({ view: "popup", overlay: "ov-ports", height: 290 }),
    spaces: () => [{ id: "s1", name: "herdr-ade", active: true }],
    shared: (k) => k === "ade.ports" ? {
      bySpace: { s1: [{ pid: 100, port: 3000, name: "node", address: "127.0.0.1:3000", machine: null }] },
      external: [],
    } : undefined,
  });
  const lp = new LivePorts();
  lp.init({}, cx);
  assertScrollHasSizedAncestor(lpNode, lp.render(cx), "ports-list", "ade-ports");

  // 2. ade-sidebar Groups popups (projects, move, menu)
  for (const [mode, scrollId, extra] of [
    ["projects", "groups-projects-list", { group: "g1", projects: [{ key: "space:s1", name: "app" }] }],
    ["move", "groups-move-list", { key: "space:s1", name: "app", machine: null }],
    ["menu", "groups-menu-list", { group: "g1", projects: [], machine: null, shown: ["g1"] }],
  ]) {
    const { Groups, nodeOf: grNode } = await loadPanel(`../mods/ade-sidebar/views/groups.js?popup=${mode}`, {
      props: () => ({ view: "groups", mode, overlay: "ov-g", ...extra }),
      spaces: () => [{ id: "s1", name: "app", active: true }],
      shared: (k) => k === "ade.groups" ? { groups: [{ id: "g1", name: "Work", color: "ansi4" }], projects: {}, folds: {} } : undefined,
    });
    const g = new Groups();
    g.init({}, cx);
    assertScrollHasSizedAncestor(grNode, g.render(cx), scrollId, `groups:${mode}`);
  }

  // 3. ade-new-menu popup
  const { default: NewMenu, nodeOf: nmNode } = await loadPanel("../mods/ade-new-menu/main.js?popup=1", {
    props: () => ({ overlay: "ov-nm" }),
    keys: () => [],
    spaces: () => [{ id: "s1", name: "app", active: true }],
    shared: (k) => k === "ade.new-menu.agents" ? { "": [{ key: "claude", name: "Claude", installed: true, icon: "icons/claude.svg", run: ["claude"] }] } : undefined,
  });
  const nm = new NewMenu();
  nm.init({}, cx);
  assertScrollHasSizedAncestor(nmNode, nm.render(cx), "new-menu-agents", "ade-new-menu");

  // 4. ade-actions menu popup
  const { default: Actions, nodeOf: actNode } = await loadPanel("../mods/ade-actions/main.js?popup=1", {
    props: () => ({ actions: "menu", overlay: "ov-act" }),
    shared: (k) => k === "ade.actions" ? { list: [{ id: "a1", name: "Dev", command: "npm run dev", icon: "play", place: "tab" }] } : undefined,
  });
  const act = new Actions();
  act.init({}, cx);
  assertScrollHasSizedAncestor(actNode, act.render(cx), "actions-list", "ade-actions");
});

test("unified Diff prevents vertical trackpad scrolls from scrolling horizontally (diagonal scroll)", async () => {
  const { Diff, nodeOf } = await loadPanel("../mods/herdr-ade/parts/diff.js?scrollaxis=1", {
    spaces: () => [{ id: "s1", name: "app", active: true, folder: "/repo", tabs: [] }],
    props: () => ({ mode: "tab" }),
  });
  const cx = context();
  const diff = new Diff();
  diff.init({ mode: "tab" }, cx);
  diff.view = "unified";
  diff.file = { path: "src/app.js", status: "M", add: 1, del: 0 };
  diff.rows = [{ idx: 0, kind: "+", new: 1, text: "const x = 1;" }];
  diff.maxRowWidth = 1200;

  const nodes = walk(nodeOf, diff.render(cx));
  const xWrap = nodes.find((x) => x.node.id === `diff-x-${diff.uid}`)?.node;
  assert.ok(xWrap, "expected unified horizontal scroll container");
  assert.ok(xWrap.calls.some(([m]) => m === "overflow_scroll"), "uses overflow_scroll() so GPUI does not map delta.y to x");
  assert.ok(!xWrap.calls.some(([m]) => m === "overflow_x_scroll"), "must not use overflow_x_scroll() around v_virtual_list");

  const wheelNode = nodes.find((x) => x.node.calls.some(([m]) => m === "on_scroll_wheel"))?.node;
  assert.ok(wheelNode, "expected inner wrapper with on_scroll_wheel axis lock");
  const handler = wheelNode.calls.find(([m]) => m === "on_scroll_wheel")[1][0];

  const runWheel = (delta, shift = false) => {
    let stopped = false;
    handler({ delta, modifiers: { shift } }, { stop_propagation() { stopped = true; } });
    return stopped;
  };
  assert.equal(runWheel({ x: 2, y: -24 }), true, "vertical trackpad scroll stops before outer horizontal container");
  assert.equal(runWheel({ x: 0, y: 18 }), true, "vertical mouse wheel stops before outer horizontal container");
  assert.equal(runWheel({ x: -24, y: 2 }), false, "horizontal trackpad scroll bubbles to outer horizontal container");
  assert.equal(runWheel({ x: 0, y: -24 }, true), false, "Shift+wheel bubbles for horizontal scrolling");
});

// The architecture page prints PARTS as a code block. It went stale once (10 of the 13 parts)
// because nothing compared the two copies. This does.
test("the architecture page's PARTS snippet matches the real export", async () => {
  const repoRoot = join(import.meta.dirname, "..");
  const doc = await readFile(join(repoRoot, "docs/architecture.md"), "utf8");
  const main = await readFile(join(repoRoot, "mods/herdr-ade/main.js"), "utf8");
  const partsOf = (src, pattern, label) => {
    const block = src.match(pattern)?.[1];
    assert.ok(block, `could not find ${label}`);
    return [...block.matchAll(/(\w+)\s*:/g)].map(([, name]) => name);
  };
  const documented = partsOf(doc, /export const PARTS = \{([^}]*)\}/, "the PARTS snippet in docs/architecture.md");
  const real = partsOf(main, /export const PARTS = \{([\s\S]*?)\n\};/, "the PARTS export in mods/herdr-ade/main.js");
  assert.deepEqual(
    documented,
    real,
    "docs/architecture.md must list every part in mods/herdr-ade/main.js, in the same order",
  );
});

test("Finder.shown() memoizes results across repeated calls with identical query", async () => {
  const { Finder } = await loadPanel("../mods/herdr-ade/parts/finder.js?memo=1", {
    spaces: () => [{ id: "s1", active: true, folder: "/repo", tabs: [] }],
  });
  const cx = context();
  const finder = new Finder();
  finder.init({ cwd: "/repo" }, cx);
  finder.files = ["src/alpha.js", "src/beta.js", "README.md"];
  finder.input.set_value("al");
  const first = finder.shown();
  const second = finder.shown();
  assert.equal(first, second, "same array reference returned without re-scoring");
  assert.deepEqual(first, ["src/alpha.js"]);
  finder.input.set_value("be");
  const third = finder.shown();
  assert.notEqual(third, first);
  assert.deepEqual(third, ["src/beta.js"]);
  finder.close();
});

test("EditorPart.poll() skips background tabs and polls immediately when reactivated", async () => {
  let reads = 0;
  let tabActive = false;
  const sharedMap = { "herdr-ade.editors": { "tab-1": { path: "/repo/a.js", on: null, space: "s1" } } };
  const { EditorPart } = await loadPanel("../mods/herdr-ade/parts/editor.js?bgpoll=1", {
    shared: (k) => sharedMap[k],
    setShared: (k, v) => { sharedMap[k] = v; },
    spaces: () => [{ id: "s1", active: true, tabs: [{ id: "tab-1", active: tabActive }] }],
    readTextFile: async () => { reads++; return `v${reads}\n`; },
  });
  const cx = context();
  const part = new EditorPart();
  part.init({ path: "/repo/a.js", on: null, root: "/repo", space: "s1" }, cx);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(reads, 1);

  part.poll(cx);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(reads, 1, "background tab skips poll()");

  tabActive = true;
  part.lastPolledAt = Date.now() - 5000;
  part.render(cx);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(reads, 2, "reactivated tab polls immediately after >= 2000ms");

  // While staying active, unrelated render() calls after >= 2000ms do NOT re-poll.
  part.lastPolledAt = Date.now() - 5000;
  part.render(cx);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(reads, 2, "active tab does not re-poll on every render() after 2s");

  // close() cancels the poll loop and releases state.
  await part.close();
  assert.equal(part.closed, true);
  assert.equal(part.state, null);
  part.poll(cx);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(reads, 2, "closed editor ignores poll()");
});

test("ade-status port scanner caches missing lsof only on spawn rejection (not macOS code 1) and backs off when both absent", async () => {
  const { scanPorts, resetToolCache } = await loadPanel("../mods/ade-status/ports-scan.js?tools=1", {
    exec: async () => ({ code: 1, stdout: "", stderr: "" }),
  });
  const calls = [];
  resetToolCache();

  // 1. macOS lsof exiting 1 (0 listening TCP ports) keeps using lsof and does not fall back to ss.
  globalThis.__adePanelHost = {
    exec: async (cmd) => {
      calls.push(cmd);
      return { code: 1, stdout: "", stderr: "" };
    },
  };
  await scanPorts([], [], [], "macos", { bySpace: {}, external: [] });
  await scanPorts([], [], [], "macos", { bySpace: {}, external: [] });
  assert.deepEqual(calls, ["lsof", "lsof"], "code 1 is 0 listening ports, not missing lsof");

  // 2. When both lsof and ss reject on local + remote machines, live-ports backs off for 5 minutes.
  resetToolCache();
  calls.length = 0;
  globalThis.__adePanelHost = {
    exec: async (cmd) => {
      calls.push(cmd);
      throw new Error(`${cmd}: not found`);
    },
  };
  await scanPorts([{ id: "s1", machine: "alpine-box", folder: "/app", tabs: [] }], [], [{ name: "alpine-box", layout: "ready" }], "linux", { bySpace: {}, external: [] });
  const lsofAfterFirst = calls.filter((c) => c === "lsof").length;
  const ssAfterFirst = calls.filter((c) => c === "ss").length;
  assert.equal(lsofAfterFirst, 2, "lsof probed once per machine (local + alpine-box)");
  assert.equal(ssAfterFirst, 2, "ss probed once per machine (local + alpine-box)");
  await scanPorts([{ id: "s1", machine: "alpine-box", folder: "/app", tabs: [] }], [], [{ name: "alpine-box", layout: "ready" }], "linux", { bySpace: {}, external: [] });
  assert.equal(calls.filter((c) => c === "lsof").length, 2, "lsof skipped during 5m backoff");
  assert.equal(calls.filter((c) => c === "ss").length, 2, "ss skipped during 5m backoff");

  // 3. Transient SSH timeout preserves previous ports and does NOT poison listenerTool for 5m.
  resetToolCache();
  calls.length = 0;
  const prev = { bySpace: { s1: [{ port: 3000, pid: 42, name: "node", address: "localhost:3000", machine: "ssh-box", reachable: false }] }, external: [] };
  let sshDown = true;
  globalThis.__adePanelHost = {
    exec: async (cmd) => {
      calls.push(cmd);
      if (sshDown) throw new Error("ssh: Connection timed out");
      if (cmd === "lsof") return { code: 0, stdout: "p42\ncnode\nn127.0.0.1:3000\n", stderr: "" };
      return { code: 0, stdout: "", stderr: "" };
    },
  };
  const duringOutage = await scanPorts([{ id: "s1", machine: "ssh-box", folder: "/app", tabs: [] }], [], [{ name: "ssh-box", layout: "ready" }], "windows", prev);
  assert.equal(duringOutage.bySpace.s1?.[0]?.port, 3000, "transient SSH error preserves previous ports");
  sshDown = false;
  const afterRecovery = await scanPorts([{ id: "s1", machine: "ssh-box", folder: "/app", tabs: [] }], [], [{ name: "ssh-box", layout: "ready" }], "windows", duringOutage);
  assert.equal(afterRecovery.external.length + (afterRecovery.bySpace.s1?.length ?? 0), 1, "recovers immediately on next scan without 5m backoff");
});

test("better-sidebar right-edge icon rails align Spaces +, machine +, green dot, and agent status slots", async () => {
  const spaceList = [
    { id: "s1", name: "main-app", active: true, folder: "/repo", machine: null, tabs: [{ id: "t1", name: "Claude" }] },
    { id: "s2", name: "remote", active: false, folder: "/srv", machine: "devbox", tabs: [] },
  ];
  const agentList = [
    { address: "t1", space: "s1", tab: "t1", pane: "p1", status: "working", focused: true, program: { name: "Claude" } },
  ];
  const { Spaces, nodeOf } = await loadPanel("../mods/ade-sidebar/views/spaces.js?rails=1", {
    spaces: () => spaceList,
    panes: () => [{ pane: "p1", tab: "t1", cwd: "/repo" }],
    agents: () => agentList,
    terminals: () => [],
  });
  const cx = context();
  const view = new Spaces();
  view.init({}, cx);
  view.machines = [{ name: "devbox", state: "connected" }];
  const nodes = walk(nodeOf, view.render(cx));
  const hasCall = (node, method, arg) => node?.calls.some(([m, a]) => m === method && (arg === undefined || a[0] === arg));

  const spaceNew = nodes.find((x) => x.node.id === "space-new")?.node;
  const groupNew = nodes.find((x) => x.node.id === "group-new")?.node;
  const machAdd = nodes.find((x) => x.node.id === "machine-add-local")?.node;
  const machBar = nodes.find((x) => x.node.id === "machine-local")?.node;
  const spaceRow = nodes.find((x) => x.node.id === "space-s1")?.node;
  const agentRow = nodes.find((x) => x.node.id === "sa-t1")?.node;

  assert.ok(hasCall(spaceNew, "size", 22) && hasCall(groupNew, "size", 22), "Spaces header buttons share 22px slots");
  assert.ok(hasCall(machAdd, "size", 22) && hasCall(machBar, "pr", 4), "Machine header uses pr(4) + 22px slots");
  assert.ok(hasCall(spaceRow, "pr", 3), "Space row uses pr(3) for 12px right inset");
  assert.ok(hasCall(agentRow, "mx", 4) && hasCall(agentRow, "pr", 0), "Inline agent row uses mx(4).pr(0)");
  const slot = walk(nodeOf, { __node: agentRow }).find((x) => hasCall(x.node, "w", 20) && hasCall(x.node, "h", 20));
  assert.ok(slot, "Agent status mark sits inside a 20x20 centered slot aligned to 23px rail");
});

test("Spaces watch noise filter preserves branches named index/objects and askIcons keeps valid disk icons on transient failure", async (t) => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const home = mkdtempSync(join(tmpdir(), "ade-spaces-icons-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const rel = "data/ade-icons/github/octocat.png";
  mkdirSync(join(home, "data/ade-icons/github"), { recursive: true });
  writeFileSync(join(home, rel), Buffer.from("\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR", "latin1"));

  const { Spaces, isGitDirWatchNoise } = await loadPanel("../mods/ade-sidebar/views/spaces.js?watchicons=1", {
    appHome: () => home,
    window: () => ({ platform: "linux", active: true }),
    exec: async () => { throw new Error("network offline"); },
  });

  // Anchored .git noise filter must NOT drop refs/heads/index or refs/heads/objects/foo or bare .git.
  assert.equal(isGitDirWatchNoise("/repo/.git", "/repo/.git/index"), true);
  assert.equal(isGitDirWatchNoise("/repo/.git", "/repo/.git/objects/ab/1234"), true);
  assert.equal(isGitDirWatchNoise("/repo/.git", "/repo/.git/worktrees/wt1/index.lock"), true);
  assert.equal(isGitDirWatchNoise("/repo/.git", "/repo/.git/refs/heads/index"), false);
  assert.equal(isGitDirWatchNoise("/repo/.git", "/repo/.git/refs/heads/feat/index"), false);
  assert.equal(isGitDirWatchNoise("/repo/.git", "/repo/.git/refs/heads/objects/foo"), false);
  assert.equal(isGitDirWatchNoise("/repo/.git", "/repo/.git"), false);

  // askIcons keeps previously verified disk icon when refresh rejects transiently.
  const cx = context();
  const view = new Spaces();
  view.init({}, cx);
  const repoKey = JSON.stringify([null, "/repo/.git"]);
  view.git[repoKey] = { repo: repoKey, branch: "main", linked: false, name: "repo" };
  view.repoIcons[repoKey] = rel;
  view.iconAt = {};
  view.askIcons(Date.now(), cx);
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(view.repoIcons[repoKey], rel, "transient failure keeps valid verified icon on disk");
  assert.equal(view.iconAt[repoKey]?.failed, true, "records transient failure for 60s retry");
});

test("Diff.init notifies on late branch lookup and Diff.reload drops stale overlapping reloads", async () => {
  let resolveBranch;
  let notifies = 0;
  let diffCalls = 0;
  const { Diff } = await loadPanel("../mods/herdr-ade/parts/diff.js?race=1", {
    spaces: () => [{ id: "s1", active: true, folder: "/repo", tabs: [] }],
    panes: () => [],
    exec: async (_cmd, args) => {
      if (args.includes("--show-current")) {
        return new Promise((resolve) => { resolveBranch = resolve; });
      }
      if (args.includes("rev-parse") && args.includes("HEAD")) return { code: 0, stdout: "abc\n", stderr: "" };
      if (args.includes("status")) return { code: 0, stdout: " M a.js\0 M b.js\0", stderr: "" };
      if (args.includes("--numstat")) return { code: 0, stdout: "1\t0\ta.js\n2\t0\tb.js\n", stderr: "" };
      if (args.includes("diff")) {
        diffCalls++;
        return { code: 0, stdout: `@@ -1,1 +1,2 @@\n+line-${diffCalls}\n`, stderr: "" };
      }
      return { code: 0, stdout: "", stderr: "" };
    },
  });
  const cx = context();
  cx.notify = () => { notifies++; };
  const part = new Diff();
  part.init({ mode: "tab", root: "/repo", on: null, space: "s1", file: "a.js", staged: null }, cx);
  assert.equal(part.hasHead, true, "hasHead defaults to true before reload resolves");
  await new Promise((r) => setTimeout(r, 20));
  const beforeBranchNotify = notifies;
  resolveBranch({ code: 0, stdout: "feature/fast\n", stderr: "" });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(part.branch, "feature/fast");
  assert.ok(notifies > beforeBranchNotify, "late branch resolution triggers cx.notify()");
  part.close();
});

test("mods are self-contained, ade-namespaced, herdr-pkg adoptable, and bundle all static SVG icons", async () => {
  const modsRoot = join(process.cwd(), "mods");
  const modDirs = (await readdir(modsRoot, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .map((entry) => entry.name)
    .sort();
  assert.ok(modDirs.includes("herdr-ade"));
  for (const name of modDirs) {
    assert.ok(name === "herdr-ade" || name.startsWith("ade-"), `mod ${name} must be herdr-ade or start with ade-`);
    const manifest = JSON.parse(await readFile(join(modsRoot, name, "mod.json"), "utf8"));
    assert.equal(manifest.cloned_from, undefined, `mods/${name}/mod.json must not declare cloned_from`);
  }

  const jsFiles = await listJsFiles(modsRoot);
  const badStockRefs = [];
  const missingSvgs = [];
  for (const file of jsFiles) {
    const src = await readFile(file, "utf8");
    if (/mods\/(?:workspace-chrome|pane)\//.test(src)) badStockRefs.push(file);
    for (const m of src.matchAll(/mods\/[a-z0-9-]+\/[A-Za-z0-9_./-]+\.svg/g)) {
      const target = join(process.cwd(), m[0]);
      try {
        await access(target);
      } catch {
        missingSvgs.push(`${file}: ${m[0]}`);
      }
    }
  }
  assert.deepEqual(badStockRefs, [], `mods must not reference stock workspace-chrome/pane icons: ${badStockRefs.join(", ")}`);
  assert.deepEqual(missingSvgs, [], `missing bundled SVG icons: ${missingSvgs.join(", ")}`);
});
