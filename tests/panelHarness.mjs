// A stand-in for gpui and the Herdr host, so a panel can be rendered headless and
// its element tree inspected. Panels are chain-heavy builders; a lost closing
// paren still parses and quietly nests one block inside another, which only a
// look at the tree (or at the window) catches.
import { registerHooks } from "node:module";

const kit = `
const node = (tag) => ({ tag, id: null, bg: null, onClick: null, calls: [], children: [] });
const FORBIDDEN_IN_VLIST = new Set([
  "on_click", "on_hover", "on_mouse_down", "on_mouse_up", "on_mouse_move",
  "on_key_down", "on_key_up", "on_scroll_wheel", "on_focus", "on_blur",
  "on_drop", "on_drag_move", "on_size_change", "on_window_mouse_move", "on_window_mouse_up",
]);
const proxy = (n) => new Proxy({}, {
  get(_target, prop) {
    if (prop === "then") return undefined;
    if (prop === "__node") return n;
    if (globalThis.__adeInVirtualList > 0 && FORBIDDEN_IN_VLIST.has(String(prop))) {
      throw new Error(String(prop) + " is not allowed inside v_virtual_list item renderer");
    }
    if (prop === "when") return (cond, fn) => { if (cond) fn(proxy(n)); return proxy(n); };
    if (prop === "child") return (child) => { n.children.push(child); return proxy(n); };
    if (prop === "children") return (list) => { n.children.push(...list); return proxy(n); };
    if (prop === "id") return (id) => { n.id = id; return proxy(n); };
    if (prop === "bg") return (bg) => { n.bg = bg; return proxy(n); };
    if (prop === "on_click") return (fn) => { n.onClick = fn; return proxy(n); };
    return (...args) => { n.calls.push([String(prop), args]); return proxy(n); };
  },
});
export const nodeOf = (el) => (el ? el.__node : undefined);
export class View { init() {} render() { return div(); } close() {} }
export const div = () => proxy(node("div"));
export const svg = () => proxy(node("svg"));
export const image = () => proxy(node("image"));
`;

const base = `
import { div } from "gpui-kit";
const state = (options = {}) => ({
  value: () => options.value ?? "",
  set_value: (value) => { options.value = value; },
  on: () => true,
  focus() {}, blur() {}, release() {}, set_selected_range() {}, set_auto_grow() {},
});
export const v_flex = () => div();
export const h_flex = () => div();
export const Input = { new: () => div() };
export const Button = { new: (id) => {
  const el = div();
  el.__node.tag = "button";
  el.__node.id = id;
  return el;
} };
export const Textarea = { new: () => div() };
export const Popover = { new: () => div() };
export const HoverCard = { new: (id) => {
  const el = div();
  el.__node.tag = "hover_card";
  if (id !== undefined) el.__node.id = id;
  const p = new Proxy({}, {
    get(_t, prop) {
      if (prop === "then") return undefined;
      if (prop === "__node") return el.__node;
      if (prop === "trigger" || prop === "content") return (child) => { if (child) el.__node.children.push(child); el.__node.calls.push([String(prop), [child]]); return p; };
      const fn = el[prop];
      return (...args) => { fn(...args); return p; };
    },
  });
  return p;
} };
const scrollbar = (kind, id) => { const el = div(); el.__node.tag = "scrollbar"; el.__node.id = kind + ":" + id; return el; };
export const Scrollbar = { new: (id) => scrollbar("both", id), vertical: (id) => scrollbar("vertical", id), horizontal: (id) => scrollbar("horizontal", id) };
export const ScrollHandle = { new: () => {
  const calls = [];
  return {
    calls,
    scroll_to: (...args) => { calls.push(["scroll_to", args]); return null; },
    scroll_to_item: (...args) => { calls.push(["scroll_to_item", args]); return null; },
    offset: () => ({ x: 0, y: 0 }),
    content_size: () => ({ width: 0, height: 0 }),
    viewport_size: () => ({ width: 0, height: 0 }),
    release() { calls.push(["release", []]); return true; },
  };
} };
export const VirtualListScrollHandle = { new: () => ({ scroll_to_item: () => null, scroll_to_bottom: () => null, offset: () => ({ x: 0, y: 0 }), content_size: () => ({ width: 0, height: 0 }), viewport_size: () => ({ width: 0, height: 0 }), release() { return true; } }) };
export const EditorState = { new: (options = {}) => {
  let text = options.value ?? "", sel = { start: 0, end: 0 };
  return {
    value: () => text,
    on: () => true,
    set_value: (value) => { text = value; },
    set_selected_range: (range) => { sel = range; },
    selected_range: () => sel,
    focus() {}, blur() {}, set_soft_wrap() {}, release() {},
  };
} };
export const v_virtual_list = (id, itemCount, _sizes, getKey, render) => {
  const el = div();
  el.__node.tag = "v_virtual_list";
  el.__node.id = id;
  el.__node.itemCount = itemCount;
  el.__node.getKey = getKey;
  if (typeof render === "function" && itemCount > 0) {
    globalThis.__adeInVirtualList = (globalThis.__adeInVirtualList ?? 0) + 1;
    try {
      const items = render({ start: 0, end: itemCount }, { notify() { throw new Error("cx.notify() is not allowed inside v_virtual_list"); } }) ?? [];
      for (const item of items) el.__node.children.push(item);
    } finally {
      globalThis.__adeInVirtualList--;
    }
  }
  return el;
};
export const Editor = { new: () => div() };
export const TextView = { markdown: () => div() };
export const InputState = { new: (options) => state(options) };
export const TextareaState = { new: (options) => state(options) };
`;

const COLORS = {
  background: "#000", foreground: "#fff", muted: "#aaa", dim: "#888", border: "#333", raised: "#111",
  hover: "#222", selected: "#333", solid: "#08f", solid_foreground: "#fff", input: "#444", accent: "#08f",
  chrome: "#0a0a0a", ansi1: "#f00", ansi2: "#0f0", ansi3: "#ff0", ansi4: "#00f", ansi5: "#f0f",
  ansi6: "#0ff", blocked: "#f00", done: "#0f0", working: "#ff0", popover: "#111", selection: "#333", canvas: "#000",
};

// Every host call a panel reaches for. A test overrides the ones it cares about
// by setting globalThis.__adePanelHost.
const host = `
const overrides = () => globalThis.__adePanelHost ?? {};
const call = (name, fallback) => (...args) => (overrides()[name] ? overrides()[name](...args) : fallback(...args));
const colors = ${JSON.stringify(COLORS)};
export const theme = call("theme", () => colors);
export const shared = call("shared", () => undefined);
export const setShared = call("setShared", () => null);
export const spaces = call("spaces", () => []);
export const panes = call("panes", () => []);
export const focused = call("focused", () => null);
export const agents = call("agents", () => []);
export const window = call("window", () => ({ platform: "linux", active: true }));
export const exec = call("exec", async () => ({ code: 0, stdout: "", stderr: "" }));
export const hc = call("hc", async () => ({ code: 0, stdout: "", stderr: "" }));
export const readTextFile = call("readTextFile", async () => null);
export const writeTextFile = call("writeTextFile", async () => null);
export const appHome = call("appHome", () => "/tmp/ade-panel-home");
export const watchFolder = call("watchFolder", async () => []);
export const settings = call("settings", () => ({ dark: true, font_family: "Mono" }));
export const run = call("run", () => null);
export const openOverlay = call("openOverlay", () => "overlay");
export const closeOverlay = call("closeOverlay", () => null);
export const layout = call("layout", () => ({}));
export const props = call("props", () => ({}));
export const knownAgents = call("knownAgents", async () => []);
export const pickFolder = call("pickFolder", async () => null);
export const setAgentOrder = call("setAgentOrder", () => null);
export const terminals = call("terminals", () => []);
export const home = call("home", () => "/tmp");
export const checking = call("checking", () => false);
export const notify = call("notify", () => "toast");
export const keys = call("keys", () => ({}));
export const machines = call("machines", () => []);
export const updates = call("updates", () => ({ app: { ready: null }, notes: [], core: { version: null } }));
export const nextCommand = call("nextCommand", () => new Promise(() => {}));
`;

const data = (source) => "data:text/javascript," + encodeURIComponent(source);

/**
 * Imports a panel module with gpui and Herdr replaced. Returns the part class
 * plus the builder's `nodeOf`, which hands back a plain `{ tag, id, children }`.
 * @param {string} path module path relative to this file
 * @param {Record<string, Function>} [overrides] host calls the test supplies
 */
export async function loadPanel(path, overrides = {}) {
  globalThis.__adePanelHost = overrides;
  const hook = registerHooks({
    resolve: (id, ctx, next) => {
      if (id === "gpui-kit") return { url: data(kit), shortCircuit: true };
      if (id === "gpui-base") return { url: data(base), shortCircuit: true };
      if (id === "herdr") return { url: data(host), shortCircuit: true };
      return next(id, ctx);
    },
  });
  try {
    const module = await import(path);
    const { nodeOf } = await import("gpui-kit");
    return { ...module, nodeOf };
  } finally {
    hook.deregister();
  }
}

/** A context whose timers never fire and whose spawns run once. */
export function context() {
  const cx = {
    notify() {},
    stop_propagation() {},
    focus_handle: () => {
      let focused = false;
      return {
        focus() { focused = true; },
        blur() { focused = false; },
        is_focused: () => focused,
        release() { focused = false; return true; },
      };
    },
    write_to_clipboard() {},
    open_url() {},
    sleep: async () => {},
    spawn: (body) => { body(cx); return { cancel() {}, is_done: () => true }; },
    timer: { after: () => ({ cancel() {}, is_done: () => true }), every: () => ({ cancel() {}, is_done: () => true }) },
  };
  return cx;
}

/** Every element under `root`, with its depth (text children are skipped). */
export function walk(nodeOf, root, depth = 0, out = []) {
  const node = nodeOf(root);
  if (!node) return out;
  out.push({ node, depth });
  for (const child of node.children) walk(nodeOf, child, depth + 1, out);
  return out;
}

export function children(nodeOf, node) {
  return node.children.map((child) => nodeOf(child)).filter(Boolean);
}
