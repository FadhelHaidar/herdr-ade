// The pane header does not repeat the agent's working spinner: the tab and the space row
// already show it, and a second one sits right where the split/zoom/close buttons appear.
import assert from "node:assert/strict";
import { test } from "node:test";
import { context, loadPanel, walk } from "./panelHarness.mjs";

const aside = (status) => ({
  pane: "p1",
  status,
  title: "pi",
  cwd: "/home/dev/app",
  program: { agent: "pi", name: "pi", icon: "icons/pi.svg", tint: true },
});

async function header(status) {
  const { default: Pane, nodeOf } = await loadPanel(`../mods/ade-pane/main.js?${status}`, {
    props: () => ({ pane: "p1" }),
    panes: () => [aside(status)],
    home: () => "/home/dev",
  });
  const view = new Pane();
  view.init({}, context());
  return { tree: view.render(context()), nodeOf };
}

test("a working pane's header draws no spinner", async () => {
  const { tree, nodeOf } = await header("working");
  const calls = walk(nodeOf, tree).flatMap(({ node }) => node.calls.map(([name]) => name));
  assert.ok(!calls.includes("spin"), `no spin in the pane header: ${calls.join(",")}`);
});

test("the split, zoom and close controls are always drawn, no hover needed", async () => {
  const { tree, nodeOf } = await header("idle");
  const ids = walk(nodeOf, tree).map(({ node }) => node.id).filter(Boolean);
  for (const id of ["ph-r-p1", "ph-d-p1", "ph-z-p1", "ph-x-p1"]) assert.ok(ids.includes(id), `${id} in ${ids.join(",")}`);
});

test("a blocked pane still carries the Needs you chip", async () => {
  const { tree, nodeOf } = await header("blocked");
  const text = (el) => (typeof el === "string" ? [el] : (nodeOf(el)?.children ?? []).flatMap(text));
  assert.ok(text(tree).includes("Needs you"));
});
