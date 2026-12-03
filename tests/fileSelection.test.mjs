// Selecting rows in the Files panel: one click, ctrl-click, shift-click, and a
// drag onto a folder row. The selection is a set of absolute paths, because
// that is what the file operations take, and draw order decides a shift range.
import assert from "node:assert/strict";
import { test } from "node:test";

const { loadPanel, context } = await import("./panelHarness.mjs");
const { Files } = await loadPanel("../mods/herdr-ade/parts/files.js");

const part = () => {
  const files = new Files();
  files.root = "/r"; files.normRoot = "/r"; files.on = null;
  files.selected = new Set(); files.anchor = null; files.order = ["/r/a.txt", "/r/b.txt", "/r/sub"];
  files.press = null; files.drop = null;
  files.untrackedDirs = new Set(); files.untrackedSig = ""; files.ignored = new Set(); files.listingCache = new Map();
  files.entries = new Map([["", [{ name: "a.txt" }, { name: "b.txt" }, { name: "sub", dir: true }]]]);
  files.folders = new Set();
  files.invalidateAndRefresh = () => {};
  return files;
};
const cx = context();
const at = (x, y) => ({ modifiers: {}, position: { x, y } });

test("a plain click selects one row, ctrl-click toggles, shift-click takes the range", () => {
  const files = part();
  files.select("/r/a.txt");
  assert.deepEqual([...files.selected], ["/r/a.txt"]);
  files.select("/r/b.txt", { toggle: true });
  assert.deepEqual([...files.selected].sort(), ["/r/a.txt", "/r/b.txt"]);
  files.select("/r/sub", { range: true });
  assert.deepEqual([...files.selected], ["/r/b.txt", "/r/sub"], "the range starts at the last row clicked");
});

test("a folder cannot be dropped into itself or its own subtree", () => {
  const files = part();
  files.selected = new Set(["/r/sub"]);
  assert.equal(files.canDrop("/r/sub"), false);
  assert.equal(files.canDrop("/r/sub/deeper"), false);
  assert.equal(files.canDrop("/r"), true);
});

test("dragging a row onto a folder moves the selection there", async () => {
  const calls = [];
  globalThis.__adePanelHost = {
    exec: (cmd, args) => { calls.push([cmd, args]); return { code: 0, stdout: "done a.txt\n" }; },
    notify: () => null,
  };
  const files = part();
  // Press on the file, wiggle, cross the folder row.
  files.beginPress({ dir: false }, "a.txt", "/r/a.txt", at(0, 0), cx);
  files.overRow({ dir: false }, "/r/a.txt", at(1, 0), cx);
  assert.equal(files.drop, null, "a 1 px move is not a drag");
  files.overRow({ dir: true }, "/r/sub", at(20, 0), cx);
  assert.equal(files.drop, "/r/sub", "the folder under the pointer is highlighted");
  files.endPress({ dir: true }, "sub", "/r/sub", cx);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(calls.length, 1, "one call for the whole batch");
  const [cmd, args] = calls[0];
  assert.equal(cmd, "sh");
  assert.equal(args[3], "/r/sub", "the folder is $1, never shell text");
  assert.deepEqual(args.slice(4), ["/r/a.txt"]);
  assert.equal(files.selected.size, 0, "the selection moves with the files");
});

test("releasing without a target, or on empty space, drops the drag", () => {
  const files = part();
  files.beginPress({ dir: false }, "a.txt", "/r/a.txt", at(0, 0), cx);
  files.overRow({ dir: true }, "/r/sub", at(20, 0), cx);
  files.cancelPress(cx);
  assert.equal(files.press, null);
  assert.equal(files.drop, null);
});

test("a row that disappears from a loaded folder leaves the selection", () => {
  const files = part();
  files.selected = new Set(["/r/a.txt", "/r/gone.txt"]);
  files.pruneSelection();
  assert.deepEqual([...files.selected], ["/r/a.txt"]);
});

test("every row carries the press, release and drag handlers", async () => {
  const { nodeOf } = await loadPanel("../mods/herdr-ade/parts/files.js");
  const files = part();
  files.entries = new Map([["", [{ name: "a.txt" }, { name: "sub", dir: true }]]]);
  files.marks = {}; files.dirty = new Set(); files.ignored = new Set();
  files.limited = false; files.loading = false; files.error = null; files.pending = new Set();
  files.refresh = () => {}; files.detectExternalChanges = () => {};
  const root = nodeOf(files.render(context()));
  const seek = (node) => {
    if (!node) return null;
    if (node.id === "file-a.txt") return node;
    for (const child of node.children ?? []) { const found = seek(nodeOf(child)); if (found) return found; }
    return null;
  };
  const row = seek(root);
  assert.ok(row, "the row was drawn");
  const names = row.calls.map(([name]) => name);
  assert.ok(names.includes("on_mouse_down"), "press starts a selection or a drag");
  assert.ok(names.includes("on_mouse_up"), "release opens, toggles, or drops");
  assert.ok(names.includes("on_mouse_move"), "moving over a row picks the drop target");
  assert.ok(!names.includes("on_click"), "click is not used, so a drag never opens the file");
});

// Rows are built with .when(cond, fn); the harness records the call, so the
// opacity a row asked for is visible in its calls.
const rowCalls = (files, id) => {
  const { nodeOf } = files.__kit;
  const seek = (node) => {
    if (!node) return null;
    if (node.id === id) return node;
    for (const child of node.children ?? []) { const found = seek(nodeOf(child)); if (found) return found; }
    return null;
  };
  return seek(nodeOf(files.render(context())))?.calls ?? [];
};

test("ignored and untracked rows are dimmed, tracked ones are not", async () => {
  const { nodeOf } = await loadPanel("../mods/herdr-ade/parts/files.js");
  const files = part();
  files.__kit = { nodeOf };
  files.entries = new Map([["", [
    { name: "keep.js" }, { name: "new.txt" }, { name: "build", dir: true }, { name: "src", dir: true },
  ]]]);
  files.marks = { "/r/new.txt": "U" };
  files.dirty = new Set();
  files.ignored = new Set(["/r/build"]);
  files.untrackedDirs = new Set(["/r/src"]);
  files.limited = false; files.loading = false; files.error = null; files.pending = new Set();
  files.refresh = () => {}; files.detectExternalChanges = () => {};

  const dim = (id) => rowCalls(files, id).some(([name, args]) => name === "opacity" && args[0] === 0.5);
  assert.equal(dim("file-keep.js"), false, "a tracked, clean file is full strength");
  assert.equal(dim("file-new.txt"), true, "an untracked file is dimmed");
  assert.equal(dim("file-build"), true, "an ignored folder is dimmed");
  assert.equal(dim("file-src"), true, "a folder Git reports as wholly untracked is dimmed");
});

test("only the collapsed untracked folders come out of the untracked listing", async () => {
  const { Files } = await loadPanel("../mods/herdr-ade/parts/files.js");
  globalThis.__adePanelHost = { exec: async () => ({ code: 0, stdout: "src/new/\0notes.txt\0", stderr: "" }) };
  const files = new Files();
  files.listingCache = new Map(); files.normRoot = "/r";
  const entry = await files.readListing("untracked", "/r", null,
    ["ls-files", "--others", "--exclude-standard", "--directory", "-z"], (path) => path.endsWith("/"));
  assert.deepEqual([...entry.set], ["/r/src/new"]);
});

test("a dropped file is copied into the folder of the row it landed on", async () => {
  const calls = [];
  globalThis.__adePanelHost = {
    exec: async (...args) => { calls.push(args); return { code: 0, stdout: "done notes.md\n" }; },
    notify: () => null,
  };
  const files = part();
  files.invalidateAndRefresh = () => {};
  files.dropInto("/r/sub", { paths: ["C:\\Users\\me\\notes.md"] }, context());
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(calls.length, 1, "one batch call, and no wslpath for a local space");
  assert.equal(calls[0][1][3], "/r/sub", "the row's folder is the destination");
  assert.deepEqual(calls[0][1].slice(4), ["C:\\Users\\me\\notes.md"]);
});

test("a Windows path heading into a remote space is translated first", async () => {
  const calls = [];
  globalThis.__adePanelHost = {
    exec: async (...args) => { calls.push(args); return { code: 0, stdout: "/mnt/c/Users/me/notes.md\n" }; },
  };
  const files = part();
  files.on = "wsl";
  const paths = await files.dropPaths(["C:\\Users\\me\\notes.md", "/tmp/local.md"]);
  assert.deepEqual(paths, ["/mnt/c/Users/me/notes.md", "/tmp/local.md"]);
  assert.deepEqual(calls[0], ["wslpath", ["-u", "C:\\Users\\me\\notes.md"], { on: "wsl" }]);
});

test("rows take external drops and can be dragged out", async () => {
  const { nodeOf } = await loadPanel("../mods/herdr-ade/parts/files.js");
  const files = part();
  files.__kit = { nodeOf };
  files.entries = new Map([["", [{ name: "a.txt" }, { name: "sub", dir: true }]]]);
  files.marks = {}; files.dirty = new Set();
  files.refresh = () => {}; files.detectExternalChanges = () => {};
  const root = nodeOf(files.render(context()));
  const seek = (node) => {
    if (!node) return null;
    if (node.id === "file-sub") return node;
    for (const child of node.children ?? []) { const found = seek(nodeOf(child)); if (found) return found; }
    return null;
  };
  const row = seek(root), names = row.calls.map(([name]) => name);
  assert.ok(names.includes("on_drop"), "a folder row accepts dropped files");
  assert.ok(names.includes("drag_paths"), "a row can be dragged into a terminal");
});

test("a row press bubbles, so the app focuses the block and keeps the selection", async () => {
  const { nodeOf } = await loadPanel("../mods/herdr-ade/parts/files.js");
  const files = part();
  files.marks = {}; files.dirty = new Set();
  files.refresh = () => {}; files.detectExternalChanges = () => {};
  const root = nodeOf(files.render(context()));
  const seek = (node, id) => {
    if (!node) return null;
    if (node.id === id) return node;
    for (const child of node.children ?? []) { const found = seek(nodeOf(child), id); if (found) return found; }
    return null;
  };
  const row = seek(root, "file-a.txt"), tree = seek(root, "files-tree");
  assert.ok(row && tree, "the row and the tree were drawn");
  const handler = (node) => node.calls.find(([name, args]) => name === "on_mouse_down" && args[0] === "left")[1][1];

  const stopped = [];
  const cx = { ...context(), stop_propagation: () => stopped.push("stopped") };
  handler(row)({ position: { x: 0, y: 0 }, click_count: 1, modifiers: {} }, cx);
  assert.deepEqual(stopped, [], "the press is not swallowed: the app focuses the block on it");
  assert.deepEqual([...files.selected], ["/r/a.txt"]);

  handler(tree)({}, cx);
  assert.deepEqual([...files.selected], ["/r/a.txt"], "the bubbled press keeps the row's selection");

  files.select("/r/b.txt");
  handler(tree)({}, cx);
  assert.deepEqual([...files.selected], [], "a press on the empty space clears the selection");
});
