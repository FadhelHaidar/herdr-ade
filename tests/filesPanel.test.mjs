// The Files panel's root folder. An open file is a tab whose pane is a mod pane
// (`focused()` reports no terminal and no folder), so the tree has to keep the
// space's live folder instead of falling back to where the space was made.
import assert from "node:assert/strict";
import { test } from "node:test";

const { loadPanel, context, walk } = await import("./panelHarness.mjs");
const { Files, nodeOf } = await loadPanel("../mods/herdr-ade/parts/files.js");
const { FileMenu } = await loadPanel("../mods/herdr-ade/parts/fileMenu.js");

function rootWith({ folder = "/home/me", panes = [], focus = null } = {}) {
  globalThis.__adePanelHost = {
    spaces: () => [{ id: "s1", active: true, machine: null, folder, tabs: [{ id: "t1" }, { id: "t2" }] }],
    panes: () => panes,
    focused: () => focus,
    // Listing fails on purpose: the tree's root is decided before any folder is read.
    exec: async () => ({ code: 1, stdout: "", stderr: "no folder" }),
  };
  const part = new Files();
  part.init({}, context());
  return part.root;
}

test("a focused file tab keeps the space's live folder", () => {
  assert.equal(rootWith({
    folder: "/home/me",
    panes: [{ pane: "p1", tab: "t1", cwd: "/home/me/recon-graphrag" }],
    focus: { space: "s1", tab: "t2", pane: "p2", terminal: null, cwd: null },
  }), "/home/me/recon-graphrag");
});

test("a focused terminal still decides the folder", () => {
  assert.equal(rootWith({
    panes: [
      { pane: "p1", tab: "t1", cwd: "/repo" },
      { pane: "p2", tab: "t2", cwd: "/repo/sub" },
    ],
    focus: { space: "s1", tab: "t2", pane: "p2", terminal: "local/t2", cwd: "/repo/sub" },
  }), "/repo/sub");
});

test("a space with no terminal folder falls back to where it was made", () => {
  assert.equal(rootWith({
    folder: "/home/me",
    panes: [{ pane: "p2", tab: "t2", cwd: null }],
    focus: { space: "s1", tab: "t2", pane: "p2", terminal: null, cwd: null },
  }), "/home/me");
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

test("SSH/WSL Files panel refreshes immediately on CLI branch switch, command completion, and window refocus", async () => {
  let listCalls = 0, statusCalls = 0, watchCalls = 0;
  let currentEntries = "f\0a.txt\0";
  let currentStatus = " M a.txt\0";
  const space = { id: "s1", active: true, machine: "wsl", folder: "/repo", branch: "main", tabs: [{ id: "t1" }] };
  const pane = { pane: "p1", tab: "t1", terminal: "wsl/t1", cwd: "/repo", branch: "main", status: "idle", program: { shell: true, agent: false } };
  let win = { platform: "windows", active: true };

  globalThis.__adePanelHost = {
    spaces: () => [space],
    panes: () => [pane],
    focused: () => ({ space: "s1", tab: "t1", pane: "p1", terminal: "wsl/t1", cwd: "/repo" }),
    window: () => win,
    watchFolder: async () => { watchCalls++; return []; },
    exec: async (cmd, args) => {
      if (cmd === "sh") { listCalls++; return { code: 0, stdout: currentEntries, stderr: "" }; }
      if (args.includes("--show-toplevel")) return { code: 0, stdout: "/repo\n", stderr: "" };
      if (args.includes("status")) { statusCalls++; return { code: 0, stdout: currentStatus, stderr: "" }; }
      return { code: 0, stdout: "", stderr: "" };
    },
  };

  const cx = context();
  const part = new Files();
  part.init({}, cx);
  await flush();
  assert.equal(listCalls, 1);
  assert.equal(statusCalls, 1);
  assert.equal(watchCalls, 0, "WSL/SSH spaces do not start local watchFolder");
  assert.deepEqual(part.entries.get("").map((e) => e.name), ["a.txt"]);
  assert.equal(part.marks["/repo/a.txt"], "M");

  // 1. CLI checkout changes live branch.
  currentEntries = "f\0a.txt\0f\0b.txt\0";
  currentStatus = "";
  pane.branch = "feat/wsl";
  part.render(cx);
  await flush();
  assert.equal(listCalls, 2);
  assert.equal(statusCalls, 2, "branch switch invalidates repoCache so git marks update immediately");
  assert.deepEqual(part.entries.get("").map((e) => e.name), ["a.txt", "b.txt"]);
  assert.equal(part.marks["/repo/a.txt"], undefined);

  // 2. CLI file creation on same branch: non-shell command finishes back to shell.
  pane.program = { shell: false, agent: false };
  part.render(cx);
  await flush();
  assert.equal(listCalls, 2);

  currentEntries = "f\0a.txt\0f\0b.txt\0f\0c.txt\0";
  currentStatus = "?? c.txt\0";
  pane.program = { shell: true, agent: false };
  part.render(cx);
  await flush();
  assert.equal(listCalls, 3);
  assert.equal(statusCalls, 3);
  assert.equal(part.marks["/repo/c.txt"], "U");

  // 3. Window refocus after external CLI edit.
  win = { platform: "windows", active: false };
  part.render(cx);
  await flush();
  assert.equal(listCalls, 3);

  win = { platform: "windows", active: true };
  part.render(cx);
  await flush();
  assert.equal(listCalls, 4);
  assert.equal(statusCalls, 4);
  part.close();
});

test("local Files panel debounces watchFolder events and invalidates Git marks", async () => {
  let listCalls = 0, statusCalls = 0, watchCount = 0;
  let releaseWatch;
  const timers = [];
  const space = { id: "s1", active: true, machine: null, folder: "/local-repo", branch: "main", tabs: [{ id: "t1" }] };
  const pane = { pane: "p1", tab: "t1", terminal: "local/t1", cwd: "/local-repo", branch: "main", status: "idle", program: { shell: true, agent: false } };

  globalThis.__adePanelHost = {
    spaces: () => [space],
    panes: () => [pane],
    focused: () => ({ space: "s1", tab: "t1", pane: "p1", terminal: "local/t1", cwd: "/local-repo" }),
    window: () => ({ platform: "linux", active: true }),
    watchFolder: () => {
      watchCount++;
      if (watchCount === 1) {
        const p = new Promise((resolve) => { releaseWatch = resolve; });
        p.cancel = () => releaseWatch?.([]);
        return p;
      }
      const p = Promise.resolve([]);
      p.cancel = () => {};
      return p;
    },
    exec: async (cmd, args) => {
      if (cmd === "sh") { listCalls++; return { code: 0, stdout: "f\0a.txt\0", stderr: "" }; }
      if (args.includes("--show-toplevel")) return { code: 0, stdout: "/local-repo\n", stderr: "" };
      if (args.includes("status")) { statusCalls++; return { code: 0, stdout: statusCalls === 1 ? "" : " M a.txt\0", stderr: "" }; }
      return { code: 0, stdout: "", stderr: "" };
    },
  };

  const cx = context();
  cx.timer = {
    after: (ms, fn) => {
      const handle = { ms, fn, cancelled: false, cancel() { this.cancelled = true; } };
      timers.push(handle);
      return handle;
    },
    every: () => ({ cancel() {}, is_done: () => true }),
  };

  const part = new Files();
  part.init({}, cx);
  await flush();
  assert.equal(listCalls, 1);
  assert.equal(statusCalls, 1);
  assert.equal(part.marks["/local-repo/a.txt"], undefined);

  releaseWatch(["/local-repo/a.txt"]);
  await flush();
  const debounce = timers.find((entry) => entry.ms === 300 && !entry.cancelled);
  assert.ok(debounce, "watchFolder debounces bursts for 300 ms");
  debounce.fn(cx);
  await flush();
  assert.equal(listCalls, 2);
  assert.equal(statusCalls, 2, "watchFolder invalidates repoCache so Git marks refresh too");
  assert.equal(part.marks["/local-repo/a.txt"], "M");
  part.close();
});

// A local checkout whose folders can be expanded and whose watch batches the
// test releases by hand, so the panel's listing and timer calls are countable.
function localTree(root, tree, options = {}) {
  const calls = { list: 0, status: 0, ignored: 0 };
  const watches = [], timers = [];
  let status = options.status ?? "";
  const ignored = options.ignored ?? "";
  const space = { id: "s1", active: true, machine: null, folder: root, branch: "main", tabs: [{ id: "t1" }] };
  const pane = { pane: "p1", tab: "t1", terminal: "local/t1", cwd: root, branch: "main", status: "idle", program: { shell: true, agent: false } };
  globalThis.__adePanelHost = {
    spaces: () => [space],
    panes: () => [pane],
    focused: () => ({ space: "s1", tab: "t1", pane: "p1", terminal: "local/t1", cwd: root }),
    window: () => ({ platform: "linux", active: true }),
    watchFolder: () => {
      let resolve;
      const watch = new Promise((done) => { resolve = done; });
      watches.push(resolve);
      watch.cancel = () => resolve([]);
      return watch;
    },
    exec: async (cmd, args) => {
      if (cmd === "sh") {
        calls.list++;
        const path = args[3], folder = path === root ? "" : path.startsWith(`${root}/`) ? path.slice(root.length + 1) : null;
        assert.ok(folder !== null, `unexpected listing path ${path}`);
        const entries = tree[folder] ?? [];
        return { code: 0, stdout: entries.map((entry) => `${entry.dir ? "d" : "f"}\0${entry.name}\0`).join(""), stderr: "" };
      }
      if (args.includes("--ignored")) { calls.ignored++; return { code: 0, stdout: ignored, stderr: "" }; }
      if (args.includes("status")) { calls.status++; return { code: 0, stdout: status, stderr: "" }; }
      if (args.includes("--show-toplevel")) return { code: 0, stdout: `${root}\n`, stderr: "" };
      return { code: 0, stdout: "", stderr: "" };
    },
  };
  const cx = context();
  cx.timer = {
    after: (ms, fn) => {
      const handle = { ms, fn, cancelled: false, cancel() { this.cancelled = true; } };
      timers.push(handle);
      return handle;
    },
    every: () => ({ cancel() {}, is_done: () => true }),
  };
  const part = new Files();
  part.init({}, cx);
  return {
    part, cx, calls, timers,
    setStatus(value) { status = value; },
    async release(paths) {
      const resolve = watches.shift();
      assert.ok(resolve, "a watchFolder call is pending");
      resolve(paths);
      await flush();
      const debounce = timers.find((entry) => entry.ms === 300 && !entry.cancelled);
      assert.ok(debounce, "watchFolder debounces the batch");
      debounce.cancelled = true;
      debounce.fn(cx);
      await flush();
    },
  };
}

test("a watch batch reloads only the folders its paths reach, and a root batch reloads all", async () => {
  const root = "/watch-repo";
  const tree = {
    "": [{ name: "src", dir: true }, { name: "other", dir: true }, { name: "loose", dir: true }, { name: "a.txt", dir: false }],
    src: [{ name: "in.txt", dir: false }],
    other: [{ name: "out.txt", dir: false }],
  };
  const host = localTree(root, tree);
  await flush();
  assert.equal(host.calls.list, 1, "the root listing");

  host.part.toggle("src", host.cx);
  await flush();
  host.part.toggle("other", host.cx);
  await flush();
  assert.equal(host.calls.list, 3, "both expanded folders have their own listing");

  await host.release([`${root}/src/in.txt`]);
  assert.equal(host.calls.list, 4, "only src is listed again");
  assert.equal(host.calls.status, 2, "the watch batch still rescans the Git marks");

  await host.release([`${root}/loose/deep.txt`]);
  assert.equal(host.calls.list, 4, "a path under a collapsed folder lists nothing");
  assert.equal(host.calls.status, 3, "its Git marks still update");

  await host.release([`${root}/brandnew/deep.txt`]);
  assert.equal(host.calls.list, 5, "a path under a new first-level folder lists the root");

  await host.release([`${root}/a.txt`]);
  assert.equal(host.calls.list, 6, "a root-level entry lists the root only");

  await host.release([`${root}/other/out.txt`]);
  assert.equal(host.calls.list, 7, "only other is listed again");

  await host.release([root]);
  assert.equal(host.calls.list, 10, "a root path in the batch refreshes everything");
  assert.deepEqual(host.part.entries.get("src").map((entry) => entry.name), ["in.txt"]);
  assert.deepEqual(host.part.entries.get("other").map((entry) => entry.name), ["out.txt"]);
  host.part.close();
});

test("the poll fallback lists the root and refreshes the marks without listing expanded folders", async () => {
  const root = "/poll-repo";
  const tree = {
    "": [{ name: "src", dir: true }, { name: "a.txt", dir: false }],
    src: [{ name: "in.txt", dir: false }],
  };
  const host = localTree(root, tree);
  await flush();
  assert.equal(host.calls.list, 1);
  host.part.toggle("src", host.cx);
  await flush();
  assert.equal(host.calls.list, 2);
  assert.equal(host.calls.status, 1);
  assert.equal(host.calls.ignored, 1);

  const realNow = Date.now;
  let clock = realNow();
  Date.now = () => clock;
  try {
    host.setStatus(" M a.txt\0");
    clock += 20_000;
    const poll = host.timers.find((entry) => entry.ms === 10_000);
    assert.ok(poll, "poll() keeps the adaptive 10 s interval");
    poll.fn(host.cx);
    await flush();
    assert.equal(host.calls.list, 3, "the root is listed, not the expanded src");
    assert.equal(host.calls.status, 2, "the Git marks are read again");
    assert.equal(host.calls.ignored, 1, "the ignored listing comes from the 60 s cache");
    assert.equal(host.part.marks[`${root}/a.txt`], "M");
    assert.deepEqual(host.part.entries.get("src").map((entry) => entry.name), ["in.txt"]);

    clock += 45_000;
    host.part.refresh(host.cx);
    await flush();
    assert.equal(host.calls.ignored, 2, "the ignored listing is fetched again after 60 s");
  } finally {
    Date.now = realNow;
  }
  host.part.close();
});

test("refresh notifies only when the visible snapshot changed", async () => {
  const root = "/notify-repo";
  const tree = { "": [{ name: "src", dir: true }, { name: "a.txt", dir: false }], src: [{ name: "in.txt", dir: false }] };
  const host = localTree(root, tree);
  let notifies = 0;
  host.cx.notify = () => { notifies++; };
  await flush();
  assert.equal(notifies, 1, "the first scan draws the tree");

  host.part.refresh(host.cx);
  await flush();
  assert.equal(notifies, 1, "an identical refresh does not redraw");

  tree[""].push({ name: "b.txt", dir: false });
  host.part.refresh(host.cx);
  await flush();
  assert.equal(notifies, 2, "a changed row redraws the tree");

  host.setStatus(" M a.txt\0");
  host.part.invalidateAndRefresh(host.cx);
  await flush();
  assert.equal(notifies, 3, "a changed Git mark redraws the tree");
  assert.equal(host.part.marks[`${root}/a.txt`], "M");

  host.part.refresh(host.cx);
  await flush();
  assert.equal(notifies, 3, "and an unchanged refresh still does not redraw");

  host.part.toggle("src", host.cx);
  await flush();
  assert.equal(notifies, 5, "expanding a folder draws its chevron and rows");
  host.part.refresh(host.cx);
  await flush();
  assert.equal(notifies, 5, "a poll after the expand does not redraw again");
  host.part.close();
});

test("a Windows watch path reaches expanded folders regardless of drive-letter case", () => {
  globalThis.__adePanelHost = { window: () => ({ platform: "windows", active: true }) };
  const part = new Files();
  part.normRoot = "C:/Work/Repo";
  part.folders = new Set(["src", "src/lib"]);
  part.entries = new Map([
    ["", [{ name: "src", dir: true }, { name: "A.txt", dir: false }]],
    ["src", [{ name: "lib", dir: true }]],
  ]);
  assert.deepEqual([...part.affected(["c:\\work\\repo\\src\\a.txt"])], ["src"]);
  assert.deepEqual([...part.affected(["C:/Work/Repo/src/lib/a.ts"])], ["src/lib", "src"]);
  assert.deepEqual([...part.affected(["C:/Work/Repo/A.TXT"])], [""]);
  assert.equal(part.affected(["C:/Work/Repo"]), null);
  assert.equal(part.affected(["D:/Other/a.txt"]), null);
});

test("hidden Files tab skips poll() until shown and backs off rejected watchFolder", async () => {
  const root = "/hidden-files-repo";
  let listCalls = 0, watchCalls = 0;
  const timers = [];
  let visible = false;
  globalThis.__adePanelHost = {
    spaces: () => [{ id: "s1", active: true, machine: null, folder: root, branch: "main", tabs: [{ id: "t1" }] }],
    panes: () => [{ pane: "p1", tab: "t1", terminal: "local/t1", cwd: root, branch: "main", status: "idle", program: { shell: true } }],
    focused: () => ({ space: "s1", tab: "t1", pane: "p1", terminal: "local/t1", cwd: root }),
    window: () => ({ platform: "linux", active: true }),
    layout: () => ({ id: "root", children: [{ id: "panel", hidden: false, children: [{ id: "drawer" }] }] }),
    watchFolder: async () => { watchCalls++; throw new Error("inotify watch limit"); },
    exec: async (cmd, args) => {
      if (cmd === "sh") { listCalls++; return { code: 0, stdout: "f\0a.txt\0", stderr: "" }; }
      if (args.includes("--show-toplevel")) return { code: 0, stdout: `${root}\n`, stderr: "" };
      return { code: 0, stdout: "", stderr: "" };
    },
  };
  const cx = context();
  cx.timer = {
    after: (ms, fn) => { const h = { ms, fn, cancelled: false, cancel() { this.cancelled = true; } }; timers.push(h); return h; },
    every: () => ({ cancel() {} }),
  };

  const part = new Files();
  part.init({ isVisible: () => visible }, cx);
  await flush();
  assert.equal(listCalls, 0, "hidden files tab skips initial scan");

  const pollTimer = timers.find((e) => e.ms === 10_000);
  pollTimer.fn(cx);
  await flush();
  assert.equal(listCalls, 0, "hidden files tab skips poll()");
  assert.equal(part.needsRefreshOnShow, true);

  visible = true;
  part.render(cx);
  await flush();
  assert.equal(listCalls, 1, "showing files tab refreshes immediately");
  assert.equal(watchCalls, 1, "watchFolder tried once");

  part.refresh(cx);
  await flush();
  assert.equal(watchCalls, 1, "rejected watchFolder backs off instead of retrying every poll");
  part.close();
});

test("Windows batched listing prunes a deleted expanded subfolder without failing root and chunkArgs respects command budget", async () => {
  const { chunkArgs } = await loadPanel("../mods/herdr-ade/lib/powershell.js?chunk=1", {
    window: () => ({ platform: "windows", active: true }),
  });
  const longPaths = Array.from({ length: 40 }, (_, i) => `C:\\monorepo\\${"segment\\".repeat(80)}file-${i}.txt`);
  const chunks = chunkArgs(longPaths, 50, 20_000);
  assert.ok(chunks.length >= 2, "chunks split by command-line length budget before reaching 50 items");
  assert.equal(chunks.flat().length, 40);

  let psCalls = 0;
  const root = "C:/Work/Repo";
  globalThis.__adePanelHost = {
    spaces: () => [{ id: "s1", active: true, machine: null, folder: root, branch: "main", tabs: [{ id: "t1" }] }],
    panes: () => [{ pane: "p1", tab: "t1", terminal: "local/t1", cwd: root, branch: "main", status: "idle", program: { shell: true } }],
    focused: () => ({ space: "s1", tab: "t1", pane: "p1", terminal: "local/t1", cwd: root }),
    window: () => ({ platform: "windows", active: true }),
    watchFolder: async () => new Promise(() => {}),
    exec: async (cmd) => {
      if (cmd === "powershell.exe") {
        psCalls++;
        return {
          code: 0,
          stdout: JSON.stringify({
            [root]: { ok: true, items: [{ name: "src", dir: true }] },
            [`${root}/gone`]: { ok: false, err: "Cannot find path" },
          }),
          stderr: "",
        };
      }
      return { code: 1, stdout: "", stderr: "" };
    },
  };
  const cx = context();
  const part = new Files();
  part.init({}, cx);
  await flush();
  part.folders.add("gone");
  part.refresh(cx);
  await flush();
  assert.ok(psCalls >= 1);
  assert.equal(part.error, null, "deleted expanded subfolder does not fail root listing");
  assert.deepEqual(part.entries.get("").map((e) => e.name), ["src"]);
  assert.equal(part.folders.has("gone"), false, "deleted expanded subfolder is pruned");
  part.close();
});


// A Files panel on a local checkout that lists a.txt and the folder src, with
// the popups it opens recorded.
async function localPanel(root = "/repo") {
  const overlays = [];
  globalThis.__adePanelHost = {
    spaces: () => [{ id: "s1", active: true, machine: null, folder: root, tabs: [{ id: "t1" }] }],
    panes: () => [{ pane: "p1", tab: "t1", terminal: "local/t1", cwd: root, branch: "main", status: "idle", program: { shell: true } }],
    focused: () => ({ space: "s1", tab: "t1", pane: "p1", terminal: "local/t1", cwd: root }),
    window: () => ({ platform: "linux", active: true }),
    watchFolder: async () => new Promise(() => {}),
    openOverlay: (spec) => { overlays.push(spec); return "overlay"; },
    exec: async (cmd, args) => {
      if (cmd === "sh") return { code: 0, stdout: "f\0a.txt\0d\0src\0", stderr: "" };
      if (args.includes("--show-toplevel")) return { code: 0, stdout: `${root}\n`, stderr: "" };
      return { code: 0, stdout: "", stderr: "" };
    },
  };
  const cx = context();
  let focused = 0;
  const handle = cx.focus_handle();
  cx.focus_handle = () => ({ ...handle, focus: () => { focused++; } });
  const part = new Files();
  part.init({}, cx);
  await flush();
  const tree = walk(nodeOf, part.render(cx)).find(({ node }) => node.id === "files-tree").node;
  const onKeyDown = tree.calls.find(([prop]) => prop === "on_key_down")?.[1]?.[0];
  const onMouseDown = (button) => tree.calls.find(([prop, args]) => prop === "on_mouse_down" && args[0] === button)?.[1]?.[1];
  return { part, cx, overlays, tree, onKeyDown, onMouseDown, focused: () => focused };
}

test("right-click on the empty space below the tree creates in the root", async () => {
  const { part, cx, overlays, onMouseDown } = await localPanel();
  const right = onMouseDown("right");
  assert.ok(right, "the space below the tree handles right-click");
  right({}, cx);

  const popup = overlays.at(-1);
  assert.equal(popup.kind, "popup");
  assert.equal(popup.props.part, "fileMenu");
  assert.equal(popup.props.blank, true);
  assert.equal(popup.props.root, "/repo");

  const menu = new FileMenu();
  menu.init(popup.props);
  assert.deepEqual(menu.items().map(([, label]) => label), ["New File", "New Folder", "Paste", "Refresh"]);
  assert.equal(popup.height, 141);
  part.close();
});

test("Delete on the tree that holds the keyboard deletes the selection", async () => {
  const { part, cx, overlays, tree, onKeyDown } = await localPanel();
  assert.ok(tree.calls.some(([prop]) => prop === "track_focus"), "the tree takes the keyboard");
  assert.ok(onKeyDown, "the tree handles keys");

  onKeyDown({ key: "delete" }, cx);
  assert.deepEqual(overlays, [], "nothing selected, nothing to delete");

  part.select("/repo/a.txt");
  onKeyDown({ key: "delete" }, cx);
  assert.equal(overlays.at(-1).props.part, "fileDelete");
  assert.deepEqual(overlays.at(-1).props.paths, ["/repo/a.txt"]);
  assert.equal(overlays.at(-1).props.dir, false);

  onKeyDown({ key: "f5" }, cx);
  assert.equal(overlays.length, 1, "other keys do nothing");

  part.select("/repo/src");
  onKeyDown({ key: "backspace" }, cx);
  assert.equal(overlays.at(-1).props.dir, true, "a folder keeps the folder wording");
  part.close();
});

test("the arrows walk the tree the panel holds the keyboard for", async () => {
  const { part, cx, tree, onKeyDown } = await localPanel();
  assert.ok(tree.calls.some(([prop]) => prop === "track_scroll"), "the tree can be scrolled from code");
  // The one host call a new editor tab makes, so a key that opens can be told
  // apart from a key that only moves.
  const opened = [];
  globalThis.__adePanelHost.run = (name, args) => { if (name === "tab.new") opened.push(args.props.path); return null; };
  const press = (key, modifiers = {}) => { let stopped = 0; const stop = cx.stop_propagation; cx.stop_propagation = () => { stopped++; }; onKeyDown({ key, modifiers }, cx); cx.stop_propagation = stop; return stopped > 0; };

  assert.equal(press("down"), true, "a handled key does not reach the terminal");
  assert.equal(part.anchor, "/repo/src", "the first press lands on the first row (folders sort first)");
  press("down");
  assert.equal(part.anchor, "/repo/a.txt");
  press("down");
  assert.equal(part.anchor, "/repo/src", "down past the last row wraps to the first");
  press("up");
  assert.equal(part.anchor, "/repo/a.txt", "up past the first row wraps to the last");

  // An open folder's children are the rows right after it, so a plain walk
  // reaches them; only the highlight moves, nothing opens.
  part.folders.add("src");
  part.entries.set("src", [{ name: "x.js", dir: false }]);
  part.render(cx);
  press("up");
  assert.equal(part.anchor, "/repo/src/x.js");
  press("left");
  assert.equal(part.anchor, "/repo/src", "left steps out to the parent folder");
  press("left");
  assert.equal(part.folders.has("src"), false, "left closes the folder");
  assert.equal(part.anchor, "/repo/src", "the closed folder keeps the highlight");
  part.render(cx);
  press("right");
  assert.equal(part.folders.has("src"), true, "right opens a closed folder");
  press("left");
  assert.equal(part.folders.has("src"), false);

  assert.equal(press("down", { alt: true }), false, "a chord is left to the app");
  assert.equal(part.anchor, "/repo/src");
  assert.equal(press("f5"), false, "an unrelated key is not consumed");

  // Enter is the only key that opens: passing over a row never does.
  assert.deepEqual(opened, [], "walking the tree opened nothing");
  part.select("/repo/a.txt");
  assert.equal(press("enter"), true);
  assert.deepEqual(opened, ["/repo/a.txt"], "Enter opens the highlighted file");
  const wasOpen = part.folders.has("src");
  part.select("/repo/src");
  press("enter");
  assert.equal(part.folders.has("src"), !wasOpen, "Enter toggles the highlighted folder");
  part.close();
});

test("shift-delete routes the same dialog, and only for a visible panel", async () => {
  const { part, overlays, focused } = await localPanel();

  part.command("focus");
  assert.equal(focused(), 1, "the host's focus command puts the keyboard on the tree");

  part.command("deleteSelected");
  assert.deepEqual(overlays, [], "an empty selection deletes nothing");

  part.select("/repo/a.txt");
  part.command("deleteSelected");
  assert.equal(overlays.at(-1).props.part, "fileDelete");
  assert.deepEqual(overlays.at(-1).props.paths, ["/repo/a.txt"]);

  // The panel hidden: no dialog, whatever is selected.
  globalThis.__adePanelHost.layout = () => ({ id: "root", children: [
    { id: "panel", hidden: true, children: [{ id: "drawer" }] },
  ] });
  const before = overlays.length;
  part.command("deleteSelected");
  assert.equal(overlays.length, before, "a hidden Files panel ignores the command");
  part.close();
});

test("files-tree is tab-stoppable, guards delete modifiers, and extends range on Shift+Up/Down", async () => {
  const { part, cx, tree, overlays, onKeyDown } = await localPanel();
  assert.ok(tree.calls.some(([prop, args]) => prop === "tab_stop" && args[0] === true), "files-tree sits in Tab order");

  part.select("/repo/src");
  onKeyDown({ key: "backspace", modifiers: { control: true } }, cx);
  onKeyDown({ key: "delete", modifiers: { alt: true } }, cx);
  assert.equal(overlays.length, 0, "modified Ctrl/Alt Delete/Backspace do not open delete dialog");

  onKeyDown({ key: "delete", modifiers: { shift: true } }, cx);
  assert.equal(overlays.length, 1, "Shift+Delete works when the Files tree has focus");

  part.loading = true;
  onKeyDown({ key: "delete", modifiers: {} }, cx);
  assert.equal(overlays.length, 1, "Delete waits while loading");
  part.loading = false;

  // Shift+Down extends selection from /repo/src to include /repo/a.txt and clamps at the end.
  part.select("/repo/src");
  onKeyDown({ key: "down", modifiers: { shift: true } }, cx);
  assert.deepEqual([...part.selected].sort(), ["/repo/a.txt", "/repo/src"]);
  onKeyDown({ key: "down", modifiers: { shift: true } }, cx);
  assert.deepEqual([...part.selected].sort(), ["/repo/a.txt", "/repo/src"]);
  // Shift+Up shrinks back to anchor.
  onKeyDown({ key: "up", modifiers: { shift: true } }, cx);
  assert.deepEqual([...part.selected], ["/repo/src"]);
  // Collapsing with a hidden cursor falls back to the visible anchor.
  part.cursor = "/repo/src/hidden.js";
  onKeyDown({ key: "down", modifiers: { shift: true } }, cx);
  assert.deepEqual([...part.selected].sort(), ["/repo/a.txt", "/repo/src"]);
  part.close();
});

test("Ctrl+C/X/V chords, clipboard dedupe, pasteFolder targeting, and same-machine/cross-machine paste flows", async () => {
  const root = "/repo";
  const sharedState = {};
  const toasts = [];
  const runs = [];
  let tree = {
    "": [{ name: "src", dir: true }, { name: "a.txt", dir: false }],
    src: [{ name: "sub", dir: true }, { name: "child.js", dir: false }],
    "src/sub": [],
  };
  let existing = new Set([`${root}/a.txt`, `${root}/src`, `${root}/src/sub`, `${root}/src/child.js`]);
  let failCopy = false;

  globalThis.__adePanelHost = {
    spaces: () => [{ id: "s1", active: true, machine: null, folder: root, tabs: [{ id: "t1" }] }],
    panes: () => [{ pane: "p1", tab: "t1", terminal: "local/t1", cwd: root, branch: "main", status: "idle", program: { shell: true } }],
    focused: () => ({ space: "s1", tab: "t1", pane: "p1", terminal: "local/t1", cwd: root }),
    window: () => ({ platform: "linux", active: true }),
    watchFolder: async () => new Promise(() => {}),
    shared: (k) => sharedState[k],
    setShared: (k, v) => { sharedState[k] = v; },
    notify: (msg) => { toasts.push(msg); return "toast"; },
    run: (name, args) => { runs.push([name, args]); return null; },
    hc: async () => ({
      code: 0,
      stdout: JSON.stringify({
        machines: [
          { name: "dgx-1", target: "dgx-1", via: null, state: "connected" },
          { name: "hop", target: "user@box", via: "jump", state: "connected" },
          { name: "down", target: "down", via: null, state: "disconnected" },
        ],
      }),
      stderr: "",
    }),
    exec: async (cmd, args) => {
      if (cmd === "sh") {
        const script = args[1] ?? "";
        if (script.includes("[ -e \"$1\" ] || [ -L \"$1\" ]")) {
          return { code: existing.has(args[3]) ? 0 : 1, stdout: "", stderr: "" };
        }
        if (script.includes("cp -R --")) {
          if (failCopy) return { code: 1, stdout: "", stderr: "disk full" };
          const to = args[4];
          existing.add(to);
          const rel = to.slice(root.length + 1), slash = rel.lastIndexOf("/");
          const folder = slash < 0 ? "" : rel.slice(0, slash), name = slash < 0 ? rel : rel.slice(slash + 1);
          (tree[folder] ??= []).push({ name, dir: false });
          return { code: 0, stdout: "", stderr: "" };
        }
        if (script.includes("mv --")) {
          if (failCopy) return { code: 1, stdout: "", stderr: "disk full" };
          const from = args[3], to = args[4];
          existing.delete(from); existing.add(to);
          const removeFrom = (abs) => {
            const rel = abs.slice(root.length + 1), slash = rel.lastIndexOf("/");
            const folder = slash < 0 ? "" : rel.slice(0, slash), name = slash < 0 ? rel : rel.slice(slash + 1);
            tree[folder] = (tree[folder] ?? []).filter((e) => e.name !== name);
          };
          const addTo = (abs) => {
            const rel = abs.slice(root.length + 1), slash = rel.lastIndexOf("/");
            const folder = slash < 0 ? "" : rel.slice(0, slash), name = slash < 0 ? rel : rel.slice(slash + 1);
            (tree[folder] ??= []).push({ name, dir: false });
          };
          removeFrom(from); addTo(to);
          return { code: 0, stdout: "", stderr: "" };
        }
        if (script.includes("kind=d")) {
          const path = args[3], folder = path === root ? "" : path.slice(root.length + 1);
          const entries = tree[folder] ?? [];
          return { code: 0, stdout: entries.map((e) => `${e.dir ? "d" : "f"}\0${e.name}\0`).join(""), stderr: "" };
        }
      }
      if (args.includes("--show-toplevel")) return { code: 0, stdout: `${root}\n`, stderr: "" };
      return { code: 0, stdout: "", stderr: "" };
    },
  };

  const timers = [];
  const cx = context();
  cx.timer = {
    after: (ms, fn) => { const h = { ms, fn, cancelled: false, cancel() { this.cancelled = true; } }; timers.push(h); return h; },
    every: () => ({ cancel() {} }),
  };
  const part = new Files();
  part.init({}, cx);
  await flush();
  const node = walk(nodeOf, part.render(cx)).find(({ node }) => node.id === "files-tree").node;
  const onKeyDown = node.calls.find(([prop]) => prop === "on_key_down")[1][0];
  const press = (key, modifiers = {}) => {
    let stopped = false;
    onKeyDown({ key, modifiers }, { ...cx, stop_propagation: () => { stopped = true; } });
    return stopped;
  };

  // Empty paste shows nothingToPaste toast.
  assert.equal(press("v", { control: true }), true);
  assert.equal(toasts.at(-1).title, "Nothing to paste");

  // Empty selection copy is a no-op; Alt/Shift chords are ignored.
  assert.equal(press("c", { control: true, shift: true }), false);
  assert.equal(press("c", { control: true, alt: true }), false);
  press("c", { control: true });
  assert.equal(sharedState["herdr-ade.fileClipboard"], undefined);

  // Uppercase key (Caps Lock) copies and dedupes child under selected parent folder with dir metadata.
  part.folders.add("src");
  part.entries.set("src", tree.src);
  part.selected = new Set([`${root}/src`, `${root}/src/child.js`]);
  part.cursor = `${root}/src`;
  assert.equal(press("C", { control: true }), true);
  assert.deepEqual({ ...sharedState["herdr-ade.fileClipboard"], nonce: undefined }, {
    items: [{ path: `${root}/src`, dir: true }],
    on: null,
    mode: "copy",
    nonce: undefined,
  });

  // Pasting folder into itself is refused on same machine.
  press("v", { control: true });
  assert.equal(toasts.at(-1).title, "Cannot paste a folder into itself");

  // pasteFolder edge cases: deselected cursor and collapsed selection fall back cleanly.
  part.selected = new Set([`${root}/a.txt`]);
  part.cursor = `${root}/src`;
  assert.equal(part.pasteFolder(), root, "file selection targets its parent even when cursor is elsewhere");
  part.folders.delete("src");
  part.entries.delete("src");
  part.selected = new Set([`${root}/src/child.js`]);
  part.cursor = `${root}/src/child.js`;
  assert.equal(part.pasteFolder(), root, "collapsed selection falls back to root");

  // Same-folder cut is a no-op: toasts Nothing changed, keeps clipboard as cut, opens no preview tab.
  part.select(`${root}/a.txt`);
  press("X", { platform: true });
  assert.equal(sharedState["herdr-ade.fileClipboard"].mode, "cut");
  press("V", { platform: true });
  await flush();
  assert.equal(sharedState["herdr-ade.fileClipboard"].mode, "cut");
  assert.deepEqual(sharedState["herdr-ade.fileClipboard"].items, [{ path: `${root}/a.txt`, dir: false }]);
  assert.ok(toasts.some((m) => m.title === "Nothing changed"));
  assert.equal(runs.some(([cmd, args]) => cmd === "tab.new" && args.props?.path === `${root}/a.txt`), false);

  // Cut into a collapsed nested folder expands ancestors, selects pasted file, and opens it.
  runs.length = 0;
  part.select(`${root}/a.txt`);
  press("x", { control: true });
  part.paste(`${root}/src/sub`, cx);
  await flush();
  assert.equal(part.folders.has("src"), true);
  assert.equal(part.folders.has("src/sub"), true);
  assert.deepEqual([...part.selected], [`${root}/src/sub/a.txt`]);
  assert.equal(sharedState["herdr-ade.fileClipboard"].mode, "copy");
  assert.deepEqual(sharedState["herdr-ade.fileClipboard"].items, [{ path: `${root}/src/sub/a.txt`, dir: false }]);
  assert.ok(runs.some(([cmd, args]) => cmd === "tab.new" && args.props?.path === `${root}/src/sub/a.txt`));

  // Partial failure keeps clipboard in cut mode and shows pastedMany + pasteFailed.
  failCopy = true;
  toasts.length = 0;
  part.clipboard("cut");
  part.paste(root, cx);
  await flush();
  assert.equal(sharedState["herdr-ade.fileClipboard"].mode, "cut", "cut stays cut on failure");
  assert.ok(toasts.some((m) => m.title === "Pasted 0, failed 1"));
  assert.ok(toasts.some((m) => m.title === "Paste failed: disk full"));
  failCopy = false;

  // Cross-machine refusal toasts and identical-path allowed (no self-drop rejection).
  toasts.length = 0;
  sharedState["herdr-ade.fileClipboard"] = { items: [{ path: `${root}/src`, dir: true }], on: "hop", mode: "copy" };
  part.paste(`${root}/src`, cx);
  await flush();
  assert.equal(toasts.at(-1).title, "Cannot copy files between these machines");

  sharedState["herdr-ade.fileClipboard"] = { items: [{ path: `${root}/src`, dir: true }], on: "down", mode: "copy" };
  part.paste(`${root}/src`, cx);
  await flush();
  assert.equal(toasts.at(-1).title, "Machine is unavailable: down");

  // Pending selection survives an in-flight refresh whose listing predates the paste.
  part.loading = true;
  part.selected = new Set([`${root}/src/sub/a.txt`]);
  part.pendingSelect = [`${root}/src/sub/a.txt`];
  part.entries.set("src/sub", []);
  part.pendingScan = { all: true, root: false, paths: null };
  part.pruneSelection();
  assert.deepEqual(part.pendingSelect, [`${root}/src/sub/a.txt`]);
  part.loading = false;
  part.pendingScan = null;

  // Context switch mid-paste does not corrupt the new space's folders/selection.
  sharedState["herdr-ade.fileClipboard"] = { items: [{ path: `${root}/src/sub/a.txt`, dir: false }], on: null, mode: "copy" };
  let finishCopy;
  const origExec = globalThis.__adePanelHost.exec;
  globalThis.__adePanelHost.exec = async (cmd, args) => {
    if (cmd === "sh" && args[1]?.includes("cp -R --")) {
      await new Promise((r) => { finishCopy = r; });
      return { code: 0, stdout: "", stderr: "" };
    }
    return origExec(cmd, args);
  };
  part.paste(`${root}/src`, cx);
  await flush();
  part.context = { key: "other", cwd: "/other", on: null, gitTop: null };
  part.root = "/other";
  part.folders = new Set();
  part.selected = new Set();
  part.pendingSelect = null;
  finishCopy();
  await flush();
  assert.equal(part.folders.size, 0, "stale paste does not expand folders in new space");
  assert.equal(part.pendingSelect, null, "stale paste does not set pendingSelect in new space");

  // Menu paste request via shared("herdr-ade.filesPaste") runs and clears; stale nonce ignored on init.
  globalThis.__adePanelHost.exec = origExec;
  part.root = root;
  part.on = null;
  sharedState["herdr-ade.filesPaste"] = { folder: root, root, on: null, nonce: "stale-1" };
  const fresh = new Files();
  fresh.init({}, cx);
  assert.equal(fresh.lastPasteNonce, "stale-1");
  fresh.close();

  sharedState["herdr-ade.filesPaste"] = { folder: root, root: "/other-root", on: null, nonce: "mismatch-1" };
  part.render(cx);
  const pasteTimer = timers.find((h) => h.ms === 0 && !h.cancelled);
  assert.ok(pasteTimer);
  pasteTimer.cancelled = true;
  pasteTimer.fn(cx);
  assert.equal(sharedState["herdr-ade.filesPaste"], null, "mismatched request is cleared without pasting");
  part.close();
});

test("FileMenu rows, icons, popup heights, and Host.init clearing persisted filesPaste", async () => {
  const sharedState = { "herdr-ade.filesPaste": { folder: "/repo", root: "/repo", on: null, nonce: "boot" } };
  const { PARTS } = await loadPanel("../mods/herdr-ade/main.js?pasteboot=1", {
    shared: (k) => sharedState[k],
    setShared: (k, v) => { sharedState[k] = v; },
    spaces: () => [],
    panes: () => [],
  });
  const host = new PARTS.host();
  host.init({}, context());
  assert.equal(sharedState["herdr-ade.filesPaste"], null, "Host.init clears persisted filesPaste");
  host.close();

  const overlays = [];
  globalThis.__adePanelHost = {
    spaces: () => [{ id: "s1", active: true, machine: null, folder: "/repo", tabs: [{ id: "t1" }] }],
    panes: () => [{ pane: "p1", tab: "t1", cwd: "/repo" }],
    focused: () => ({ space: "s1", tab: "t1", pane: "p1", cwd: "/repo" }),
    window: () => ({ platform: "linux", active: true }),
    shared: (k) => sharedState[k],
    setShared: (k, v) => { sharedState[k] = v; },
    openOverlay: (spec) => { overlays.push(spec); return "ov"; },
    exec: async () => ({ code: 1, stdout: "", stderr: "" }),
  };
  const part = new Files();
  part.root = "/repo";
  part.on = null;
  part.entries = new Map([["", [{ name: "src", dir: true }, { name: "a.txt", dir: false }]]]);

  part.select("/repo/src");
  part.menu({ name: "src", dir: true }, "src");
  assert.equal(overlays.at(-1).height, 415);

  part.select("/repo/a.txt");
  part.menu({ name: "a.txt", dir: false }, "a.txt");
  assert.equal(overlays.at(-1).height, 445);

  const fileMenu = new FileMenu();
  fileMenu.init(overlays.at(-1).props);
  const single = fileMenu.items();
  assert.equal(single.find(([, label]) => label === "Duplicate")[0], "copy-plus");
  assert.equal(single.find(([, label]) => label === "Copy")[0], "copy");
  assert.equal(single.find(([, label]) => label === "Cut")[0], "scissors");
  assert.equal(single.find(([, label]) => label === "Paste")[0], "copy");
  single.find(([, label]) => label === "Copy")[2]();
  assert.deepEqual({ ...sharedState["herdr-ade.fileClipboard"], nonce: undefined }, {
    items: [{ path: "/repo/a.txt", dir: false }],
    on: null,
    mode: "copy",
    nonce: undefined,
  });
  single.find(([, label]) => label === "Paste")[2]();
  assert.equal(sharedState["herdr-ade.filesPaste"].folder, "/repo");

  part.selected = new Set(["/repo/src", "/repo/a.txt"]);
  part.menu({ name: "a.txt", dir: false }, "a.txt");
  assert.equal(overlays.at(-1).height, 248);
  const bulk = new FileMenu();
  bulk.init(overlays.at(-1).props);
  assert.equal(bulk.items().length, 8);
  bulk.items().find(([, label]) => label === "Cut")[2]();
  assert.deepEqual({ ...sharedState["herdr-ade.fileClipboard"], nonce: undefined }, {
    items: [{ path: "/repo/src", dir: true }, { path: "/repo/a.txt", dir: false }],
    on: null,
    mode: "cut",
    nonce: undefined,
  });

  // Fallback to `selected` when `selectedItems` is absent.
  const bulkFallback = new FileMenu();
  bulkFallback.init({ path: "/repo/a.txt", dir: false, root: "/repo", on: null, selected: ["/repo/src", "/repo/src/x.js"] });
  bulkFallback.items().find(([, label]) => label === "Copy")[2]();
  assert.deepEqual({ ...sharedState["herdr-ade.fileClipboard"], nonce: undefined }, {
    items: [{ path: "/repo/src", dir: false }],
    on: null,
    mode: "copy",
    nonce: undefined,
  });
});

test("Files undo/redo (Ctrl/Cmd+Z, Ctrl/Cmd+Y, Ctrl/Cmd+Shift+Z), trash-only copy undo, barriers, and cross-machine copy redo", async () => {
  const root = "/repo";
  const sharedState = {};
  const toasts = [];
  const execCalls = [];
  let existing = new Set([`${root}/a.txt`, `${root}/sub`, `${root}/b.txt`]);
  let trashUnavailable = false;
  let tree = {
    "": [{ name: "sub", dir: true }, { name: "a.txt", dir: false }, { name: "b.txt", dir: false }],
    sub: [],
  };

  globalThis.__adePanelHost = {
    spaces: () => [{ id: "s1", active: true, machine: null, folder: root, tabs: [{ id: "t1" }] }],
    panes: () => [{ pane: "p1", tab: "t1", terminal: "local/t1", cwd: root, branch: "main", status: "idle", program: { shell: true } }],
    focused: () => ({ space: "s1", tab: "t1", pane: "p1", terminal: "local/t1", cwd: root }),
    window: () => ({ platform: "linux", active: true }),
    watchFolder: async () => new Promise(() => {}),
    shared: (k) => sharedState[k],
    setShared: (k, v) => { sharedState[k] = v; },
    notify: (msg) => { toasts.push(msg); return "toast"; },
    run: () => null,
    hc: async () => ({
      code: 0,
      stdout: JSON.stringify({ machines: [{ name: "dgx-1", target: "dgx-1", via: null, state: "connected" }] }),
      stderr: "",
    }),
    exec: async (cmd, args, opts) => {
      execCalls.push([cmd, args, opts]);
      if (cmd === "scp") return { code: 0, stdout: "", stderr: "" };
      if (cmd === "sh") {
        const script = args[1] ?? "";
        if (script.includes("[ -e \"$1\" ] || [ -L \"$1\" ]")) return { code: existing.has(args[3]) ? 0 : 1, stdout: "", stderr: "" };
        if (script.includes("cp -R --")) { existing.add(args[4]); return { code: 0, stdout: "", stderr: "" }; }
        if (script.includes("mv --")) {
          if (existing.has(args[4])) return { code: 1, stdout: "", stderr: "already exists" };
          existing.delete(args[3]); existing.add(args[4]);
          return { code: 0, stdout: "", stderr: "" };
        }
        if (script.includes("/usr/bin/trash")) {
          if (trashUnavailable) return { code: 1, stdout: "", stderr: "Trash is unavailable" };
          for (const p of args.slice(3)) existing.delete(p);
          return { code: 0, stdout: "", stderr: "" };
        }
        if (script.includes("kind=d")) {
          const path = args[3], folder = path === root ? "" : path.slice(root.length + 1);
          const entries = tree[folder] ?? [];
          return { code: 0, stdout: entries.map((e) => `${e.dir ? "d" : "f"}\0${e.name}\0`).join(""), stderr: "" };
        }
      }
      if (args.includes("--show-toplevel")) return { code: 0, stdout: `${root}\n`, stderr: "" };
      return { code: 0, stdout: "", stderr: "" };
    },
  };

  const timers = [];
  const cx = context();
  cx.timer = {
    after: (ms, fn) => { const h = { ms, fn, cancelled: false, cancel() { this.cancelled = true; } }; timers.push(h); return h; },
    every: (ms, fn) => { const h = { ms, fn, cancelled: false, cancel() { this.cancelled = true; } }; timers.push(h); return h; },
  };
  const part = new Files();
  part.init({}, cx);
  await flush();
  const node = walk(nodeOf, part.render(cx)).find(({ node }) => node.id === "files-tree").node;
  const onKeyDown = node.calls.find(([prop]) => prop === "on_key_down")[1][0];
  const press = (key, modifiers = {}) => {
    let stopped = false;
    onKeyDown({ key, modifiers }, { ...cx, stop_propagation: () => { stopped = true; } });
    return stopped;
  };

  // Empty undo/redo toasts.
  assert.equal(press("z", { control: true }), true);
  assert.equal(toasts.at(-1).title, "Nothing to undo");
  assert.equal(press("y", { control: true }), true);
  assert.equal(toasts.at(-1).title, "Nothing to redo");
  assert.equal(press("z", { control: true, alt: true }), false);

  // Same-machine copy-paste -> Ctrl+Z (trash unavailable keeps entry and never calls rm -rf).
  sharedState["herdr-ade.fileClipboard"] = { items: [{ path: `${root}/a.txt`, dir: false }], on: null, mode: "copy" };
  part.paste(root, cx);
  await flush();
  assert.ok(existing.has(`${root}/a copy.txt`));

  trashUnavailable = true;
  execCalls.length = 0;
  press("Z", { control: true });
  await flush();
  assert.equal(toasts.at(-1).title, "Cannot undo copy: Trash is unavailable");
  assert.equal(execCalls.some(([cmd, args]) => cmd === "sh" && args[1]?.includes("rm -rf")), false, "undo never permanently deletes");
  assert.ok(part.undo.peekUndo(), "entry stays on undo stack when trash is unavailable");

  // With trash available, Ctrl+Z trashes copy, Ctrl+Shift+Z redoes exact path.
  trashUnavailable = false;
  press("z", { control: true });
  await flush();
  assert.equal(existing.has(`${root}/a copy.txt`), false);
  assert.equal(toasts.at(-1).title, "Undid copy: moved 1 to Trash");
  press("Z", { control: true, shift: true });
  await flush();
  assert.equal(existing.has(`${root}/a copy.txt`), true);
  assert.equal(toasts.at(-1).title, "Redid copy (1)");

  // Same-machine cut-paste -> Ctrl+Z moves back and restores cut clipboard -> Ctrl+Y moves forward.
  sharedState["herdr-ade.fileClipboard"] = { items: [{ path: `${root}/b.txt`, dir: false }], on: null, mode: "cut" };
  part.paste(`${root}/sub`, cx);
  await flush();
  assert.equal(existing.has(`${root}/sub/b.txt`), true);
  assert.equal(sharedState["herdr-ade.fileClipboard"].mode, "copy");

  press("z", { platform: true });
  await flush();
  assert.equal(existing.has(`${root}/b.txt`), true);
  assert.equal(existing.has(`${root}/sub/b.txt`), false);
  assert.deepEqual({ ...sharedState["herdr-ade.fileClipboard"], nonce: undefined }, { items: [{ path: `${root}/b.txt`, dir: false }], on: null, mode: "cut", nonce: undefined });
  press("y", { control: true });
  await flush();
  assert.equal(existing.has(`${root}/sub/b.txt`), true);

  // No-op same-folder cut records nothing on the undo stack.
  const depthBefore = part.undo.undoList.length;
  sharedState["herdr-ade.fileClipboard"] = { items: [{ path: `${root}/a.txt`, dir: false }], on: null, mode: "cut" };
  part.paste(root, cx);
  await flush();
  assert.equal(part.undo.undoList.length, depthBefore);

  // Cross-machine copy undo (trash on destOn) and redo (re-transfers via scp).
  sharedState["herdr-ade.fileClipboard"] = { items: [{ path: "/remote/r.txt", dir: false }], on: "dgx-1", mode: "copy" };
  part.paste(root, cx);
  await flush();
  existing.add(`${root}/r.txt`);
  execCalls.length = 0;
  press("z", { control: true });
  await flush();
  assert.ok(execCalls.some(([cmd, args, opts]) => cmd === "sh" && !opts?.on && args[1]?.includes("/usr/bin/trash")));
  execCalls.length = 0;
  press("y", { control: true });
  await flush();
  assert.ok(execCalls.some(([cmd]) => cmd === "scp"), "cross-machine copy redo re-runs transfer");

  // Cross-machine cut pushes barrier and warns on permanent fallback.
  trashUnavailable = true;
  sharedState["herdr-ade.fileClipboard"] = { items: [{ path: "/remote/cut.txt", dir: false }], on: "dgx-1", mode: "cut" };
  part.paste(root, cx);
  await flush();
  assert.ok(toasts.some((m) => m.title === "Sources deleted permanently (Trash unavailable)"));
  const beforeBarrier = part.undo.undoList.length;
  press("z", { control: true });
  assert.equal(toasts.at(-1).title, "Cannot undo cross-machine cut");
  assert.equal(part.undo.undoList.length, beforeBarrier - 1, "barrier consumes only itself");

  // Stale timestamp does not drop a pending herdr-ade.fileUndo posted while hidden/on SCM.
  sharedState["herdr-ade.fileUndo"] = { nonce: "delayed-u", at: Date.now() - 10_000, record: { kind: "barrier", op: "create" } };
  part.render(cx);
  const undoTimer = timers.find((h) => h.ms === 0 && !h.cancelled);
  assert.ok(undoTimer);
  undoTimer.cancelled = true;
  undoTimer.fn(cx);
  assert.equal(sharedState["herdr-ade.fileUndo"], null);
  assert.deepEqual(part.undo.peekUndo(), { kind: "barrier", op: "create" });
  press("z", { control: true });
  assert.equal(toasts.at(-1).title, "Cannot undo creation");

  // Fresh delete barrier from FileDelete is recorded.
  sharedState["herdr-ade.fileUndo"] = { nonce: "new-u", at: Date.now(), record: { kind: "barrier", op: "delete" } };
  part.render(cx);
  const undoTimer2 = timers.find((h) => h.ms === 0 && !h.cancelled);
  undoTimer2.cancelled = true;
  undoTimer2.fn(cx);
  assert.deepEqual(part.undo.peekUndo(), { kind: "barrier", op: "delete" });
  press("z", { control: true });
  assert.equal(toasts.at(-1).title, "Cannot undo delete");
  part.close();
});

test("transfer progress strip delays 250ms, renders outside tree order, hides stop while finishing, and cancels next item", async () => {
  const root = "/repo";
  const sharedState = {};
  const timers = [];
  let releaseFirst;
  globalThis.__adePanelHost = {
    spaces: () => [{ id: "s1", active: true, machine: null, folder: root, tabs: [{ id: "t1" }] }],
    panes: () => [{ pane: "p1", tab: "t1", terminal: "local/t1", cwd: root }],
    focused: () => ({ space: "s1", tab: "t1", pane: "p1", terminal: "local/t1", cwd: root }),
    window: () => ({ platform: "linux", active: true }),
    watchFolder: async () => new Promise(() => {}),
    shared: (k) => sharedState[k],
    setShared: (k, v) => { sharedState[k] = v; },
    notify: () => "toast",
    run: () => null,
    exec: async (cmd, args) => {
      if (cmd === "sh" && args[1]?.includes("cp -R --")) {
        if (!releaseFirst) await new Promise((r) => { releaseFirst = r; });
        return { code: 0, stdout: "", stderr: "" };
      }
      if (cmd === "sh" && args[1]?.includes("[ -e \"$1\" ]")) return { code: 1, stdout: "", stderr: "" };
      if (cmd === "sh" && args[1]?.includes("kind=d")) return { code: 0, stdout: "f\0a.txt\0", stderr: "" };
      return { code: 0, stdout: "", stderr: "" };
    },
  };
  const cx = context();
  cx.timer = {
    after: (ms, fn) => { const h = { ms, fn, cancelled: false, cancel() { this.cancelled = true; } }; timers.push(h); return h; },
    every: (ms, fn) => { const h = { ms, fn, cancelled: false, cancel() { this.cancelled = true; } }; timers.push(h); return h; },
  };
  const part = new Files();
  part.init({}, cx);
  await flush();

  sharedState["herdr-ade.fileClipboard"] = {
    items: [{ path: `${root}/a.txt`, dir: false }, { path: `${root}/b.txt`, dir: false }],
    on: null,
    mode: "copy",
  };
  part.paste(root, cx);
  await flush();

  // Hidden before 250ms delay fires.
  let nodes = walk(nodeOf, part.render(cx));
  assert.equal(nodes.some((x) => x.node.id === "files-transfer"), false);

  // Fire 250ms show timer -> bottom strip renders outside this.order with Stop button.
  const showTimer = timers.find((h) => h.ms === 250 && !h.cancelled);
  assert.ok(showTimer);
  showTimer.fn(cx);
  nodes = walk(nodeOf, part.render(cx));
  assert.ok(nodes.some((x) => x.node.id === "files-transfer"));
  const stopBtn = nodes.find((x) => x.node.id === "files-transfer-stop")?.node;
  assert.ok(stopBtn);
  assert.ok(!part.order.some((p) => p.includes("files-transfer")));
  stopBtn.onClick({}, cx);
  assert.equal(part.transfer.stop, true);

  // Finishing phase hides Stop button.
  part.updateTransfer({ phase: "finishing" }, cx);
  nodes = walk(nodeOf, part.render(cx));
  assert.equal(nodes.some((x) => x.node.id === "files-transfer-stop"), false);

  // Completing hides strip immediately.
  releaseFirst();
  await flush();
  assert.equal(part.transfer, null);
  nodes = walk(nodeOf, part.render(cx));
  assert.equal(nodes.some((x) => x.node.id === "files-transfer"), false);

  // Batch drag/drop hides Stop button (cancellable: false) and ignores overlapping calls.
  part.startTransfer("move", 2, cx, { cancellable: false });
  part.transfer.shown = true;
  nodes = walk(nodeOf, part.render(cx));
  assert.ok(nodes.some((x) => x.node.id === "files-transfer"));
  assert.equal(nodes.some((x) => x.node.id === "files-transfer-stop"), false);
  const other = { verb: "copy" };
  part.finishTransfer(other, cx);
  assert.ok(part.transfer, "finishTransfer only clears its own state token");
  part.finishTransfer(part.transfer, cx);
  part.close();
});

test("FileMenu bulk Move to deduplicates ancestors and posts fileUndo, and Host.init clears persisted fileUndo", async () => {
  const sharedState = { "herdr-ade.fileUndo": { nonce: "boot-u", at: Date.now(), record: { kind: "barrier", op: "delete" } } };
  const { PARTS } = await loadPanel("../mods/herdr-ade/main.js?undoboot=1", {
    shared: (k) => sharedState[k],
    setShared: (k, v) => { sharedState[k] = v; },
    spaces: () => [],
    panes: () => [],
  });
  const host = new PARTS.host();
  host.init({}, context());
  assert.equal(sharedState["herdr-ade.fileUndo"], null);
  host.close();

  const execCalls = [];
  const { FileMenu: FM } = await loadPanel("../mods/herdr-ade/parts/fileMenu.js?undo=1", {
    window: () => ({ platform: "linux", active: true }),
    shared: (k) => sharedState[k],
    setShared: (k, v) => { sharedState[k] = v; },
    pickFolder: async () => "/dest",
    notify: () => "toast",
    exec: async (cmd, args) => {
      execCalls.push([cmd, args]);
      return { code: 0, stdout: "done 0\n", stderr: "" };
    },
  });
  const menu = new FM();
  menu.init({
    path: "/repo/dir",
    dir: true,
    root: "/repo",
    on: null,
    selected: ["/repo/dir", "/repo/dir/child.txt"],
    selectedItems: [{ path: "/repo/dir", dir: true }, { path: "/repo/dir/child.txt", dir: false }],
  });
  const cx = context();
  menu.pick(menu.items().find(([, label]) => label === "Move to…")[2], cx);
  await flush();
  assert.deepEqual(execCalls[0][1].slice(4), ["/repo/dir"], "distinctParents drops child inside selected folder");
  assert.deepEqual(sharedState["herdr-ade.fileUndo"].record, {
    kind: "move",
    on: null,
    items: [{ from: "/repo/dir", to: "/dest/dir", dir: true }],
  });
});

test("opening a file from Files keeps tree focus and allows Ctrl+C/V/Z while refresh is loading", async () => {
  const root = "/repo";
  const sharedState = {};
  const runs = [];
  const timers = [];
  let focusCalls = 0;
  let existing = new Set([`${root}/a.txt`]);

  globalThis.__adePanelHost = {
    spaces: () => [{ id: "s1", active: true, machine: null, folder: root, tabs: [{ id: "t1" }] }],
    panes: () => [{ pane: "p1", tab: "t1", terminal: "local/t1", cwd: root }],
    focused: () => ({ space: "s1", tab: "t1", pane: "p1", terminal: "local/t1", cwd: root }),
    window: () => ({ platform: "linux", active: true }),
    watchFolder: async () => new Promise(() => {}),
    shared: (k) => sharedState[k],
    setShared: (k, v) => { sharedState[k] = v; },
    notify: () => "toast",
    run: (name, args) => { runs.push([name, args]); return null; },
    exec: async (cmd, args) => {
      if (cmd === "sh" && args[1]?.includes("[ -e \"$1\" ] || [ -L \"$1\" ]")) return { code: existing.has(args[3]) ? 0 : 1, stdout: "", stderr: "" };
      if (cmd === "sh" && args[1]?.includes("cp -R --")) { existing.add(args[4]); return { code: 0, stdout: "", stderr: "" }; }
      if (cmd === "sh" && args[1]?.includes("/usr/bin/trash")) { for (const p of args.slice(3)) existing.delete(p); return { code: 0, stdout: "", stderr: "" }; }
      if (cmd === "sh" && args[1]?.includes("kind=d")) return { code: 0, stdout: "f\0a.txt\0", stderr: "" };
      return { code: 0, stdout: "", stderr: "" };
    },
  };
  const cx = context();
  const baseHandle = cx.focus_handle();
  cx.focus_handle = () => ({ ...baseHandle, focus: () => { focusCalls++; } });
  cx.timer = {
    after: (ms, fn) => { const h = { ms, fn, cancelled: false, cancel() { this.cancelled = true; } }; timers.push(h); return h; },
    every: (ms, fn) => { const h = { ms, fn, cancelled: false, cancel() { this.cancelled = true; } }; timers.push(h); return h; },
  };
  const part = new Files();
  part.init({}, cx);
  await flush();

  // Single click opens with autoFocus: false and schedules 40ms refocus back to the tree.
  part.beginPress({ dir: false }, "a.txt", `${root}/a.txt`, { modifiers: {}, position: { x: 0, y: 0 } }, cx);
  focusCalls = 0;
  part.endPress({ dir: false }, "a.txt", `${root}/a.txt`, cx);
  await flush();
  assert.equal(runs.at(-1)[1].props.autoFocus, false);
  const refocus = timers.find((h) => h.ms === 40 && !h.cancelled);
  assert.ok(refocus, "schedules 40ms refocus back to Files tree");
  const beforeTimer = focusCalls;
  refocus.fn(cx);
  assert.equal(focusCalls, beforeTimer + 1);

  // Ctrl+C -> Ctrl+V -> Ctrl+Z works immediately even while `loading` is true from background refresh.
  const node = walk(nodeOf, part.render(cx)).find(({ node }) => node.id === "files-tree").node;
  const onKeyDown = node.calls.find(([prop]) => prop === "on_key_down")[1][0];
  part.loading = true;
  onKeyDown({ key: "c", modifiers: { control: true } }, cx);
  assert.deepEqual({ ...sharedState["herdr-ade.fileClipboard"], nonce: undefined }, { items: [{ path: `${root}/a.txt`, dir: false }], on: null, mode: "copy", nonce: undefined });
  onKeyDown({ key: "v", modifiers: { control: true } }, cx);
  await flush();
  assert.equal(existing.has(`${root}/a copy.txt`), true);
  assert.equal(part.pasting, false, "pasting clears before openFile polling finishes");
  part.loading = true;
  onKeyDown({ key: "z", modifiers: { control: true } }, cx);
  await flush();
  assert.equal(existing.has(`${root}/a copy.txt`), false, "Ctrl+Z undoes immediately while refresh is loading");

  // onHide cancels any pending refocus timer.
  part.keepFocus(cx);
  const pending = timers.filter((h) => h.ms === 40 && !h.cancelled).at(-1);
  assert.ok(pending);
  part.onHide();
  assert.equal(pending.cancelled, true);

  // Undoing a move expands a collapsed destination folder; busy chords stop propagation.
  part.folders = new Set();
  part.undo.record({ kind: "move", on: null, items: [{ from: `${root}/sub/a.txt`, to: `${root}/a.txt`, dir: false }] });
  part.performUndo(cx);
  await flush();
  assert.equal(part.folders.has("sub"), true, "move undo expands collapsed original parent folder");
  part.pasting = true;
  let stopped = false;
  onKeyDown({ key: "z", modifiers: { control: true } }, { ...cx, stop_propagation: () => { stopped = true; } });
  assert.equal(stopped, true, "busy Ctrl+Z is swallowed so it never leaks as SIGTSTP");
  part.pasting = false;

  // Copy undo refuses dirty open file; fromCut undo preserves a newer clipboard; collapse prunes selection.
  sharedState["herdr-ade.dirty"] = { [`:${root}/a.txt`]: true };
  part.undo.record({ kind: "copy", srcOn: null, destOn: null, dest: root, items: [{ from: `${root}/b.txt`, to: `${root}/a.txt`, dir: false }] });
  part.performUndo(cx);
  await flush();
  assert.ok(part.undo.peekUndo(), "dirty copy undo keeps entry on stack");
  delete sharedState["herdr-ade.dirty"];

  part.folders = new Set(["src"]);
  part.entries.set("src", [{ name: "x.js", dir: false }]);
  part.selected = new Set([`${root}/src/x.js`]);
  part.toggle("src", cx);
  assert.equal(part.selected.size, 0, "collapsing folder prunes hidden selection");

  part.undo.record({ kind: "move", on: null, items: [{ from: `${root}/b.txt`, to: `${root}/a.txt`, dir: false }], fromCut: true, clipNonce: "old" });
  sharedState["herdr-ade.fileClipboard"] = { items: [{ path: `${root}/other.txt`, dir: false }], on: null, mode: "copy", nonce: "newer" };
  part.performUndo(cx);
  await flush();
  assert.equal(sharedState["herdr-ade.fileClipboard"].nonce, "newer", "fromCut undo does not clobber a newer clipboard");
  part.close();
});
