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
const { IMAGE_CACHE, cacheImage, ensureDrawable, imageSize, imageVersions, isImage, isSvg, parseImageSize, formatBytes } = await import("../mods/herdr-ade/lib/images.js");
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

  await cacheImage("/home/x/logo.png", `${IMAGE_CACHE}/view/abc.png`, "wsl");
  assert.deepEqual(await readFile(join(home, `${IMAGE_CACHE}/view/abc.png`)), bytes);
  assert.ok(IMAGE_CACHE.startsWith("data/") && !IMAGE_CACHE.includes("/."), "image cache must live under data/ without hidden dot segments");
  // One exec, on that machine, with the path as an argument.
  assert.equal(calls.length, 1);
  const [command, args, options] = calls[0];
  assert.equal(command, "sh");
  assert.equal(options.on, "wsl");
  assert.equal(args[3], "/home/x/logo.png");
  // And the cached copy is readable by the image header parser.
  assert.deepEqual(await imageSize(`${IMAGE_CACHE}/view/abc.png`), { w: 120, h: 80 });
});

test("an unreadable remote image is an error, not a broken picture", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "ade img "));
  t.after(() => rm(home, { recursive: true, force: true }));
  useHost({ home, exec: async () => ({ code: 1, stdout: "", stderr: "No such file" }) });
  await assert.rejects(cacheImage("/home/x/gone.png", `${IMAGE_CACHE}/view/gone.png`, "wsl"), /could not read the image/);
});

test("remote image diffs load both historical blob and working tree from that machine", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "ade img "));
  t.after(() => rm(home, { recursive: true, force: true }));
  const beforeBytes = png(20, 15), afterBytes = png(40, 30), calls = [];
  useHost({
    home,
    exec: async (cmd, args, opts) => {
      calls.push([cmd, args, opts]);
      if (args[1]?.includes("git cat-file blob")) return { code: 0, stdout: beforeBytes.toString("base64") + "\n", stderr: "" };
      if (args[1]?.includes("base64")) return { code: 0, stdout: afterBytes.toString("base64") + "\n", stderr: "" };
      return { code: 1, stdout: "", stderr: "unexpected" };
    },
  });

  const versions = await imageVersions("/home/x/repo", { path: "logo.png", status: "M" }, "HEAD", null, "wsl");
  assert.ok(versions.before && versions.after, "both sides loaded from the remote machine");
  assert.equal(calls.length, 2);
  assert.ok(calls.every(([, , opts]) => opts.on === "wsl"), "every exec ran on the space's machine");
  assert.deepEqual(await imageSize(versions.before), { w: 20, h: 15 });
  assert.deepEqual(await imageSize(versions.after), { w: 40, h: 30 });
});

test("isImage and isSvg recognize raster and vector formats", () => {
  for (const name of ["a.png", "b.jpg", "c.JPEG", "d.gif", "e.webp", "f.svg", "g.bmp", "h.ico", "i.avif", "j.tif", "k.tiff"]) {
    assert.equal(isImage(name), true, name);
  }
  assert.equal(isImage("readme.md"), false);
  assert.equal(isSvg("icon.SVG"), true);
  assert.equal(isSvg("photo.png"), false);
  assert.equal(formatBytes(512), "512 B");
  assert.equal(formatBytes(2048), "2.0 KB");
  assert.equal(formatBytes(2 * 1024 * 1024), "2.00 MB");
});

test("parseImageSize reads WebP, BMP, ICO, GIF, JPEG, and SVG dimensions", () => {
  // GIF89a 32x16
  const gif = Buffer.alloc(14);
  gif.write("GIF89a", 0, "ascii");
  gif.writeUInt16LE(32, 6);
  gif.writeUInt16LE(16, 8);
  assert.deepEqual(parseImageSize(gif, "gif"), { w: 32, h: 16 });

  // JPEG SOF0 640x480
  const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x01, 0xe0, 0x02, 0x80, 0x03, 0x01]);
  assert.deepEqual(parseImageSize(jpg, "jpg"), { w: 640, h: 480 });

  // WebP VP8X 800x600
  const webp = Buffer.alloc(30);
  webp.write("RIFF", 0, "ascii");
  webp.write("WEBP", 8, "ascii");
  webp.write("VP8X", 12, "ascii");
  const wMinus1 = 799, hMinus1 = 599;
  webp[24] = wMinus1 & 0xff; webp[25] = (wMinus1 >> 8) & 0xff; webp[26] = (wMinus1 >> 16) & 0xff;
  webp[27] = hMinus1 & 0xff; webp[28] = (hMinus1 >> 8) & 0xff; webp[29] = (hMinus1 >> 16) & 0xff;
  assert.deepEqual(parseImageSize(webp, "webp"), { w: 800, h: 600 });

  // BMP top-down (negative height) 100x50
  const bmp = Buffer.alloc(26);
  bmp.write("BM", 0, "ascii");
  bmp.writeInt32LE(100, 18);
  bmp.writeInt32LE(-50, 22);
  assert.deepEqual(parseImageSize(bmp, "bmp"), { w: 100, h: 50 });

  // ICO with 16x16 and 256x256 (0 byte) -> picks largest
  const ico = Buffer.alloc(6 + 32);
  ico.writeUInt16LE(1, 2);
  ico.writeUInt16LE(2, 4);
  ico[6] = 16; ico[7] = 16;
  ico[22] = 0; ico[23] = 0;
  assert.deepEqual(parseImageSize(ico, "ico"), { w: 256, h: 256 });

  // SVG with explicit dimensions and SVG with viewBox only
  assert.deepEqual(parseImageSize(Buffer.from('<svg width="48px" height="24px"></svg>'), "svg"), { w: 48, h: 24 });
  assert.deepEqual(parseImageSize(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 60"></svg>'), "svg"), { w: 120, h: 60 });
});

test("ensureDrawable converts non-native raster formats like JPEG to PNG and skips native formats", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "ade img "));
  t.after(() => rm(home, { recursive: true, force: true }));
  const { writeFile, mkdir } = await import("node:fs/promises");
  const calls = [];
  useHost({
    home,
    exec: async (cmd, args) => {
      calls.push([cmd, args]);
      // Simulate the converter writing a PNG at args[4] (dst).
      await writeFile(args[4], png(64, 32));
      return { code: 0, stdout: "", stderr: "" };
    },
  });

  // Native formats are untouched without running any converter.
  assert.equal(await ensureDrawable(`${IMAGE_CACHE}/view/a.png`), `${IMAGE_CACHE}/view/a.png`);
  assert.equal(await ensureDrawable(`${IMAGE_CACHE}/view/a.svg`), `${IMAGE_CACHE}/view/a.svg`);
  assert.equal(calls.length, 0);

  // JPEG is converted to PNG so GPUI image() can render it.
  const jpgRel = `${IMAGE_CACHE}/view/photo.jpg`;
  await mkdir(join(home, `${IMAGE_CACHE}/view`), { recursive: true });
  await writeFile(join(home, jpgRel), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  const outRel = await ensureDrawable(jpgRel);
  assert.equal(outRel, `${IMAGE_CACHE}/view/photo.png`);
  assert.equal(calls.length, 1);
  assert.deepEqual(await imageSize(outRel), { w: 64, h: 32 });
});
