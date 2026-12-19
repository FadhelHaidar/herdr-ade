// The new menu's "Start an agent" section: a malformed list from the cache or from the
// probe may cost that section its rows, never the whole popup.
import assert from "node:assert/strict";
import { test } from "node:test";
import { context, loadPanel, walk } from "./panelHarness.mjs";

const SPACES = () => [{ id: "s1", name: "app", active: true }];

/** Every string inside a rendered element tree. */
function texts(el, nodeOf) {
  if (typeof el === "string") return [el];
  const node = nodeOf(el) ?? el;
  if (!node || typeof node !== "object") return [];
  return (node.children ?? []).flatMap((child) => texts(child, nodeOf));
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

test("a malformed agent list leaves the popup usable and says the load failed", async () => {
  const written = [];
  const { default: NewMenu, nodeOf } = await loadPanel("../mods/ade-new-menu/main.js?garbage=1", {
    keys: () => [],
    spaces: SPACES,
    shared: () => "not a map",
    setShared: (key, value) => { written.push([key, value]); return null; },
    knownAgents: async () => null,
    exec: async () => ({ code: 1, stdout: "", stderr: "" }),
  });
  const view = new NewMenu();
  view.init({}, context());
  await settled();

  const tree = view.render();
  assert.deepEqual(texts(tree, nodeOf).filter((s) => s === "Could not load agents"), ["Could not load agents"]);
  assert.deepEqual(written, [], "a non-array never reaches shared()");
});

test("a well-formed list renders one row per agent, installed first with digits", async () => {
  const agents = [
    { key: "claude", name: "Claude Code", installed: true, icon: "icons/claude.svg", tint: true, run: ["claude"] },
    { key: "codex", name: "Codex", installed: true, icon: "icons/codex.svg", tint: true, run: ["codex"] },
    { key: "gem", name: "Gemini", installed: false, icon: "icons/gem.svg", tint: true, run: ["gem"] },
  ];
  const { default: NewMenu, nodeOf } = await loadPanel("../mods/ade-new-menu/main.js?list=1", {
    keys: () => [],
    spaces: SPACES,
    shared: (key) => (key === "ade.new-menu.agents" ? { "": agents } : undefined),
    setShared: () => null,
    knownAgents: async () => agents,
    exec: async () => ({ code: 1, stdout: "", stderr: "" }),
  });
  const view = new NewMenu();
  view.init({}, context());
  await settled();

  const tree = view.render();
  const ids = walk(nodeOf, tree).map(({ node }) => node.id).filter(Boolean);
  for (const id of ["agent-claude", "agent-codex", "agent-gem"]) assert.ok(ids.includes(id), `${id} in ${ids.join(",")}`);
  const strings = texts(tree, nodeOf);
  assert.deepEqual(strings.filter((s) => s === "1" || s === "2"), ["1", "2"], "digits follow the installed order");
  assert.equal(strings.filter((s) => s === "not installed").length, 1, "the missing agent is dimmed with a hint");
});
