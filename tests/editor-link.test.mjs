import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

const mock = "data:text/javascript," + encodeURIComponent(`
  export const spaces = () => globalThis.adeHost.spaces();
  export const panes = () => globalThis.adeHost.panes();
  export const focused = () => globalThis.adeHost.focused();
  export const run = (name, args) => globalThis.adeHost.run(name, args);
  export const shared = (key) => globalThis.adeHost.shared.get(key);
  export const setShared = (key, value) => { globalThis.adeHost.shared.set(key, value); };
  export const exec = (command, args, options) => globalThis.adeHost.exec(command, args, options);
  export const window = () => globalThis.adeHost.window();
  export const home = () => globalThis.adeHost.home();
`);
const hook = registerHooks({ resolve: (id, ctx, next) => id === "herdr" ? { url: mock, shortCircuit: true } : next(id, ctx) });
const {
  openEditor, openFile, adoptEditorTab, jumpPosition, lineColumnOffset, fileKey, findMatches,
  offsetPosition, openInSplit, toggleComments, commentLang, LANG, LINE_COMMENT, BLOCK_COMMENT,
} = await import("../mods/herdr-ade/lib/editor.js");
const { fileLinkTarget, parseRawFileLink } = await import("../mods/herdr-ade/lib/fileLink.js");
const { fileExists } = await import("../mods/herdr-ade/lib/fileops.js");
const { handleLink } = await import("../mods/herdr-ade/link.js");
hook.deregister();

const tab = (id, name) => ({ id, name });
const space = (id, tabs = [], extra = {}) => ({ id, active: true, machine: null, tabs, ...extra });

function useHost({ spaces = [], panes = [], focused = null, platform = "linux", home = "/home/me", remoteHome = "/home/remote", files = new Set(), afterRun } = {}) {
  const state = {
    spaces, panes, focused, platform, home, remoteHome, files, shared: new Map(), calls: [], execCalls: [],
  };
  const window = () => ({ platform: state.platform });
  const run = (name, args) => {
    state.calls.push({ name, args });
    afterRun?.(state, name, args);
  };
  const exec = async (command, args = [], options = {}) => {
    state.execCalls.push([command, args, options]);
    if (command === "powershell.exe") return { code: 0, stdout: state.files.size ? "true" : "false", stderr: "" };
    if (command === "sh" && args[1] === 'printf %s "$HOME"') return { code: 0, stdout: state.remoteHome, stderr: "" };
    if (command === "sh") return { code: state.files.has(args[3]) ? 0 : 1, stdout: "", stderr: "" };
    throw new Error(`unexpected command ${command}`);
  };
  state.run = run;
  state.exec = exec;
  state.window = window;
  globalThis.adeHost = {
    spaces: () => state.spaces,
    panes: () => state.panes,
    focused: () => state.focused,
    run: (name, args) => state.run(name, args),
    shared: state.shared,
    exec: (command, args, options) => state.exec(command, args, options),
    window: () => state.window(),
    home: () => state.home,
  };
  return state;
}

test("a raw file link keeps diagnostic coordinates and remote paths", () => {
  assert.deepEqual(parseRawFileLink("src/main.ts:42:7"), { path: "src/main.ts", line: 42, column: 7 });
  assert.deepEqual(parseRawFileLink("lib/a.rs:10"), { path: "lib/a.rs", line: 10, column: 1 });
  assert.deepEqual(parseRawFileLink("lib/a.rs:10-14"), { path: "lib/a.rs", line: 10, column: 1 });
  assert.deepEqual(parseRawFileLink("lib/a.rs#L10-L14"), { path: "lib/a.rs", line: 10, column: 1 });
  assert.deepEqual(parseRawFileLink("lib/a.rs#L10-14"), { path: "lib/a.rs", line: 10, column: 1 });
  assert.deepEqual(parseRawFileLink("./lib/a.rs"), { path: "./lib/a.rs", line: null, column: null });
  assert.deepEqual(parseRawFileLink(String.raw`C:\dir\a.ts:4:2`), { path: String.raw`C:\dir\a.ts`, line: 4, column: 2 });
  assert.deepEqual(parseRawFileLink(String.raw`C:\dir\a.ts`), { path: String.raw`C:\dir\a.ts`, line: null, column: null });
  assert.deepEqual(parseRawFileLink("~/proj/a.ts:8:3"), { path: "~/proj/a.ts", line: 8, column: 3 });
});

test("a raw file link rejects bare names, URLs, and malformed input", () => {
  assert.equal(parseRawFileLink("main.ts:12"), null);
  assert.equal(parseRawFileLink("src\\main.ts:12"), null);
  assert.equal(parseRawFileLink("https://example.com/main.ts:12"), null);
  assert.deepEqual(parseRawFileLink("src/a.ts:0"), { path: "src/a.ts:0", line: null, column: null });
  assert.equal(parseRawFileLink("src/a.ts\n:12"), null);
  assert.equal(parseRawFileLink(""), null);
  assert.equal(parseRawFileLink(null), null);
});

test("file links prefer a resolved literal path over their raw text", () => {
  const target = fileLinkTarget(
    { kind: "file", raw: "elsewhere.ts:9", path: "/repo/a:12.ts", line: 3, column: 4 },
    { cwd: "/repo", machine: "wsl" },
  );
  assert.deepEqual(target, { path: "/repo/a:12.ts", line: 3, column: 4 });
});

test("a remote raw file link resolves against the source cwd and machine", () => {
  const target = fileLinkTarget(
    { kind: "file", raw: "src/main.ts:42:7", path: null },
    { cwd: "/home/me/repo", machine: "wsl" },
  );
  assert.deepEqual(target, { path: "/home/me/repo/src/main.ts", line: 42, column: 7 });
  assert.deepEqual(
    fileLinkTarget({ kind: "file", raw: "src/main.ts", path: null, line: 7, column: 2 }, { cwd: "/home/me/repo" }),
    { path: "/home/me/repo/src/main.ts", line: 7, column: 2 },
  );
  assert.equal(fileLinkTarget({ kind: "file", raw: "src/main.ts:42", path: null }, { cwd: "C:\\repo" }).path, "C:\\repo\\src/main.ts");
  assert.equal(fileLinkTarget({ kind: "file", raw: "src/main.ts:42", path: null }, { cwd: null }), null);
  assert.equal(fileLinkTarget({ kind: "file", raw: "src/main.ts:42", path: null }, { cwd: "relative/cwd" }), null);
  assert.equal(fileLinkTarget({ kind: "url", raw: "https://example.com/a.ts", url: "https://example.com/a.ts" }), null);
  assert.deepEqual(
    fileLinkTarget({ kind: "file", raw: String.raw`C:\dir\a.ts:4:2`, path: null }, { cwd: String.raw`C:\other` }),
    { path: String.raw`C:\dir\a.ts`, line: 4, column: 2 },
  );
  assert.deepEqual(
    fileLinkTarget({ kind: "file", raw: "~/proj/a.ts:8:3", path: null }, { cwd: "/repo", home: "/home/me" }),
    { path: "/home/me/proj/a.ts", line: 8, column: 3 },
  );
  assert.deepEqual(
    fileLinkTarget({ kind: "file", raw: "~/proj/a.ts:8", path: null }, { cwd: String.raw`C:\repo`, home: String.raw`C:\Users\me` }),
    { path: String.raw`C:\Users\me\proj/a.ts`, line: 8, column: 1 },
  );
  assert.equal(fileLinkTarget({ kind: "file", raw: "~/proj/a.ts:8", path: null }, { cwd: "/repo" }), null);
  assert.equal(fileLinkTarget({ kind: "file", raw: "~other/a.ts:8", path: null }, { cwd: "/repo", home: "/home/me" }), null);
});

test("file URIs decode only local or localhost hosts", () => {
  assert.deepEqual(parseRawFileLink("file:///home/me/a%20b.ts"), { path: "/home/me/a b.ts", line: null, column: null });
  assert.deepEqual(parseRawFileLink("file://localhost/home/me/a.ts"), { path: "/home/me/a.ts", line: null, column: null });
  assert.equal(parseRawFileLink("file://server/share/a.ts"), null);
  assert.equal(parseRawFileLink("file:///home/me/%ZZ.ts"), null);
});

test("a 1-based line/column becomes a UTF-16 caret offset", () => {
  assert.equal(lineColumnOffset("a\nbc\ndef", 1, 1), 0);
  assert.equal(lineColumnOffset("a\nbc\ndef", 2, 2), 3);
  assert.equal(lineColumnOffset("a\nbc\ndef", 3, 99), 8);
  assert.equal(lineColumnOffset("a\r\nbc", 2, 3), 5);
  assert.equal(lineColumnOffset("a\nbc", 99, 1), 4);
  assert.equal(lineColumnOffset("a\nbc", 0, 1), null);
  assert.deepEqual(jumpPosition(12, 3), { line: 12, column: 3 });
  assert.deepEqual(jumpPosition(12, null), { line: 12, column: 1 });
  assert.equal(jumpPosition(0, 1), null);
  assert.equal(fileKey("/a.ts", "wsl"), "wsl:/a.ts");
});

test("an existing editor tab is selected and asked to jump", () => {
  const only = space("s1", [tab("wsl/t1", "a.ts"), tab("wsl/t2", "b.ts")], { machine: "wsl" });
  const host = useHost({ spaces: [only] });
  host.shared.set("herdr-ade.editors", {
    "wsl/t1": { path: "/repo/a.ts", on: "wsl", space: "s1" },
    "wsl/t2": { path: "/repo/b.ts", on: "wsl", space: "s1" },
  });
  const opened = openEditor({ space: "s1", path: "/repo/a.ts", on: "wsl", line: 12, column: 3 });
  assert.deepEqual(opened, { tab: "wsl/t1", created: false, space: "s1" });
  assert.deepEqual(host.calls, [{ name: "tab.select", args: { id: "wsl/t1" } }]);
  // A second rapid jump to another file must keep both pending requests intact.
  openEditor({ space: "s1", path: "/repo/b.ts", on: "wsl", line: 7, column: 1 });
  const jumps = host.shared.get("herdr-ade.editorJump");
  assert.deepEqual({ ...jumps["wsl:/repo/a.ts"], nonce: undefined }, { key: "wsl:/repo/a.ts", space: "s1", line: 12, column: 3, nonce: undefined });
  assert.deepEqual({ ...jumps["wsl:/repo/b.ts"], nonce: undefined }, { key: "wsl:/repo/b.ts", space: "s1", line: 7, column: 1, nonce: undefined });
});

test("a new editor tab carries its space, machine, and jump in props", () => {
  const only = space("s1", [], { machine: "wsl" });
  const host = useHost({
    spaces: [only],
    afterRun: (state, name, args) => {
      if (name === "tab.new") state.spaces[0].tabs.push(tab("wsl/t2", args.name));
    },
  });
  const opened = openEditor({ space: "s1", path: "/repo/a.ts", on: "wsl", root: "/repo", line: 9, column: 2 });
  assert.deepEqual(opened, { tab: "wsl/t2", created: true, space: "s1" });
  assert.deepEqual(host.calls[0], {
    name: "tab.new",
    args: {
      space: "s1", name: "a.ts", mod: "herdr-ade",
      props: { part: "editor", path: "/repo/a.ts", on: "wsl", root: "/repo", space: "s1", line: 9, column: 2 },
    },
  });
  assert.deepEqual(host.shared.get("herdr-ade.editors"), { "wsl/t2": { path: "/repo/a.ts", on: "wsl", space: "s1" } });

  // autoFocus: false is forwarded on both tab.new props and editorJump requests.
  openEditor({ space: "s1", path: "/repo/no-focus.ts", on: "wsl", root: "/repo", line: 3, autoFocus: false });
  assert.equal(host.calls.at(-1).args.props.autoFocus, false);
  openEditor({ space: "s1", path: "/repo/a.ts", on: "wsl", line: 5, autoFocus: false });
  assert.equal(host.shared.get("herdr-ade.editorJump")["wsl:/repo/a.ts"].autoFocus, false);
});

test("the same file in another space or machine opens its own tab", () => {
  const target = space("s1", []);
  const other = space("s2", [tab("t2", "a.ts")]);
  const host = useHost({
    spaces: [target, other],
    afterRun: (state, name, args) => {
      if (name === "tab.new") state.spaces[0].tabs.push(tab("t3", args.name));
    },
  });
  host.shared.set("herdr-ade.editors", { t2: { path: "/repo/a.ts", on: null, space: "s2" } });
  assert.deepEqual(openEditor({ space: "s1", path: "/repo/a.ts", on: null }), { tab: "t3", created: true, space: "s1" });
  host.spaces[0].tabs = [];
  host.shared.set("herdr-ade.editors", { t2: { path: "/repo/a.ts", on: "wsl", space: "s2" } });
  assert.deepEqual(openEditor({ space: "s1", path: "/repo/a.ts", on: null }), { tab: "t3", created: true, space: "s1" });
});

test("editor navigation does not fall back to a different space or machine", () => {
  const host = useHost({ spaces: [space("local"), space("wsl/other", [], { machine: "wsl", active: false })] });
  assert.equal(openEditor({ space: "wsl/gone", path: "/repo/a.ts", on: "wsl" }), null);
  assert.equal(openEditor({ path: "/repo/a.ts", on: "offline" }), null);
  assert.equal(host.calls.length, 0);
});

test("openFile waits for and records a tab when Herdr lists it later", async () => {
  const only = space("s1", [], { machine: "wsl" });
  let created = false;
  const host = useHost({ spaces: [only], afterRun: () => { created = true; } });
  const cx = {
    sleep: async () => {
      if (created) host.spaces[0].tabs.push(tab("t9", "a.ts"));
    },
  };
  assert.equal(await openFile(cx, { space: "s1", path: "/repo/a.ts", on: "wsl" }), "t9");
  assert.deepEqual(host.shared.get("herdr-ade.editors"), { t9: { path: "/repo/a.ts", on: "wsl", space: "s1" } });
});

test("an unclaimed editor tab claims itself, but a terminal tab does not", () => {
  let retry;
  const editorSpace = space("s1", [tab("t1", "a.ts")], { machine: "wsl" });
  const host = useHost({
    spaces: [editorSpace],
    panes: [{ tab: "t1", mod: "herdr-ade" }],
    focused: { space: "s1", tab: "t1" },
  });
  const cx = { timer: { after: (_ms, fn) => { retry = fn; } } };
  adoptEditorTab(cx, { space: "s1", path: "/repo/a.ts", on: "wsl" });
  assert.deepEqual(host.shared.get("herdr-ade.editors"), { t1: { path: "/repo/a.ts", on: "wsl", space: "s1" } });
  assert.equal(retry, undefined);

  host.shared.clear();
  host.panes = [];
  adoptEditorTab(cx, { space: "s1", path: "/repo/a.ts", on: "wsl" });
  assert.equal(host.shared.get("herdr-ade.editors"), undefined);
  assert.equal(typeof retry, "function");
});

test("the link handler opens an existing file and passes missing or malformed links", async () => {
  const only = space("s1", [], { machine: "wsl" });
  const host = useHost({
    spaces: [only],
    files: new Set(["/repo/src/a.ts"]),
    afterRun: (state, name, args) => {
      if (name === "tab.new") state.spaces[0].tabs.push(tab("t1", args.name));
    },
  });
  const click = (path, line, column) => ({
    link: { kind: "file", raw: `${path}:${line}:${column}`, path, line, column },
    source: { terminal: "t1", machine: "wsl", cwd: "/repo", pane: null, tab: null, space: "s1" },
  });
  assert.equal(await handleLink(click("/repo/src/a.ts", 3, 2)), "handled");
  const [command, args, options] = host.execCalls[0];
  assert.equal(command, "sh");
  assert.equal(options.timeout, 5000);
  assert.equal(args[3], "/repo/src/a.ts");
  assert.ok(!args[1].includes("/repo/src/a.ts"));
  assert.deepEqual(host.calls[0].args.props, { part: "editor", path: "/repo/src/a.ts", on: "wsl", root: "/repo", space: "s1", line: 3, column: 2 });

  assert.equal(await handleLink(click("/repo/src/missing.ts", 3, 2)), "pass");
  assert.equal(host.calls.length, 1);
  assert.equal(await handleLink({ link: { kind: "file", raw: "main.ts:2", path: null }, source: click("/x", 1, 1).source }), "pass");
  host.exec = async () => { throw new Error("machine offline"); };
  assert.equal(await handleLink(click("/repo/src/a.ts", 3, 2)), "pass");
  assert.equal(host.calls.length, 1);
});

test("the link handler resolves ~/ paths on local and remote machines", async () => {
  const localSpace = space("s-local", []);
  const remoteSpace = space("s-ssh", [], { machine: "ssh-box" });
  const host = useHost({
    spaces: [localSpace, remoteSpace],
    home: "/Users/me",
    remoteHome: "/home/dev",
    files: new Set(["/Users/me/notes/todo.md", "/home/dev/app/main.ts"]),
  });
  assert.equal(await handleLink({
    link: { kind: "file", raw: "~/notes/todo.md:5:2", path: null },
    source: { terminal: "t1", machine: null, cwd: "/Users/me/work", space: "s-local" },
  }), "handled");
  assert.deepEqual(host.calls[0].args.props, {
    part: "editor", path: "/Users/me/notes/todo.md", on: null, root: "/Users/me/work", space: "s-local", line: 5, column: 2,
  });

  assert.equal(await handleLink({
    link: { kind: "file", raw: "~/app/main.ts:12:4", path: null },
    source: { terminal: "t2", machine: "ssh-box", cwd: "/srv", space: "s-ssh" },
  }), "handled");
  assert.deepEqual(host.calls[1].args.props, {
    part: "editor", path: "/home/dev/app/main.ts", on: "ssh-box", root: "/srv", space: "s-ssh", line: 12, column: 4,
  });
});

test("the link handler passes when the space goes away or the app rejects tab.new", async () => {
  const path = "/repo/a.ts";
  const host = useHost({
    spaces: [space("wsl/s1", [], { machine: "wsl" })],
    files: new Set([path]),
    afterRun: () => { throw new Error("layout unavailable"); },
  });
  const link = { kind: "file", raw: path, path };
  assert.equal(await handleLink({ link }), "pass");
  assert.equal(await handleLink({ link, source: { space: "wsl/missing", machine: "wsl", cwd: "/repo" } }), "pass");
  assert.equal(host.calls.length, 0);
  assert.equal(await handleLink({ link, source: { space: "wsl/s1", machine: "wsl", cwd: "/repo" } }), "pass");
  assert.equal(host.calls.length, 1);
});

test("the link handler verifies a Windows-local path without putting it in the script", async () => {
  const only = space("s1", []);
  const path = String.raw`C:\Work & files\a'’b [x].ts`;
  const host = useHost({ spaces: [only], platform: "windows", files: new Set([path]) });
  const result = await handleLink({
    link: { kind: "file", raw: `${path}:4:2`, path, line: 4, column: 2 },
    source: { terminal: "t1", machine: null, cwd: String.raw`C:\Work & files`, pane: null, tab: null, space: "s1" },
  });
  assert.equal(result, "handled");
  const [command, args] = host.execCalls[0];
  assert.equal(command, "powershell.exe");
  assert.match(args.at(-1), /Test-Path -LiteralPath \$p -PathType Leaf/);
  assert.ok(args.at(-1).endsWith(String.raw`'C:\Work & files\a''’’b [x].ts'`));
  assert.ok(!args.at(-1).includes(path));
});

test("fileExists uses positional arguments on remote machines", async () => {
  const path = "/repo/a'; touch /tmp/pwned; '#.ts";
  const host = useHost({ files: new Set([path]) });
  assert.equal(await fileExists(path, "wsl"), true);
  const [command, args, options] = host.execCalls[0];
  assert.equal(command, "sh");
  assert.equal(options.on, "wsl");
  assert.equal(options.timeout, 5000);
  assert.equal(args[1], '[ -f "$1" ]');
  assert.equal(args[3], path);
  assert.ok(!args[1].includes("pwned"));
});

test("find in the file skips no match and ignores case", () => {
  const text = "Alpha alPHA alphabet\nbeta\n";
  const found = findMatches(text, "alpha");
  assert.deepEqual(found.map((m) => [m.start, m.end]), [[0, 5], [6, 11], [12, 17]]);
  assert.deepEqual(findMatches(text, "ALPHA"), found);
  assert.deepEqual(findMatches(text, "zzz"), []);
  assert.deepEqual(findMatches(text, ""), []);
  assert.deepEqual(findMatches(null, "a"), []);
});

test("find in the file does not find the same text twice", () => {
  assert.deepEqual(findMatches("aaaa", "aa").map((m) => m.start), [0, 2]);
  assert.equal(findMatches("a".repeat(50), "a", 10).length, 10);
});

test("find in the file falls back to an exact match where lowercasing moves offsets", () => {
  // "İ".toLowerCase() is two code units, so the folded text is longer than the original.
  const text = "İstanbul istanbul";
  const found = findMatches(text, "istanbul");
  assert.deepEqual(found.map((m) => text.slice(m.start, m.end)), ["istanbul"]);
});

test("a caret offset names the line and column it sits on", () => {
  const text = "one\ntwo\nthree";
  assert.deepEqual(offsetPosition(text, 0), { line: 1, column: 1 });
  assert.deepEqual(offsetPosition(text, 3), { line: 1, column: 4 });
  assert.deepEqual(offsetPosition(text, 4), { line: 2, column: 1 });
  assert.deepEqual(offsetPosition(text, 9), { line: 3, column: 2 });
  assert.deepEqual(offsetPosition(text, 999), { line: 3, column: 6 });
  assert.equal(offsetPosition(null, 0), null);
  assert.equal(offsetPosition(text, 1.5), null);
});

test("a split asks Herdr for a mod pane beside the focused one", () => {
  const host = useHost();
  openInSplit({ space: "s1", path: "/repo/a.ts", on: "wsl", root: "/repo", line: 7, column: 3 });
  const split = host.calls.find((call) => call.name === "pane.split");
  assert.ok(split, "pane.split was called");
  assert.deepEqual(split.args, {
    direction: "right",
    mod: "herdr-ade",
    props: { part: "editor", path: "/repo/a.ts", on: "wsl", root: "/repo", split: true, space: "s1", line: 7, column: 3 },
  });
  assert.equal(openInSplit({ path: "" }), null);
});

// ---- toggle comment (Ctrl+/) -------------------------------------------------

const applyToggle = (text, start, end, ext) => {
  const out = toggleComments(text, start, end, ext);
  if (!out) return null;
  return { ...out, text: text.slice(0, out.start) + out.text + text.slice(out.end) };
};

test("a caret comments its own line and stays a caret", () => {
  const text = "const a = 1;\n  const b = 2;\n";
  const out = applyToggle(text, 3, 3, "ts");
  assert.equal(out.text, "// const a = 1;\n  const b = 2;\n");
  assert.deepEqual(out.select, { start: 6, end: 6 });
  // and back again
  const back = applyToggle(out.text, out.select.start, out.select.end, "ts");
  assert.equal(back.text, text);
});

test("a selected block gets one marker per line, after the indentation", () => {
  const text = "function f() {\n  a();\n  b();\n}\n";
  const out = applyToggle(text, 1, text.indexOf("}\n"), "js");
  assert.equal(out.text, "// function f() {\n  // a();\n  // b();\n}\n");
  assert.deepEqual(out.select, { start: 0, end: out.text.indexOf("\n}") });
  assert.equal(applyToggle(out.text, out.select.start, out.select.end, "js").text, text);
});

test("a selection ending at a line start leaves that line alone", () => {
  const text = "a\nb\nc\n";
  // offsets 0..2 cover "a\n": the selection ends where "b" begins
  assert.equal(applyToggle(text, 0, 2, "js").text, "// a\nb\nc\n");
});

test("blank lines inside the block stay blank", () => {
  const text = "a\n\nb\n";
  assert.equal(applyToggle(text, 0, 4, "js").text, "// a\n\n// b\n");
});

test("each language family gets its own marker", () => {
  assert.equal(applyToggle("x = 1\n", 0, 0, "py").text, "# x = 1\n");
  assert.equal(applyToggle("local x = 1\n", 0, 0, "lua").text, "-- local x = 1\n");
  assert.equal(applyToggle("x\n", 0, 0, "ini").text, "# x\n");
  // block-only languages wrap once, and unwrap the way they wrapped
  const md = applyToggle("hello\n", 0, 0, "md");
  assert.equal(md.text, "<!-- hello -->\n");
  assert.equal(applyToggle(md.text, md.start, md.end, "md").text, "hello\n");
  assert.equal(applyToggle("a {}\n", 0, 0, "css").text, "/* a {} */\n");
});

test("CRLF text keeps every carriage return", () => {
  const text = "a\r\nb\r\nc\r\n";
  // 0..4 covers "a\r\nb"; the \r belongs to its own line
  const out = applyToggle(text, 0, 4, "js");
  assert.equal(out.text, "// a\r\n// b\r\nc\r\n");
  assert.equal(applyToggle(out.text, out.select.start, out.select.end, "js").text, text);
});

test("languages with no marker and no-op edits change nothing", () => {
  assert.equal(toggleComments('{"a": 1}\n', 0, 0, "json"), null);
  assert.equal(toggleComments("x\n", 0, 0, "xyz"), null);
  assert.equal(toggleComments("", 0, 0, "js"), null);
  assert.equal(toggleComments(null, 0, 0, "js"), null);
});

test("dotfiles and extensionless files still find a marker", () => {
  // the bug that made Ctrl+/ do nothing in .env: "env" is not an extension
  assert.equal(commentLang("/repo/.env"), "bash");
  assert.equal(commentLang("/repo/.env.local"), "bash");
  assert.equal(commentLang("/repo/Dockerfile"), "bash");
  assert.equal(commentLang("/repo/Makefile"), "bash");
  assert.equal(commentLang("/repo/.gitignore"), "bash");
  assert.equal(commentLang("/repo/.editorconfig"), "ini");
  assert.equal(commentLang("/repo/a.ts"), "js");
  assert.equal(commentLang("/repo/a.md"), "markdown");
  assert.equal(commentLang("/repo/a.xyz"), "xyz");
  assert.equal(commentLang("/repo/a"), "");
  assert.equal(applyToggle("A=1\nB=2\n", 0, 5, commentLang("/repo/.env")).text, "# A=1\n# B=2\n");
});

test("every language the editor colours has a comment decision", () => {
  const noComment = new Set(["json"]);
  for (const lang of new Set(Object.values(LANG))) {
    const known = LINE_COMMENT[lang] !== undefined || Boolean(BLOCK_COMMENT[lang]) || noComment.has(lang);
    assert.ok(known, `no comment table entry for ${lang}`);
  }
});
