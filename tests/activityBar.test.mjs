// The activity rail and right-drawer mode switcher: Search/Agents target the
// left panel, Files/Source Control target the right drawer, and DrawerTabs
// switches between Files, Source Control, and All Changes inside the drawer.
import assert from "node:assert/strict";
import { test } from "node:test";

const harness = await import("./panelHarness.mjs");
let roster = [], runCalls = [], overlayCalls = [], layoutTree = {};
let execHandler = async () => ({ code: 1, stdout: "", stderr: "" });
const overrides = {
  agents: () => roster,
  run: (name, args) => { runCalls.push([name, args]); return null; },
  openOverlay: (opts) => { overlayCalls.push(opts); return "ov"; },
  layout: () => layoutTree,
  spaces: () => [{ id: "s1", active: true, machine: null, folder: "/repo", tabs: [] }],
  exec: (cmd, args, opts) => execHandler(cmd, args, opts),
};
const { ActivityBar, nodeOf } = await harness.loadPanel("../mods/herdr-ade/parts/activityBar.js", overrides);
const { DrawerTabs } = await harness.loadPanel("../mods/herdr-ade/parts/drawerTabs.js", overrides);
const { context, walk } = harness;

function rail() {
  const cx = context();
  const part = new ActivityBar();
  part.init({}, cx);
  return { part, cx };
}

test("the rail renders Search/Agents tabs and four bottom controls without left Files/SCM", () => {
  roster = [];
  layoutTree = {};
  const { part, cx } = rail();
  const ids = walk(nodeOf, part.render(cx)).map((entry) => entry.node.id).filter(Boolean);
  for (const id of ["rail", "rail-search", "rail-agents", "rail-panel", "rail-diff", "rail-settings", "rail-drawer"]) {
    assert.ok(ids.includes(id), `missing ${id}`);
  }
  for (const moved of ["rail-files", "rail-scm", "rail-changes"]) {
    assert.ok(!ids.includes(moved), `${moved} belongs on the right drawer, not the left rail`);
  }
});

test("blocked-agent badge uses the blocked colour and drawer badge uses the raised colour", () => {
  roster = [
    { address: "wsl/t1", status: "blocked" },
    { address: "wsl/t2", status: "blocked" },
    { address: "wsl/t3", status: "working" },
  ];
  layoutTree = {};
  const { part, cx } = rail();
  part.changed = 5;
  const found = walk(nodeOf, part.render(cx));

  const agentsBtn = found.find((entry) => entry.node.id === "rail-agents").node;
  const agentsBadge = agentsBtn.children.map(nodeOf).find((n) => n && n.children.includes("2"));
  assert.ok(agentsBadge, "agents badge shows blocked count");
  assert.equal(agentsBadge.bg, "#f00", "blocked badge uses th.blocked");

  const drawerBtn = found.find((entry) => entry.node.id === "rail-drawer").node;
  const drawerBadge = drawerBtn.children.map(nodeOf).find((n) => n && n.children.includes("5"));
  assert.ok(drawerBadge, "drawer toggle shows changed file count");
  assert.equal(drawerBadge.bg, "#111", "drawer badge uses th.raised");
});

test("clicking rail buttons opens Search/Agents on the left panel and toggles window controls", () => {
  roster = [];
  runCalls = [];
  overlayCalls = [];
  layoutTree = {
    id: "root",
    children: [
      { id: "panel", hidden: true, active: "search" },
      { id: "drawer", hidden: false, children: [{ id: "drawer-stack", active: "scm" }] },
    ],
  };
  const { part, cx } = rail();
  const found = walk(nodeOf, part.render(cx));

  found.find((entry) => entry.node.id === "rail-search").node.onClick({}, cx);
  found.find((entry) => entry.node.id === "rail-agents").node.onClick({}, cx);
  found.find((entry) => entry.node.id === "rail-panel").node.onClick({}, cx);
  found.find((entry) => entry.node.id === "rail-drawer").node.onClick({}, cx);
  found.find((entry) => entry.node.id === "rail-settings").node.onClick({}, cx);
  found.find((entry) => entry.node.id === "rail-diff").node.onClick({}, cx);

  assert.deepEqual(runCalls, [
    ["layout.show", { id: "panel" }],
    ["layout.select", { stack: "panel", child: "search" }],
    ["layout.show", { id: "panel" }],
    ["layout.select", { stack: "panel", child: "agents" }],
    ["layout.toggle", { id: "panel" }],
    ["layout.toggle", { id: "drawer" }],
    ["app.settings", undefined],
  ]);
  assert.equal(overlayCalls.length, 1);
  assert.equal(overlayCalls[0].props.part, "diff");
});

test("DrawerTabs switches between Files, Source Control, and All Changes and closes the drawer", () => {
  runCalls = [];
  layoutTree = {
    id: "root",
    children: [{ id: "drawer", hidden: false, children: [{ id: "drawer-stack", active: "scm" }] }],
  };
  const cx = context();
  const tabs = new DrawerTabs();
  tabs.init({}, cx);
  const found = walk(nodeOf, tabs.render(cx));
  const ids = found.map((entry) => entry.node.id).filter(Boolean);
  for (const id of ["drawer-tabs", "drawer-tab-files", "drawer-tab-scm", "drawer-tab-changes", "drawer-close"]) {
    assert.ok(ids.includes(id), `missing ${id}`);
  }
  assert.equal(found.find((entry) => entry.node.id === "drawer-tab-scm").node.bg, "#000", "active tab highlighted");
  assert.equal(found.find((entry) => entry.node.id === "drawer-tab-changes").node.bg, "#111");

  found.find((entry) => entry.node.id === "drawer-tab-changes").node.onClick({}, cx);
  found.find((entry) => entry.node.id === "drawer-tab-files").node.onClick({}, cx);
  found.find((entry) => entry.node.id === "drawer-close").node.onClick({}, cx);
  assert.deepEqual(runCalls, [
    ["layout.show", { id: "drawer" }],
    ["layout.select", { stack: "drawer-stack", child: "changes" }],
    ["layout.show", { id: "drawer" }],
    ["layout.select", { stack: "drawer-stack", child: "files" }],
    ["layout.hide", { id: "drawer" }],
  ]);
});

test("refresh reads repo status and updates the changed count", async () => {
  execHandler = async (_cmd, args) => {
    if (args.includes("--show-toplevel")) return { code: 0, stdout: "/repo/.git\n/repo\n", stderr: "" };
    if (args.includes("status")) return { code: 0, stdout: "M  a.txt\0?? b.txt\0", stderr: "" };
    if (args.includes("HEAD")) return { code: 0, stdout: "abc123\n", stderr: "" };
    return { code: 0, stdout: "", stderr: "" };
  };
  const { part } = rail();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(part.changed, 2);
});
