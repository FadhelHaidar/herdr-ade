// An image that lives on another machine: base64 over exec, decoded here, written
// into the mod's cache so Herdr's image() can draw it.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const mock = "data:text/javascript," + encodeURIComponent(`
  export const appHome = () => globalThis.adeImageHost.home;
  export const exec = (...args) => globalThis.adeImageHost.exec(...args);
  export const readTextFile = async () => null;
  export const writeTextFile = async () => null;
  export const window = () => ({ platform: "linux" });
`);
const hook = registerHooks({ resolve: (id, ctx, next) => id === "herdr" ? { url: mock, shortCircuit: true } : next(id, ctx) });
const { cacheImage, imageSize, imageVersions } = await import("../mods/herdr-ade/lib/images.js");
hook.deregister();

const png = (width, height) => {
  const bytes = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes, 0);
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
};

function useHost({ home, exec }) {
  globalThis.adeImageHost = { home, exec };
}

test("an image from another machine is cached locally", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "ade img "));
  t.after(() => rm(home, { recursive: true, force: true }));
  const bytes = png(120, 80), calls = [];
  useHost({
    home,
    exec: async (cmd, args, opts) => { calls.push([cmd, args, opts]); return { code: 0, stdout: bytes.toString("base64") + "\n", stderr: "" }; },
  });

  await cacheImage("/home/x/logo.png", "mods/herdr-ade/.cache/view/abc.png", "wsl");
  assert.deepEqual(await readFile(join(home, "mods/herdr-ade/.cache/view/abc.png")), bytes);
  // One exec, on that machine, with the path as an argument.
  assert.equal(calls.length, 1);
  const [command, args, options] = calls[0];
  assert.equal(command, "sh");
  assert.equal(options.on, "wsl");
  assert.equal(args[3], "/home/x/logo.png");
  // And the cached copy is readable by the image header parser.
  assert.deepEqual(await imageSize("mods/herdr-ade/.cache/view/abc.png"), { w: 120, h: 80 });
});

test("an unreadable remote image is an error, not a broken picture", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "ade img "));
  t.after(() => rm(home, { recursive: true, force: true }));
  useHost({ home, exec: async () => ({ code: 1, stdout: "", stderr: "No such file" }) });
  await assert.rejects(cacheImage("/home/x/gone.png", "mods/herdr-ade/.cache/view/gone.png", "wsl"), /could not read the image/);
});

test("the working-tree side of a diff asks that machine, not this one", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "ade img "));
  t.after(() => rm(home, { recursive: true, force: true }));
  const bytes = png(40, 30), calls = [];
  useHost({
    home,
    exec: async (cmd, args, opts) => {
      calls.push([cmd, args, opts]);
      // Both the image fetch and git's blob read go through exec; the first has a
      // "base64" script, the second would write a local cache path from the remote.
      if (args[1] && args[1].includes("base64")) return { code: 0, stdout: bytes.toString("base64"), stderr: "" };
      return { code: 1, stdout: "", stderr: "no git here" };
    },
  });

  const versions = await imageVersions("/home/x/repo", { path: "logo.png", status: "M" }, "HEAD", null, "wsl");
  assert.ok(versions.after, "the working-tree image came from the space's machine");
  assert.equal(calls.length, 1, "no local git for a remote repo");
  assert.equal(calls[0][2].on, "wsl");
  assert.equal(await imageSize(versions.after).then((size) => size?.w), 40);
});
