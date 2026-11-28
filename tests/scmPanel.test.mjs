// The Source Control panel's shape, without a window: a stand-in for gpui renders
// the element tree into plain objects, so the test can say what the panel put
// where. It exists because a chain of builders can lose a closing paren, still
// parse, and quietly nest the commit box inside the header (that happened).
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

const kit = `
const node = (tag) => ({ tag, id: null, children: [] });
const proxy = (n) => new Proxy({}, {
  get(_target, prop) {
    if (prop === "then") return undefined;
    if (prop === "__node") return n;
    if (prop === "when") return (cond, fn) => { if (cond) fn(proxy(n)); return proxy(n); };
    if (prop === "child") return (child) => { n.children.push(child); return proxy(n); };
    if (prop === "children") return (list) => { n.children.push(...list); return proxy(n); };
    if (prop === "id") return (id) => { n.id = id; return proxy(n); };
    return () => proxy(n);
  },
});
export const nodeOf = (el) => el.__node;
export const div = () => proxy(node("div"));
export const svg = () => proxy(node("svg"));
export const image = () => proxy(node("image"));
export const theme = () => ({});
`;

const base = `
import { div } from "gpui-kit";
export const v_flex = () => div();
export const h_flex = () => div();
export const Input = { new: () => div() };
export const Textarea = { new: () => div() };
export const Scrollbar = { vertical: () => div() };
export const v_virtual_list = () => div();
export const Editor = { new: () => div() };
export const TextView = { markdown: () => div() };
const state = (options = {}) => ({
  value: () => options.value ?? "",
  set_value: (v) => { options.value = v; },
  on: () => true,
  focus() {}, blur() {}, release() {}, set_selected_range() {},
});
export const InputState = { new: (options) => state(options) };
export const TextareaState = { new: (options) => state(options) };
`;

const host = `
export const theme = () => ({ background: "#000", foreground: "#fff", muted: "#aaa", dim: "#888", border: "#333",
  raised: "#111", hover: "#222", selected: "#333", solid: "#08f", solid_foreground: "#fff", input: "#444",
  accent: "#08f", chrome: "#0a0a0a", ansi1: "#f00", ansi2: "#0f0", ansi3: "#ff0", ansi4: "#00f", ansi5: "#f0f",
  ansi6: "#0ff", blocked: "#f00", done: "#0f0", working: "#ff0", popover: "#111", selection: "#333", canvas: "#000" });
export const shared = () => undefined;
export const setShared = () => null;
export const spaces = () => [];
export const panes = () => [];
export const focused = () => null;
export const agents = () => [];
export const window = () => ({ platform: "linux", active: true });
export const exec = async () => ({ code: 0, stdout: "", stderr: "" });
export const hc = async () => ({ code: 0, stdout: "", stderr: "" });
export const readTextFile = async () => null;
export const writeTextFile = async () => null;
export const appHome = () => "/tmp/ade-panel-home";
export const watchFolder = async () => [];
export const settings = () => ({ dark: true, font_family: "Mono" });
export const run = () => null;
export const openOverlay = () => "overlay";
export const closeOverlay = () => null;
export const layout = () => ({});
export const props = () => ({});
`;

const data = (source) => "data:text/javascript," + encodeURIComponent(source);
const hook = registerHooks({
  resolve: (id, ctx, next) => {
    if (id === "gpui-kit") return { url: data(kit), shortCircuit: true };
    if (id === "gpui-base") return { url: data(base), shortCircuit: true };
    if (id === "herdr") return { url: data(host), shortCircuit: true };
    return next(id, ctx);
  },
});
const { Scm } = await import("../mods/herdr-ade/parts/scm.js");
const { nodeOf } = await import("gpui-kit");
hook.deregister();

function context() {
  const cx = {
    notify() {},
    spawn: (body) => { body(cx); return { cancel() {}, is_done: () => true }; },
    timer: { after: () => ({ cancel() {}, is_done: () => true }), every: () => ({ cancel() {}, is_done: () => true }) },
  };
  return cx;
}

// Every node under `root`, with its depth.
function walk(root, depth = 0, out = []) {
  const node = nodeOf(root);
  if (!node) return out; // text children are strings, not elements
  out.push({ node, depth });
  for (const child of node.children) walk(child, depth + 1, out);
  return out;
}

function panel() {
  const cx = context();
  const part = new Scm();
  part.init({}, cx);
  return { part, cx };
}

function children(node) {
  return node.children.map((child) => nodeOf(child)).filter(Boolean);
}

test("the panel puts its four parts side by side, not inside each other", () => {
  const { part, cx } = panel();
  const root = nodeOf(part.render(cx));
  assert.equal(root.id, "scm");
  assert.deepEqual(children(root).map((child) => child.tag), ["div", "div", "div", "div"]);

  const found = walk(part.render(cx));
  for (const id of ["scm-summary", "scm-body", "scm-fetch", "scm-pull", "scm-push", "scm-list", "scm-commit"]) {
    const at = found.filter((entry) => entry.node.id === id);
    assert.equal(at.length, 1, `${id} appears once`);
    assert.ok(at[0].depth <= 4, `${id} is not buried (depth ${at[0].depth})`);
  }
  // The commit box and the list are siblings of the header, the bug this guards.
  const box = found.find((entry) => entry.node.id === "scm-summary");
  assert.equal(box.depth, 2, "summary input sits in the commit box under the root");
  const list = found.find((entry) => entry.node.id === "scm-list");
  assert.equal(list.depth, 2, "the list is a top-level part of the panel");
});

test("staged and working-tree rows come from the two sides, not one list", () => {
  const { part, cx } = panel();
  part.root = "/repo";
  part.on = null;
  part.hasHead = true;
  part.staged = [{ path: "src/a.ts", status: "M" }, { path: "src/new.ts", status: "A" }];
  part.unstaged = [{ path: "src/b.ts", status: "M" }];
  part.untracked = [{ path: "notes.md", status: "?" }];
  part.conflicts = [{ path: "merge.txt", status: "UU" }];
  const found = walk(part.render(cx));
  const ids = found.map((entry) => entry.node.id).filter(Boolean);

  // Conflicts, staged and changes, each with its own group header.
  for (const row of ["conflict:merge.txt", "staged:src/a.ts", "staged:src/new.ts", "worktree:src/b.ts", "worktree:notes.md"]) {
    assert.ok(ids.includes(`scm-row-${row}`), `row ${row}`);
  }
  // A staged row offers unstage, not stage; a working-tree row the other way round.
  assert.ok(ids.includes("scm-unstage-staged:src/a.ts"));
  assert.ok(!ids.includes("scm-stage-staged:src/a.ts"));
  assert.ok(ids.includes("scm-stage-worktree:src/b.ts"));
  assert.ok(ids.includes("scm-discard-worktree:src/b.ts"));
  // A conflict row offers neither.
  assert.ok(!ids.some((id) => id.includes("conflict:merge.txt") && (id.startsWith("scm-stage-") || id.startsWith("scm-unstage-"))));
});
