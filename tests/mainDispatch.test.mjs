// A key or palette entry for a panel that is not on screen: Host.command in
// main.js shows that panel's tab and hands the command over, because a hidden
// part hears nothing.
import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";

globalThis.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };

let layoutTree = {};
let overlaySeq = 0;
const calls = [], shared = {}, dispatch = [], closedOverlays = [];
const { PARTS, nodeOf } = await import("./panelHarness.mjs").then((h) => h.loadPanel("../mods/herdr-ade/main.js", {
  run: (name, args) => { calls.push([name, args]); dispatch.push([name, args]); return null; },
  setShared: (key, value) => { shared[key] = value; dispatch.push(["shared", key, value]); return null; },
  shared: (key) => shared[key],
  layout: () => layoutTree,
  spaces: () => [{ id: "s1", active: true, folder: "/repo", tabs: [] }],
  openOverlay: (spec) => { const id = `ov-${++overlaySeq}`; dispatch.push(["openOverlay", id, spec]); return id; },
  closeOverlay: (id) => { closedOverlays.push(id); dispatch.push(["closeOverlay", id]); return null; },
  readTextFile: async (path) => (path.endsWith(".svg") ? '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/></svg>' : "line1\nline2\nline3\n"),
}));
const { walk } = await import("./panelHarness.mjs");

test("Host.command('search') shows the panel and hands over a nonce", () => {
  assert.ok(PARTS.host.COMMANDS.includes("search"), "the host claims the search command");

  layoutTree = { id: "root", children: [{ id: "panel", children: [{ id: "drawer" }] }] };
  dispatch.length = 0;
  new PARTS.host().command("search");
  assert.equal(dispatch.length, 2, "show, then the shared handoff");
  assert.deepEqual(dispatch[0], ["layout.show", { id: "panel" }]);
  const [kind, key, payload] = dispatch[1];
  assert.equal(kind, "shared");
  assert.equal(key, "herdr-ade.command");
  assert.deepEqual(Object.keys(payload), ["name", "nonce", "at"]);
  assert.equal(payload.name, "search");
  assert.equal(typeof payload.at, "number");
  assert.match(payload.nonce, /^\d+:\d+$/, "the handoff carries a nonce so it runs once");
  assert.equal(shared["herdr-ade.command"], payload);
  layoutTree = {};
});

test("every palette entry, keybinding, and layout part resolves cleanly", async () => {
  const root = join(import.meta.dirname, "..");
  const mod = JSON.parse(await readFile(join(root, "mods/herdr-ade/mod.json"), "utf8"));
  const keys = JSON.parse(await readFile(join(root, "keys.json"), "utf8"));
  const layout = JSON.parse(await readFile(join(root, "layouts/herdr-ade.json"), "utf8"));

  const shipped = new Set(["workspace-chrome"]);
  const modChecks = [];
  let mountedModCount = 0;
  const walkLayout = (node) => {
    const modName = node?.content?.mod ?? node?.content?.pane?.header?.content?.mod;
    if (node?.content?.mod) mountedModCount++;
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
  assert.equal(mountedModCount, 6, "consolidated layout mounts exactly 6 mod blocks");

  const handled = new Set(Object.values(PARTS).flatMap((Part) => Part.COMMANDS ?? []));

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
  part.editorFocused = true;
  part.state.set_selected_range({ start: 9, end: 9 });
  part.command("splitRight", cx);
  assert.deepEqual(calls, [[
    "pane.split",
    {
      direction: "right",
      mod: "herdr-ade",
      props: { part: "editor", path: "/repo/app.js", on: null, root: "/repo", split: true, space: "s1", line: 2, column: 4 },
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
  for (let i = 0; i < 40 && part.kind === "loading"; i++) await new Promise((resolve) => setTimeout(resolve, 10));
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
    ["tab.new", { space: "s1", folder: "/repo" }],
    ["layout.show", { id: "sidebar" }],
  ]);
});

test("Host clears stale handoff keys on init, routes scm, and toggles Finder instead of stacking", () => {
  shared["herdr-ade.command"] = { name: "search", nonce: "stale" };
  shared["herdr-ade.finderOpen"] = "ov-stale";
  const host = new PARTS.host();
  host.init({}, { timer: { every: () => ({ cancel() {} }) } });
  assert.equal(shared["herdr-ade.command"], null);
  assert.equal(shared["herdr-ade.finderOpen"], null);

  assert.ok(PARTS.host.COMMANDS.includes("files"));
  assert.ok(PARTS.host.COMMANDS.includes("scm"));
  dispatch.length = 0;
  host.command("files");
  assert.deepEqual(dispatch[0], ["layout.show", { id: "panel" }]);
  assert.equal(dispatch[1][0], "shared");
  assert.equal(dispatch[1][2].name, "files");

  dispatch.length = 0;
  host.command("scm");
  assert.deepEqual(dispatch[0], ["layout.show", { id: "panel" }]);
  assert.equal(dispatch[1][0], "shared");
  assert.equal(dispatch[1][2].name, "scm");

  dispatch.length = 0;
  closedOverlays.length = 0;
  host.command("find");
  const opened = dispatch.find(([kind]) => kind === "openOverlay");
  assert.ok(opened);
  const ovId = opened[1];
  assert.equal(shared["herdr-ade.finderOpen"], ovId);
  host.command("find");
  assert.deepEqual(closedOverlays, [ovId]);
  assert.equal(shared["herdr-ade.finderOpen"], null);
});

test("Host.command('diff') opens the Diff tab at the checkout root, or the dialog outside a repository", async () => {
  const original = globalThis.__adePanelHost;
  const openDiff = async (folder, stdout) => {
    calls.length = 0;
    dispatch.length = 0;
    const cwd = [];
    globalThis.__adePanelHost = {
      ...original,
      spaces: () => [{ id: "s1", active: true, folder, tabs: [] }],
      exec: async (_cmd, _args, opts) => { cwd.push(opts?.cwd); return { code: stdout === null ? 128 : 0, stdout: stdout ?? "", stderr: "" }; },
    };
    new PARTS.host().command("diff", { spawn: (body) => { body(); } });
    await new Promise((resolve) => setTimeout(resolve, 10));
    return cwd;
  };

  const asked = await openDiff("/repo/sub", "/repo/.git\n/repo\n");
  assert.deepEqual(asked, ["/repo/sub"], "the terminal's folder is what gets resolved");
  const opened = calls.find(([name]) => name === "tab.new");
  assert.ok(opened, "a Diff tab opens in the space");
  assert.equal(opened[1].name, "Diff");
  assert.equal(opened[1].props.root, "/repo", "the checkout root, so pathspecs match");
  assert.equal(opened[1].props.file, null, "no file asked: the tab is an overview");
  assert.equal(dispatch.some(([kind]) => kind === "openOverlay"), false);

  await openDiff("/elsewhere", null);
  assert.equal(calls.length, 0, "no tab outside a repository");
  const dialog = dispatch.find(([kind]) => kind === "openOverlay");
  assert.ok(dialog, "the dialog says so instead");
  assert.equal(dialog[2].props.part, "diff");
  globalThis.__adePanelHost = original;
});

test("EditorPart gates shortcuts strictly to focused copy and keeps focus in Find on Enter/Shift+Enter", async () => {
  const EditorPart = PARTS.editor;
  const timers = [];
  let stateFocusCount = 0;
  let findFocusCount = 0;
  const mkCx = () => ({
    notify() {},
    stop_propagation() {},
    focus_handle: () => {
      let on = false;
      return { focus() { on = true; }, blur() { on = false; }, is_focused: () => on, release() { on = false; return true; } };
    },
    spawn: (body) => { body(mkCx()); },
    timer: {
      after: (ms, fn) => {
        const entry = { ms, fn, cancelled: false, cancel() { this.cancelled = true; } };
        timers.push(entry);
        return entry;
      },
      every: () => ({ cancel() {} }),
    },
  });
  const cx = mkCx();
  const a = new EditorPart();
  const b = new EditorPart();
  a.init({ path: "/repo/app.js", on: null, root: "/repo", space: "s1", split: true }, cx);
  b.init({ path: "/repo/app.js", on: null, root: "/repo", space: "s1", split: true }, cx);
  await new Promise((resolve) => setTimeout(resolve, 10));

  // Unfocused editors ignore shortcuts (no leak from drawer or inactive split pane).
  a.editorFocused = false;
  b.editorFocused = false;
  a.command("findInFile", cx);
  b.command("findInFile", cx);
  assert.equal(a.find, null);
  assert.equal(b.find, null);

  // Focusing only `a` lets `a` handle Find while `b` ignores it.
  a.editorFocused = true;
  a.command("findInFile", cx);
  b.command("findInFile", cx);
  assert.ok(a.find);
  assert.equal(b.find, null);

  // Either key closes whichever bar is open (a findCmdAt reset stands for a new press).
  const press = (name) => { a.findCmdAt = 0; a.command(name, cx); };
  press("findInFile");
  assert.equal(a.find, null, "Ctrl+F again closes the Find bar");
  press("gotoLine");
  assert.equal(a.find?.mode, "line");
  press("findInFile");
  assert.equal(a.find, null, "Ctrl+F closes the go-to-line bar");
  press("findInFile");
  assert.ok(a.find, "and opens Find again");

  // Wrap focus spies to verify step() reveals in editor then returns focus to Find input.
  a.state.focus = () => { stateFocusCount++; };
  a.find.input.focus = () => { findFocusCount++; };
  a.find.input.value = () => "line";
  timers.length = 0;
  const beforeTree = walk(nodeOf, a.render(cx));
  assert.ok(JSON.stringify(beforeTree).includes("0/3"), "shows 0/N before first match jump");
  a.step(1, cx);
  assert.equal(a.find.at, 0);
  assert.equal(stateFocusCount, 1);
  const refocus = timers.find((t) => t.ms === 0 && !t.cancelled);
  assert.ok(refocus, "schedules focus return to Find input");
  refocus.fn(cx);
  assert.equal(findFocusCount, 1);

  // goToLine releases inputs.line cleanly.
  a.openFind("line", cx);
  a.find.input.value = () => "2:1";
  a.goToLine(cx);
  assert.equal(a.find, null);
  assert.equal(a.inputs.line, undefined);

  // Unmodified Escape on editor root closes an open Find bar and cancels its focus timer.
  timers.length = 0;
  a.openFind("find", cx);
  const findTimer = timers.find((t) => t.ms === 30);
  assert.ok(findTimer);
  const rootEl = nodeOf(a.render(cx));
  const rootKey = rootEl.calls.find(([m]) => m === "on_key_down")?.[1]?.[0];
  assert.ok(rootKey);
  rootKey({ key: "escape", modifiers: {} }, cx);
  assert.equal(a.find, null);
  assert.equal(findTimer.cancelled, true, "closeFind cancels pending 30ms focus timer");

  // The bar answers on the release, which reaches the editor even when the press
  // itself never did; a press acts once, command and release together.
  let stopped = 0;
  const keyCx = { ...cx, stop_propagation() { stopped++; } };
  const ctrlF = { key: "f", keystroke: "ctrl-f", modifiers: { control: true } };
  const ctrlG = { key: "g", keystroke: "ctrl-g", modifiers: { control: true } };
  const rootUp = rootEl.calls.find(([m]) => m === "on_key_up")?.[1]?.[0];
  assert.ok(rootUp);
  a.findCmdAt = 0; // a press whose command never came
  rootUp(ctrlF, keyCx);
  assert.equal(a.find?.mode, "find", "a release with no command behind it opens the bar");
  assert.equal(stopped, 1, "and does not reach a key binding as well");
  rootUp(ctrlF, keyCx);
  assert.equal(a.find, null, "the next one closes it");
  rootUp(ctrlG, keyCx);
  assert.equal(a.find?.mode, "line");
  rootUp(ctrlF, keyCx);
  assert.equal(a.find, null, "Ctrl+F closes the go-to-line bar");
  a.findCmdAt = 0;
  a.command("findInFile", cx);
  assert.ok(a.find, "the command alone opens it");
  rootUp(ctrlF, keyCx);
  assert.ok(a.find, "and the release of that same press does nothing");
  assert.equal(stopped, 4, "the ignored release is not stopped");
  rootUp({ key: "f", keystroke: "ctrl-shift-f", modifiers: { control: true, shift: true } }, keyCx);
  assert.ok(a.find, "other chords are left alone");
  a.closeFind(cx);

  // find-bar handles Shift+Return as previous match, including wrapping to the last match when at=-1.
  a.openFind("find", cx);
  a.find.input.value = () => "line";
  const bar = walk(nodeOf, a.render(cx)).find((x) => x.node.id === "find-bar")?.node;
  const barKey = bar?.calls.find(([m]) => m === "on_key_down")?.[1]?.[0];
  assert.ok(barKey);
  barKey({ key: "return", modifiers: { shift: true } }, cx);
  assert.equal(a.find.at, 2, "Shift+Enter from at=-1 lands on the last match");
  barKey({ key: "return", modifiers: { shift: true } }, cx);
  assert.equal(a.find.at, 1);
  a.closeFind(cx);

  // Preview mode gates Find, Goto, Toggle Comment, and Toggle Wrap, and switching to Preview closes Find.
  const prevMdMode = globalThis.localStorage.getItem;
  globalThis.localStorage.getItem = (k) => (k === "mdMode" ? "preview" : prevMdMode.call(globalThis.localStorage, k));
  try {
    const mdPart = new EditorPart();
    mdPart.init({ path: "/repo/README.md", on: null, root: "/repo", space: "s1" }, cx);
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(mdPart.kind, "markdown");
    assert.equal(mdPart.mode, "preview");
    mdPart.rootFocus.focus();
    const beforeMd = mdPart.state.value();
    let replaceCalls = 0;
    mdPart.state.replace = () => { replaceCalls++; };
    mdPart.command("findInFile", cx);
    mdPart.command("gotoLine", cx);
    mdPart.command("toggleComment", cx);
    assert.equal(mdPart.find, null, "Preview mode ignores findInFile and gotoLine");
    assert.equal(replaceCalls, 0, "Preview mode never silently comments hidden source");
    assert.equal(mdPart.state.value(), beforeMd);

    // Switching from split to preview closes an open Find bar and focuses rootFocus.
    mdPart.mode = "split";
    mdPart.editorFocused = true;
    mdPart.command("findInFile", cx);
    assert.ok(mdPart.find);
    const previewSeg = walk(nodeOf, mdPart.render(cx)).find((x) => x.node.id === "m-preview")?.node;
    assert.ok(previewSeg?.onClick);
    previewSeg.onClick({}, cx);
    assert.equal(mdPart.mode, "preview");
    assert.equal(mdPart.find, null);
    assert.equal(mdPart.rootFocus.is_focused(), true);
    await mdPart.close();
  } finally {
    globalThis.localStorage.getItem = prevMdMode;
  }

  // Split editor pane handles pane-targeted discard-close via pane.close and clears dirty flag on close.
  calls.length = 0;
  shared["herdr-ade.dirty"] = { ":/repo/app.js": true };
  const splitEd = new EditorPart();
  splitEd.init({ path: "/repo/app.js", on: null, root: "/repo", space: "s1", split: true, pane: "p-split" }, cx);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(shared["herdr-ade.editorPanes"]?.["p-split"]?.path, "/repo/app.js");
  splitEd.dirty = true;
  shared["herdr-ade.dirty"] = { ":/repo/app.js": true };
  shared["herdr-ade.editorRequest"] = { key: ":/repo/app.js", action: "discard-close", tab: "t-mix", pane: "p-split", nonce: "req-pane-1" };
  timers.length = 0;
  splitEd.handleRequest(cx);
  const reqTimer = timers.find((t) => t.ms === 0 && !t.cancelled);
  assert.ok(reqTimer);
  reqTimer.fn(cx);
  assert.deepEqual(calls.at(-1), ["pane.close", { pane: "p-split" }]);
  // Closing a dirty editor directly clears herdr-ade.dirty and removes editorPanes entry.
  splitEd.dirty = true;
  shared["herdr-ade.dirty"] = { ":/repo/app.js": true };
  await splitEd.close();
  assert.equal(shared["herdr-ade.dirty"]?.[":/repo/app.js"], undefined);
  assert.equal(shared["herdr-ade.editorPanes"]?.["p-split"], undefined);

  // Plain text file still focuses EditorState on command("focus") even when mdMode === "preview".
  const prevGetItem = globalThis.localStorage.getItem;
  globalThis.localStorage.getItem = (k) => (k === "mdMode" ? "preview" : prevGetItem.call(globalThis.localStorage, k));
  try {
    let focusedText = 0;
    const textPart = new EditorPart();
    textPart.init({ path: "/repo/code.js", on: null, root: "/repo", space: "s1" }, cx);
    await new Promise((resolve) => setTimeout(resolve, 10));
    textPart.state.focus = () => { focusedText++; };
    textPart.command("focus", cx);
    assert.equal(focusedText, 1, "text file ignores mdMode=preview on focus command");
    await textPart.close();
  } finally {
    globalThis.localStorage.getItem = prevGetItem;
  }

  // SVG schedules initial focus after load, and hidden editors drop front() immediately.
  timers.length = 0;
  const svgPart = new EditorPart();
  svgPart.init({ path: "/repo/icon.svg", on: null, root: "/repo", space: "s1" }, cx);
  for (let i = 0; i < 40 && svgPart.kind === "loading"; i++) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(timers.some((t) => t.ms === 30 && !t.cancelled), "SVG load schedules deferred focus");
  svgPart.editorFocused = true;
  svgPart.findFocused = true;
  svgPart.isShown = () => false;
  assert.equal(svgPart.front(), false, "hidden editor never reports front()");
  svgPart.render(cx);
  assert.equal(svgPart.editorFocused, false);
  assert.equal(svgPart.findFocused, false);
  await svgPart.close();

  // A lone editor tab answers for Find even when nothing in it holds the keyboard.
  const lone = new EditorPart();
  lone.init({ path: "/repo/lone.js", on: null, root: "/repo", space: "s1" }, cx);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(lone.front(), false, "nothing in the lone tab holds the keyboard");
  lone.command("findInFile", cx);
  assert.equal(lone.find?.mode, "find", "a shown tab still opens its Find bar");
  lone.isShown = () => false;
  lone.command("gotoLine", cx);
  assert.equal(lone.find?.mode, "find", "a hidden tab answers for nothing");
  await lone.close();

  // autoFocus: false keeps load and jump from stealing focus, while a later main-panel jump and Edit click still focus.
  timers.length = 0;
  let noFocusCalls = 0;
  const passive = new EditorPart();
  passive.init({ path: "/repo/passive.js", on: null, root: "/repo", space: "s1", autoFocus: false }, cx);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(timers.some((t) => t.ms === 30 && !t.cancelled), false, "autoFocus: false skips initial deferred focus");
  passive.state.focus = () => { noFocusCalls++; };
  shared["herdr-ade.editorJump"] = { ":/repo/passive.js": { key: ":/repo/passive.js", space: "s1", line: 2, column: 1, autoFocus: false, nonce: "j-passive" } };
  timers.length = 0;
  passive.render(cx);
  const passiveJump = timers.find((t) => t.ms === 30 && !t.cancelled);
  assert.ok(passiveJump);
  passiveJump.fn(cx);
  assert.equal(noFocusCalls, 0, "autoFocus: false jump moves caret without focusing editor");
  shared["herdr-ade.editorJump"] = { ":/repo/passive.js": { key: ":/repo/passive.js", space: "s1", line: 1, column: 1, nonce: "j-main" } };
  timers.length = 0;
  passive.render(cx);
  const mainJump = timers.find((t) => t.ms === 30 && !t.cancelled);
  assert.ok(mainJump);
  mainJump.fn(cx);
  assert.equal(noFocusCalls, 1, "main-panel jump without autoFocus: false still focuses editor");
  timers.length = 0;
  passive.scheduleInitialFocus(cx, { force: true });
  assert.ok(timers.some((t) => t.ms === 30 && !t.cancelled), "forced toolbar Edit/Split switch still schedules focus");

  // markSaved keeps dirty=true when edits arrived while saveText was in flight.
  passive.dirty = true;
  passive.state.set_value("newer edit");
  const stillDirty = passive.markSaved("older text");
  assert.equal(stillDirty, true);
  assert.equal(passive.dirty, true);

  // handleRequest ignores hidden editors.
  passive.isShown = () => false;
  shared["herdr-ade.editorRequest"] = { key: ":/repo/passive.js", action: "discard-close", tab: "t-hid", nonce: "req-hid" };
  timers.length = 0;
  passive.handleRequest(cx);
  assert.equal(timers.length, 0, "hidden editor ignores editorRequest");

  // wake() resets autoFocus so waking a hibernated tab focuses normally.
  passive.hibernated = true;
  passive.wake(cx);
  assert.equal(passive.autoFocus, true);
  await passive.close();

  await a.close();
  await b.close();
});
