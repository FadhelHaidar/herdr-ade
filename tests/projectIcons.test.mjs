// The repo logo a project falls back to when it has no picked icon and no GitHub
// avatar. The search runs through `sh` against a real checkout, so it is tested
// against real throwaway repositories: only a raster logo of its own may be picked,
// because `image()` reports nothing when it draws nothing — a monochrome SVG glyph
// would leave an empty tile where the letter tile belongs.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

const { FIND, iconOnDisk } = await import("./panelHarness.mjs").then((h) => h.loadPanel("../mods/better-sidebar/git/project-icons.js"));

const STAR = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><path fill="#ffd54f" d="m16 24 10 6Z"/></svg>';
// What ppt-master ships under skills/…/templates/icons/simple-icons: a path with no
// fill, i.e. black, i.e. invisible on the dark sidebar.
const MONOCHROME = '<svg role="img" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><path d="M1.92 23.93c-.93-.17Z"/></svg>';
const PNG = "\x89PNG\r\n\x1a\n not really decodable, but the search only checks bytes";

const repo = (files) => {
  const root = mkdtempSync(join(tmpdir(), "ade-logo-"));
  writeFileSync(join(root, "README.md"), "x\n");
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), body);
  }
  execFileSync("git", ["-C", root, "init", "-q"]);
  execFileSync("git", ["-C", root, "add", "-A"]);
  return root;
};

/** The picked logo, or "" when the search finds nothing. */
function picked(root) {
  try {
    return execFileSync("sh", ["-c", FIND, "sh", root], { encoding: "utf8" }).split("\n")[0].trim();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("a deep icon library in the tree is not a project logo", () => {
  const root = repo({
    "skills/ppt-master/templates/icons/simple-icons/icon.svg": MONOCHROME,
    "skills/ppt-master/templates/icons/tabler-filled/favicon.svg": STAR,
    "skills/ppt-master/templates/icons/tabler-filled/favicon.png": PNG,
  });
  assert.equal(picked(root), "", "no shallow logo, so no icon: the letter tile takes over");
});

test("an SVG is never a repo logo, however it is drawn", () => {
  assert.equal(picked(repo({ "assets/logo.svg": STAR })), "", "a coloured SVG still has no pixels");
  assert.equal(picked(repo({ "assets/logo.svg": MONOCHROME })), "");
  assert.equal(picked(repo({ "mods/app/icons/files/favicon.svg": STAR })), "");
});

test("the shallowest raster logo wins, and an icon set's own folder is skipped", () => {
  assert.equal(picked(repo({ "assets/brand/logo.png": PNG })), "assets/brand/logo.png", "depth 3 is a plausible logo");
  assert.equal(picked(repo({ "web/public/favicon.png": PNG })), "web/public/favicon.png");
  assert.equal(picked(repo({ "public/icons/logo.png": PNG, "docs/logo.png": PNG })), "docs/logo.png",
    "a logo filed under an icon set is not the repo's own");
  assert.equal(picked(repo({ "assets/icon.png": PNG, "aaa/logo.png": PNG })), "assets/icon.png",
    "the shallowest is picked, whichever name it has");
});

test("the fixed candidate list is tried before the sweep", () => {
  const root = repo({ "public/favicon.png": PNG, "aaa/logo.png": PNG });
  assert.equal(picked(root), "public/favicon.png");
});

test("a repository with nothing logo-shaped reports nothing", () => {
  assert.equal(picked(repo({ "src/main.js": "// no logo here\n" })), "");
});

test("an icon path that is no longer on disk is not drawn", async () => {
  assert.equal(await iconOnDisk("data/paddock-icons/github/nobody.png"), false);
  assert.equal(await iconOnDisk(""), false);
  assert.equal(await iconOnDisk(null), false);
  assert.equal(await iconOnDisk("data:image/png;base64,AAAA"), true, "an inline icon needs no file");
});

test("an empty icon file is not drawn, so the tile falls back to the letter", async () => {
  // What the app home really held: a 0-byte hugohe3.png, which image() draws as nothing.
  const home = "/tmp/ade-panel-home"; // the harness's appHome()
  mkdirSync(join(home, "data/paddock-icons/github"), { recursive: true });
  writeFileSync(join(home, "data/paddock-icons/github/empty.png"), "");
  writeFileSync(join(home, "data/paddock-icons/github/full.png"), PNG);
  assert.equal(await iconOnDisk("data/paddock-icons/github/empty.png"), false);
  assert.equal(await iconOnDisk("data/paddock-icons/github/full.png"), true);
  rmSync(join(home, "data/paddock-icons"), { recursive: true, force: true });
});
