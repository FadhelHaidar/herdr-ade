// The agents panel's shape: grouped sections, one row per agent, and the order
// handed to Herdr so Alt+Up / Alt+Down match what the panel shows.
import assert from "node:assert/strict";
import { test } from "node:test";

const harness = await import("./panelHarness.mjs");
const fleet = [
  { address: "wsl/t1", status: "working", tab_name: "api", app: "pi", space_name: "herdr-ade", focused: true },
  { address: "wsl/t2", status: "blocked", tab_name: "review", app: "claude-code", space_name: "other" },
  { address: "wsl/t3", status: "idle", tab_name: "shell", app: null, program: { name: "codex" }, space_name: "herdr-ade", pinned: true },
];
let order = null, roster = fleet, sent = 0, runCalls = [];
const { Agents, nodeOf } = await harness.loadPanel("../mods/herdr-ade/parts/agents.js", {
  agents: () => roster,
  setAgentOrder: (addresses) => { order = addresses; sent += 1; return null; },
  run: (name, args) => { runCalls.push([name, args]); return null; },
});
const { context, walk } = harness;

function panel() {
  const cx = context();
  const part = new Agents();
  part.init({}, cx);
  return { part, cx };
}

test("every agent gets a row, grouped with the blocked one first", () => {
  const { part, cx } = panel();
  const found = walk(nodeOf, part.render(cx));
  const ids = found.map((entry) => entry.node.id).filter(Boolean);
  assert.deepEqual(ids.filter((id) => id.startsWith("agent-") && !id.includes("peek") && !id.includes("pin") && !id.includes("stop")),
    ["agent-wsl/t2", "agent-wsl/t1", "agent-wsl/t3"]);
  // Rows sit under the list, not loose in the panel.
  const list = found.find((entry) => entry.node.id === "agents-list");
  for (const id of ["agent-wsl/t2", "agent-wsl/t1", "agent-wsl/t3"]) {
    assert.ok(found.find((entry) => entry.node.id === id).depth > list.depth);
  }
});

test("the panel tells Herdr the order it shows", () => {
  const { part, cx } = panel();
  part.render(cx);
  assert.deepEqual(order, ["wsl/t2", "wsl/t1", "wsl/t3"]);
});

test("peek, pin and stop exist where they make sense, and pin sends its toggled flag", () => {
  const { part, cx } = panel();
  runCalls = [];
  const found = walk(nodeOf, part.render(cx));
  const ids = found.map((entry) => entry.node.id).filter(Boolean);
  assert.ok(ids.includes("agent-peek-wsl/t1") && ids.includes("agent-pin-wsl/t1"));
  // Blocked and working agents can be interrupted; an idle one has nothing to stop.
  assert.ok(ids.includes("agent-stop-wsl/t2") && ids.includes("agent-stop-wsl/t1"));
  assert.ok(!ids.includes("agent-stop-wsl/t3"));

  const clickCx = { ...cx, stop_propagation() {} };
  found.find((entry) => entry.node.id === "agent-pin-wsl/t1").node.onClick({}, clickCx);
  found.find((entry) => entry.node.id === "agent-pin-wsl/t3").node.onClick({}, clickCx);
  assert.deepEqual(runCalls, [
    ["terminal.pin", { terminal: "wsl/t1", pinned: true }],
    ["terminal.pin", { terminal: "wsl/t3", pinned: false }],
  ]);
});

test("working group header lists every unique space with a working agent", () => {
  roster = [
    { address: "wsl/t1", status: "working", tab_name: "api", app: "pi", space_name: "alpha" },
    { address: "wsl/t2", status: "working", tab_name: "web", app: "pi", space_name: "beta" },
    { address: "wsl/t3", status: "working", tab_name: "cli", app: "pi", space_name: "alpha" },
  ];
  const { part, cx } = panel();
  const texts = JSON.stringify(walk(nodeOf, part.render(cx)).map((entry) => entry.node.children));
  assert.ok(texts.includes("alpha, beta"), texts);
  roster = fleet;
});

test("an empty fleet says so and clears the navigation order", () => {
  roster = [];
  order = null;
  const { part, cx } = panel();
  const found = walk(nodeOf, part.render(cx));
  const ids = found.map((entry) => entry.node.id).filter(Boolean);
  assert.deepEqual(ids.filter((id) => id.startsWith("agent-")), []);
  assert.ok(JSON.stringify(found.map((entry) => entry.node.children)).includes("No agents are running"));
  assert.deepEqual(order, [], "Alt+Up/Down must not walk agents that exited");
  roster = fleet;
});

test("the order is only handed over when it changes", () => {
  roster = fleet;
  const { part, cx } = panel();
  sent = 0;
  part.render(cx);
  assert.equal(sent, 1, "the first render tells Herdr");
  const first = order;
  part.render(cx);
  assert.equal(sent, 1, "a second render with the same fleet sends nothing new");
  roster = [fleet[0]];
  part.render(cx);
  assert.equal(sent, 2, "a changed fleet is sent");
  assert.deepEqual(order, ["wsl/t1"]);
  assert.notDeepEqual(order, first);
});
