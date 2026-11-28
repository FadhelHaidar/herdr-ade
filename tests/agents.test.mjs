// Which agent a review goes to. Pure: no window, no Herdr call.
import assert from "node:assert/strict";
import { test } from "node:test";

const { pickAgent, groupAgents, agentOrder } = await import("../mods/herdr-ade/lib/agents.js");

const agent = (address, extra = {}) => ({ address, status: "idle", tab_name: address, ...extra });

test("a review goes to the agent with the keyboard", () => {
  const list = [agent("wsl/t1"), agent("wsl/t2", { focused: true }), agent("wsl/t3")];
  assert.equal(pickAgent(list), "wsl/t2");
});

test("the chosen agent is kept while it is still running", () => {
  const list = [agent("wsl/t1"), agent("wsl/t2", { focused: true })];
  assert.equal(pickAgent(list, "wsl/t1"), "wsl/t1");
  // It exited: fall back rather than send into nothing.
  assert.equal(pickAgent(list, "wsl/t9"), "wsl/t2");
});

test("with nobody focused the first agent gets it", () => {
  assert.equal(pickAgent([agent("wsl/t1"), agent("wsl/t2")]), "wsl/t1");
});

test("no agents means no target", () => {
  assert.equal(pickAgent([]), null);
  assert.equal(pickAgent(null), null);
  assert.equal(pickAgent([{ tab_name: "no address" }, null]), null);
});

test("the fleet is grouped by what needs the person, not by space", () => {
  const list = [
    agent("wsl/t1", { status: "idle" }),
    agent("wsl/t2", { status: "working" }),
    agent("wsl/t3", { status: "blocked" }),
    agent("wsl/t4", { status: "done" }),
    agent("wsl/t5", { status: "working" }),
    { tab_name: "not an agent" },
    agent("wsl/t6", { status: "something-new" }),
  ];
  const grouped = groupAgents(list);
  assert.deepEqual(grouped.map((group) => [group.status, group.agents.map((x) => x.address)]), [
    ["blocked", ["wsl/t3"]],
    ["working", ["wsl/t2", "wsl/t5"]],
    ["done", ["wsl/t4"]],
    ["idle", ["wsl/t1", "wsl/t6"]],
  ]);
  // Alt+Up / Alt+Down walk this order.
  assert.deepEqual(agentOrder(list), ["wsl/t3", "wsl/t2", "wsl/t5", "wsl/t4", "wsl/t1", "wsl/t6"]);
});

test("an empty fleet groups into nothing", () => {
  assert.deepEqual(groupAgents([]), []);
  assert.deepEqual(groupAgents(null), []);
  assert.deepEqual(agentOrder([{ tab_name: "no address" }]), []);
});
