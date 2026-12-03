// A Diff tab re-targets itself from takeTarget(), which render() calls. The
// host refuses cx.notify() during render and drops the whole frame, so the
// reload it starts has to wait for the render phase to end — otherwise the tab
// draws its top bar and stays blank below it.
import assert from "node:assert/strict";
import { test } from "node:test";

const { loadPanel, context } = await import("./panelHarness.mjs");
const { Diff } = await loadPanel("../mods/herdr-ade/parts/diff.js");

globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };

const target = { space: "s1", root: "/repo", file: "b.txt", staged: false, status: "M", nonce: "2" };
let diffTarget = null;

globalThis.__adePanelHost = {
  shared: (key) => (key === "herdr-ade.diffTarget" ? diffTarget : undefined),
  spaces: () => [{ id: "s1", active: true, machine: null, folder: "/repo", tabs: [{ id: "t1" }] }],
  here: () => ({ space: { id: "s1" }, cwd: "/repo", on: null, branch: "main" }),
  exec: async () => ({ code: 0, stdout: "", stderr: "" }),
};

test("a new diff target is taken after the render phase, not during it", () => {
  const part = new Diff();
  part.init({ part: "diff", mode: "tab", space: "s1", root: "/repo" }, context());
  const at = part.targetNonce;

  diffTarget = target;
  const timers = [];
  const cx = {
    ...context(),
    notify() { throw new Error("cx.notify() is not allowed during the 'render' phase"); },
    timer: { after: (ms, fn) => { timers.push(fn); return { cancel() {}, is_done: () => true }; }, every: () => ({ cancel() {}, is_done: () => true }) },
  };

  assert.doesNotThrow(() => part.render(cx), "render must not notify");
  assert.notEqual(part.targetNonce, at, "the target is recorded");
  assert.equal(part.askedFile, "b.txt");
  assert.equal(part.staged, false);
  assert.equal(part.file, null, "the old file is cleared until the reload lands");
  assert.equal(timers.length, 1, "the reload waits for the render phase to end");
  part.close();
});
