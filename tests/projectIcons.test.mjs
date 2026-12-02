// The repo logo a project falls back to when it has no picked icon and no GitHub
// avatar. The search runs through `sh` against a real checkout, so it is tested
// against real throwaway repositories: a shallow, coloured logo is the only thing
// it may return, and an icon library buried in the tree is not a logo.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

const { FIND } = await import("./panelHarness.mjs").then((h) => h.loadPanel("../mods/better-sidebar/git/project-icons.js"));

const STAR = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><path fill="#ffd54f" d="m16 24 10 6Z"/></svg>';
// What ppt-master ships under skills/…/templates/icons/simple-icons: a path with no
// fill, i.e. black, i.e. invisible on the dark sidebar.
const MONOCHROME = '<svg role="img" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><path d="M1.92 23.93c-.93-.17Z"/></svg>';
const CURRENT = '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M1.92 23.93Z"/></svg>';
// A gradient-only logo: no `fill="#…"` anywhere, but plainly visible.
const GRADIENT = '<svg viewBox="0 0 24 24"><defs><linearGradient id="g"><stop offset="0" stop-color="#0e7a6c"/></linearGradient></defs><rect width="24" height="24" fill="url(#g)"/></svg>';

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
    "skills/ppt-master/templates/icons/tabler-filled/favicon.svg": CURRENT,
    "mods/app/icons/files/favicon.svg": STAR,
  });
  assert.equal(picked(root), "", "no shallow logo, so no icon: the letter tile takes over");
});

test("the shallowest coloured logo wins, and a monochrome one is skipped", () => {
  const root = repo({
    "docs/logo.png": "not really a png, but a raster name at depth 2",
    "assets/logo.svg": MONOCHROME,
  });
  assert.equal(picked(root), "docs/logo.png", "the mono SVG at depth 2 is not a logo");

  const onlyMono = repo({ "assets/logo.svg": MONOCHROME, "assets/icon.svg": CURRENT });
  assert.equal(picked(onlyMono), "", "inherited-colour SVGs never become a tile");

  const coloured = repo({ "assets/brand/logo.svg": STAR });
  assert.equal(picked(coloured), "assets/brand/logo.svg", "depth 3 is still a plausible logo");

  const gradient = repo({ "web/public/favicon.svg": GRADIENT });
  assert.equal(picked(gradient), "web/public/favicon.svg", "a gradient logo carries its own colour");
});

test("the fixed candidate list is tried before the sweep", () => {
  const root = repo({ "public/favicon.png": "png bytes", "aaa/logo.png": "png bytes" });
  assert.equal(picked(root), "public/favicon.png");
});

test("a repository with nothing logo-shaped reports nothing", () => {
  assert.equal(picked(repo({ "src/main.js": "// no logo here\n" })), "");
});
