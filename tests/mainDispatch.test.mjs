// A key or palette entry for a panel that is not on screen: main.js shows that
// panel's tab and hands the command over, because a hidden part hears nothing.
import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";

globalThis.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };

const calls = [], shared = {}, commands = ["search", "save"];
// One command per turn, then silence (a real loop parks on nextCommand).
const nextCommand = () => (commands.length ? Promise.resolve(commands.shift()) : new Promise(() => {}));

const { default: HerdrAde, PARTS, TAB_COMMANDS, nodeOf } = await import("./panelHarness.mjs").then((h) => h.loadPanel("../mods/herdr-ade/main.js", {
  nextCommand,
  run: (name, args) => { calls.push([name, args]); return null; },
  setShared: (key, value) => { shared[key] = value; return null; },
  shared: (key) => shared[key],
  props: () => ({ part: "files" }),
  checking: () => false,
  readTextFile: async (path) => (path.endsWith(".svg") ? '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/></svg>' : "line1\nline2\nline3\n"),
}));
const { walk } = await import("./panelHarness.mjs");

test("a panel command from another tab shows that tab and hands the command over", async () => {
  const view = new HerdrAde();
  view.init({ part: "files" }, { spawn: (body) => { body({ notify() {} }); }, notify() {}, timer: { after: () => ({ cancel() {} }) } });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(calls, [
    ["layout.show", { id: "panel" }],
    ["layout.select", { stack: "panel-body", child: "search" }],
  ]);
  assert.equal(shared["herdr-ade.command"].name, "search");
  assert.ok(shared["herdr-ade.command"].nonce, "the handoff carries a nonce so it runs once");
});

test("every palette entry, keybinding, and layout part resolves cleanly", async () => {
  const root = join(import.meta.dirname, "..");
  const mod = JSON.parse(await readFile(join(root, "mods/herdr-ade/mod.json"), "utf8"));
  const keys = JSON.parse(await readFile(join(root, "keys.json"), "utf8"));
  const layout = JSON.parse(await readFile(join(root, "layouts/herdr-ade.json"), "utf8"));

  const shipped = new Set(["workspace-chrome"]);
  const modChecks = [];
  const walkLayout = (node) => {
    const modName = node?.content?.mod ?? node?.content?.pane?.header?.content?.mod;
    if (modName && !shipped.has(modName)) {
      modChecks.push(access(join(root, "mods", modName, "main.js")));
    }
    if (node?.content?.mod === "herdr-ade") {
      const part = node.content.props?.part;
      assert.ok(PARTS[part], `layout references unknown herdr-ade part "${part}"`);
    }
    for (const child of node?.children ?? []) walkLayout(child);
  };
  walkLayout(layout);
  await Promise.all(modChecks);

  const handled = new Set(Object.values(PARTS).flatMap((Part) => Part.COMMANDS ?? []));
  for (const [cmd, child] of Object.entries(TAB_COMMANDS)) {
    assert.ok(PARTS[child], `TAB_COMMANDS.${cmd} targets missing part "${child}"`);
    assert.ok(handled.has(cmd), `TAB_COMMANDS.${cmd} has no part claiming COMMANDS`);
  }

  for (const entry of mod.palette ?? []) {
    if (entry.command.startsWith("herdr-ade.")) {
      const name = entry.command.slice("herdr-ade.".length);
      assert.ok(handled.has(name), `palette command "${entry.command}" has no handler`);
    }
  }
  for (const scope of Object.values(keys)) {
    for (const binding of Object.values(scope)) {
      const cmd = typeof binding === "string" ? binding : binding?.command;
      if (typeof cmd === "string" && cmd.startsWith("herdr-ade.")) {
        const name = cmd.slice("herdr-ade.".length);
        assert.ok(handled.has(name), `keybinding command "${cmd}" has no handler`);
      }
    }
  }
});

test("EditorPart splitRight opens a split pane at the current caret line and column", async () => {
  calls.length = 0;
  const EditorPart = PARTS.editor;
  const part = new EditorPart();
  let pendingTimer = null;
  const cx = {
    notify() {},
    spawn: (body) => { body(cx); },
    timer: { after: (_ms, fn) => { pendingTimer = fn; return { cancel() {} }; }, every: () => ({ cancel() {} }) },
  };
  part.init({ path: "/repo/app.js", on: null, root: "/repo", space: "s1" }, cx);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(part.state, "editor loaded file text");
  // Move caret to line 2, column 4 ("line1\nlin|e2")
  part.state.set_selected_range({ start: 9, end: 9 });
  part.command("splitRight", cx);
  assert.deepEqual(calls, [[
    "pane.split",
    {
      direction: "right",
      mod: "herdr-ade",
      props: { part: "editor", path: "/repo/app.js", on: null, root: "/repo", space: "s1", line: 2, column: 4 },
    },
  ]]);

  // Pending jumps are consumed per-file without wiping another file's jump.
  shared["herdr-ade.editorJump"] = {
    ":/repo/app.js": { key: ":/repo/app.js", space: "s1", line: 3, column: 2, nonce: "n1" },
    ":/repo/other.js": { key: ":/repo/other.js", space: "s1", line: 9, column: 1, nonce: "n2" },
  };
  part.takeJump(cx);
  assert.ok(pendingTimer, "jump timer scheduled");
  pendingTimer(cx);
  assert.deepEqual(part.state.selected_range(), { start: 13, end: 13 });
  assert.deepEqual(Object.keys(shared["herdr-ade.editorJump"]), [":/repo/other.js"]);
});

test("EditorPart previews SVG files with zoom, backdrop, and Edit/Split/Preview controls", async () => {
  const EditorPart = PARTS.editor;
  const part = new EditorPart();
  const cx = {
    notify() {},
    spawn: (body) => { body(cx); },
    timer: { after: () => ({ cancel() {} }), every: () => ({ cancel() {} }) },
  };
  part.init({ path: "/repo/logo.svg", on: null, root: "/repo", space: "s1" }, cx);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(part.kind, "svg");
  assert.equal(part.mode, "preview");
  assert.deepEqual(part.image.size, { w: 24, h: 24 });

  const found = walk(nodeOf, part.render(cx));
  const ids = found.map((entry) => entry.node.id).filter(Boolean);
  for (const id of ["img-bg-canvas", "img-bg-dark", "img-bg-light", "img-zoom-out", "img-zoom-fit", "img-zoom-in", "m-edit", "m-split", "m-preview"]) {
    assert.ok(ids.includes(id), `missing ${id}`);
  }
  part.stepZoom(1, cx);
  assert.equal(part.zoom, 1.5);
  part.toggleZoom(cx);
  assert.equal(part.zoom, null);
  part.setImgBg("light", cx);
  assert.equal(part.imgBg, "light");
});

test("EditorPart Markdown preview uses overflow_y_scroll with paired Scrollbar", async () => {
  const EditorPart = PARTS.editor;
  const part = new EditorPart();
  const cx = {
    notify() {},
    spawn: (body) => { body(cx); },
    timer: { after: () => ({ cancel() {} }), every: () => ({ cancel() {} }) },
  };
  part.init({ path: "/repo/README.md", on: null, root: "/repo", space: "s1" }, cx);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(part.kind, "markdown");
  for (const mode of ["preview", "split"]) {
    part.mode = mode;
    const found = walk(nodeOf, part.render(cx));
    const scrollArea = found.find((entry) => entry.node.id === `md-${part.id}`);
    assert.ok(scrollArea, `missing md scroll container in ${mode}`);
    const methods = scrollArea.node.calls.map(([name]) => name);
    assert.ok(methods.includes("overflow_y_scroll"), `expected overflow_y_scroll in ${mode}`);
    assert.ok(!methods.includes("overflow_y_scrollbar"), `must not wrap absolute inset_0 in overflow_y_scrollbar (${mode})`);
    assert.ok(found.some((entry) => entry.node.tag === "scrollbar" && entry.node.id === `vertical:md-${part.id}`), `missing paired vertical Scrollbar in ${mode}`);
  }
});

test("Host handles newTerminal and focusSidebar commands", () => {
  calls.length = 0;
  const host = new PARTS.host();
  host.command("newTerminal");
  host.command("focusSidebar");
  assert.deepEqual(calls, [
    ["tab.new", {}],
    ["layout.show", { id: "sidebar" }],
  ]);
});
