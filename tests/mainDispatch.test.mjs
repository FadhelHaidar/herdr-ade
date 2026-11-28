// A key or palette entry for a panel that is not on screen: main.js shows that
// panel's tab and hands the command over, because a hidden part hears nothing.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";

globalThis.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };

const calls = [], shared = {}, commands = ["search", "agents", "save"];
// One command per turn, then silence (a real loop parks on nextCommand).
const nextCommand = () => (commands.length ? Promise.resolve(commands.shift()) : new Promise(() => {}));

const { default: HerdrAde, PARTS, TAB_COMMANDS } = await import("./panelHarness.mjs").then((h) => h.loadPanel("../mods/herdr-ade/main.js", {
  nextCommand,
  run: (name, args) => { calls.push([name, args]); return null; },
  setShared: (key, value) => { shared[key] = value; return null; },
  shared: (key) => shared[key],
  props: () => ({ part: "files" }),
  checking: () => false,
  readTextFile: async () => "line1\nline2\nline3\n",
}));

test("a panel command from another tab shows that tab and hands the command over", async () => {
  const view = new HerdrAde();
  view.init({ part: "files" }, { spawn: (body) => { body({ notify() {} }); }, notify() {}, timer: { after: () => ({ cancel() {} }) } });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(calls, [
    ["layout.show", { id: "panel" }],
    ["layout.select", { stack: "panel", child: "search" }],
    ["layout.show", { id: "panel" }],
    ["layout.select", { stack: "panel", child: "agents" }],
  ]);
  assert.equal(shared["herdr-ade.command"].name, "agents");
  assert.ok(shared["herdr-ade.command"].nonce, "the handoff carries a nonce so it runs once");
});

test("every palette entry, keybinding, and layout part resolves cleanly", async () => {
  const root = join(import.meta.dirname, "..");
  const mod = JSON.parse(await readFile(join(root, "mods/herdr-ade/mod.json"), "utf8"));
  const keys = JSON.parse(await readFile(join(root, "keys.json"), "utf8"));
  const layout = JSON.parse(await readFile(join(root, "layouts/herdr-ade.json"), "utf8"));

  const walkLayout = (node) => {
    const part = node?.content?.props?.part;
    if (part) assert.ok(PARTS[part], `layout references unknown part "${part}"`);
    for (const child of node?.children ?? []) walkLayout(child);
  };
  walkLayout(layout);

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
