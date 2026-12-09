// The search panel: results grouped by file, one row per hit, and an empty or
// failed search that says so instead of drawing nothing.
import assert from "node:assert/strict";
import { test } from "node:test";

const harness = await import("./panelHarness.mjs");
const runCalls = [];
const { Search, nodeOf } = await harness.loadPanel("../mods/herdr-ade/parts/search.js", {
  spaces: () => [{ id: "s1", active: true, folder: "/repo", tabs: [] }],
  run: (name, args) => { runCalls.push([name, args]); return null; },
});
const { context, walk } = harness;

function panel() {
  const cx = context();
  const part = new Search();
  part.init({}, cx);
  return { part, cx };
}

test("an empty query shows the field and nothing else", () => {
  const { part, cx } = panel();
  const found = walk(nodeOf, part.render(cx));
  assert.ok(found.some((entry) => entry.node.id === "search-list"));
  assert.ok(!found.some((entry) => String(entry.node.id ?? "").startsWith("sf-")));
});

test("hits are drawn in a virtual list under a header per file and dispatch clicks", () => {
  runCalls.length = 0;
  const { part, cx } = panel();
  part.query = "needle";
  part.root = "/repo";
  part.hits = 3;
  part.tool = "rg";
  part.groups = [
    { path: "src/a.ts", hits: [{ path: "src/a.ts", line: 4, column: 2, text: "  const needle = 1;" }, { path: "src/a.ts", line: 9, column: 1, text: "needle again" }] },
    { path: "notes.md", hits: [{ path: "notes.md", line: 1, column: null, text: "needle" }] },
  ];
  const found = walk(nodeOf, part.render(cx));
  const ids = found.map((entry) => entry.node.id).filter(Boolean);
  assert.deepEqual(ids.filter((id) => id.startsWith("sf-")), ["sf-src/a.ts", "sf-notes.md"]);
  assert.deepEqual(ids.filter((id) => id.startsWith("sh-")), ["sh-src/a.ts:0", "sh-src/a.ts:1", "sh-notes.md:0"]);
  // The rows sit under the virtualized list, not loose in the panel.
  const list = found.find((entry) => entry.node.id === "search-list");
  assert.equal(list.node.tag, "v_virtual_list");
  const rows = found.filter((entry) => String(entry.node.id ?? "").startsWith("sh-"));
  assert.ok(rows.every((row) => row.depth > list.depth), rows.map((row) => row.depth).join(","));

  const onItemClick = list.node.calls.find(([m]) => m === "on_item_click")?.[1]?.[0];
  assert.equal(typeof onItemClick, "function");
  onItemClick("sh-src/a.ts:1", cx);
  assert.ok(runCalls.some(([cmd, args]) => cmd === "tab.new" && args.props?.path === "/repo/src/a.ts" && args.props?.line === 9));
});

test("a failed search says what went wrong", () => {
  const { part, cx } = panel();
  part.query = "needle";
  part.error = "Search failed: not a git repository";
  const found = walk(nodeOf, part.render(cx));
  const texts = JSON.stringify(found.map((entry) => entry.node.children));
  assert.ok(texts.includes("not a git repository"), texts.slice(0, 200));
  assert.ok(!found.some((entry) => String(entry.node.id ?? "").startsWith("sf-")));
});
