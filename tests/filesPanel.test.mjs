// The Files panel's root folder. An open file is a tab whose pane is a mod pane
// (`focused()` reports no terminal and no folder), so the tree has to keep the
// space's live folder instead of falling back to where the space was made.
import assert from "node:assert/strict";
import { test } from "node:test";

const { loadPanel, context } = await import("./panelHarness.mjs");
const { Files } = await loadPanel("../mods/herdr-ade/parts/files.js");

function rootWith({ folder = "/home/me", panes = [], focus = null } = {}) {
  globalThis.__adePanelHost = {
    spaces: () => [{ id: "s1", active: true, machine: null, folder, tabs: [{ id: "t1" }, { id: "t2" }] }],
    panes: () => panes,
    focused: () => focus,
    // Listing fails on purpose: the tree's root is decided before any folder is read.
    exec: async () => ({ code: 1, stdout: "", stderr: "no folder" }),
  };
  const part = new Files();
  part.init({}, context());
  return part.root;
}

test("a focused file tab keeps the space's live folder", () => {
  assert.equal(rootWith({
    folder: "/home/me",
    panes: [{ pane: "p1", tab: "t1", cwd: "/home/me/recon-graphrag" }],
    focus: { space: "s1", tab: "t2", pane: "p2", terminal: null, cwd: null },
  }), "/home/me/recon-graphrag");
});

test("a focused terminal still decides the folder", () => {
  assert.equal(rootWith({
    panes: [
      { pane: "p1", tab: "t1", cwd: "/repo" },
      { pane: "p2", tab: "t2", cwd: "/repo/sub" },
    ],
    focus: { space: "s1", tab: "t2", pane: "p2", terminal: "local/t2", cwd: "/repo/sub" },
  }), "/repo/sub");
});

test("a space with no terminal folder falls back to where it was made", () => {
  assert.equal(rootWith({
    folder: "/home/me",
    panes: [{ pane: "p2", tab: "t2", cwd: null }],
    focus: { space: "s1", tab: "t2", pane: "p2", terminal: null, cwd: null },
  }), "/home/me");
});
