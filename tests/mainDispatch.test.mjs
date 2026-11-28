// A key or palette entry for a panel that is not on screen: main.js shows that
// panel's tab and hands the command over, because a hidden part hears nothing.
import assert from "node:assert/strict";
import { test } from "node:test";

const calls = [], shared = {}, commands = ["search", "agents", "save"];
// One command per turn, then silence (a real loop parks on nextCommand).
const nextCommand = () => (commands.length ? Promise.resolve(commands.shift()) : new Promise(() => {}));

const { default: HerdrAde } = await import("./panelHarness.mjs").then((h) => h.loadPanel("../mods/herdr-ade/main.js", {
  nextCommand,
  run: (name, args) => { calls.push([name, args]); return null; },
  setShared: (key, value) => { shared[key] = value; return null; },
  shared: (key) => shared[key],
  props: () => ({ part: "files" }),
  checking: () => false,
}));

test("a panel command from another tab shows that tab and hands the command over", async () => {
  const view = new HerdrAde();
  view.init({ part: "files" }, { spawn: (body) => { body({ notify() {} }); }, notify() {}, timer: { after: () => ({ cancel() {} }) } });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(calls, [
    ["layout.select", { stack: "panel", child: "search" }],
    ["layout.select", { stack: "panel", child: "agents" }],
  ]);
  assert.equal(shared["herdr-ade.command"].name, "agents");
  assert.ok(shared["herdr-ade.command"].nonce, "the handoff carries a nonce so it runs once");
});
