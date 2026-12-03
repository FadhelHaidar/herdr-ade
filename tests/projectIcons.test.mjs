// The repo logo a project falls back to when it has no picked icon and no GitHub
// avatar. The search runs through `sh` against a real checkout, so it is tested
// against real throwaway repositories: only a raster logo of its own may be picked,
// because `image()` reports nothing when it draws nothing — a monochrome SVG glyph
// would leave an empty tile where the letter tile belongs.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

const { FIND, iconOnDisk, findRepoIcon, detectRasterType, rasterDimensions } = await import("./panelHarness.mjs").then((h) => h.loadPanel("../mods/better-sidebar/git/project-icons.js"));

const STAR = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><path fill="#ffd54f" d="m16 24 10 6Z"/></svg>';
// What ppt-master ships under skills/…/templates/icons/simple-icons: a path with no
// fill, i.e. black, i.e. invisible on the dark sidebar.
const MONOCHROME = '<svg role="img" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><path d="M1.92 23.93c-.93-.17Z"/></svg>';
const PNG = Buffer.from("\x89PNG\r\n\x1a\n not really decodable, but the search only checks bytes", "latin1");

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

const REAL_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52]);
const REAL_JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const REAL_GIF = Buffer.from("GIF89a\x01\x00\x01\x00\x00\x00\x00;", "latin1");
const REAL_WEBP = Buffer.from("RIFF\x1a\x00\x00\x00WEBPVP8 ", "latin1");

test("detectRasterType identifies PNG, JPEG, GIF, WebP and rejects 0-byte, HTML, and SVG", () => {
  assert.equal(detectRasterType(REAL_PNG), "png");
  assert.equal(detectRasterType(REAL_JPG), "jpg");
  assert.equal(detectRasterType(REAL_GIF), "gif");
  assert.equal(detectRasterType(REAL_WEBP), "webp");
  assert.equal(detectRasterType(Buffer.alloc(0)), null);
  assert.equal(detectRasterType(Buffer.from("<html>404</html>")), null);
  assert.equal(detectRasterType(Buffer.from(STAR)), null);
});

test("Windows UI verified cache pipeline uses PowerShell primitives and never passes { on } to cache writes", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "ade-win-icons-"));
  const repoDir = mkdtempSync(join(tmpdir(), "ade-win-repo'’ "));
  const toHostPath = (s) => s.replace(/''/g, "'").replace(/’’/g, "’").replace(/\\/g, "/");
  t.after(() => {
    rmSync(home, { recursive: true, force: true });
    rmSync(repoDir, { recursive: true, force: true });
  });

  // 1. WSL repo GitHub avatar (PNG) -> Windows PowerShell download + replace/move, never { on: "wsl" } for cache writes.
  const calls = [];
  globalThis.__adePanelHost = {
    appHome: () => home,
    window: () => ({ platform: "windows", active: true }),
    exec: async (cmd, args, opts) => {
      calls.push([cmd, args, opts]);
      if (cmd === "git") return { code: 0, stdout: "git@github.com:octocat/hello.git\n", stderr: "" };
      if (cmd === "powershell.exe") {
        const script = args.at(-1);
        const outMatch = /-OutFile '([^']+)'/.exec(script);
        if (outMatch) {
          writeFileSync(toHostPath(outMatch[1]), REAL_PNG);
          return { code: 0, stdout: "", stderr: "" };
        }
        const lenMatch = /Get-Item -LiteralPath '([^']+)'\)\.Length/.exec(script);
        if (lenMatch) {
          return { code: 0, stdout: String(statSync(toHostPath(lenMatch[1])).size), stderr: "" };
        }
        const moveMatch = /\[IO\.File\]::(?:Replace|Move)\('([^']+)', '([^']+)'/.exec(script);
        if (moveMatch) {
          renameSync(toHostPath(moveMatch[1]), toHostPath(moveMatch[2]));
          return { code: 0, stdout: "", stderr: "" };
        }
      }
      return { code: 1, stdout: "", stderr: "unexpected" };
    },
  };

  const rel = await findRepoIcon("/home/dev/octo repo", "wsl");
  assert.equal(rel, "data/paddock-icons/github/octocat.png");
  assert.equal(await iconOnDisk(rel), true);
  assert.ok(existsSync(join(home, "data/paddock-icons/github/octocat.ts")));
  const gitCall = calls.find(([c]) => c === "git");
  assert.equal(gitCall[2].on, "wsl", "repo remote query runs on wsl");
  const psCalls = calls.filter(([c]) => c === "powershell.exe");
  assert.ok(psCalls.length >= 3);
  assert.ok(psCalls.every(([, , o]) => o === undefined), "Windows UI cache writes never receive { on }");
  assert.ok(psCalls.some(([, a]) => a.at(-1).includes("Invoke-WebRequest -UseBasicParsing")));
  assert.ok(psCalls.some(([, a]) => a.at(-1).includes("[IO.File]::Replace")));

  // 2. Remote WSL repo logo with large (>16k) base64 payload stages via .b64 and cleans it up.
  calls.length = 0;
  const bigPng = Buffer.concat([REAL_PNG, Buffer.alloc(14_000, 0x41)]);
  globalThis.__adePanelHost.exec = async (cmd, args, opts) => {
    calls.push([cmd, args, opts]);
    if (cmd === "git") return { code: 1, stdout: "", stderr: "" };
    if (cmd === "sh" && args[1]?.includes("cksum")) return { code: 0, stdout: "assets/logo.png\n9999\n", stderr: "" };
    if (cmd === "sh" && args[1]?.includes("base64")) return { code: 0, stdout: bigPng.toString("base64") + "\n", stderr: "" };
    if (cmd === "powershell.exe") {
      const script = args.at(-1);
      const b64Match = /WriteAllBytes\('([^']+)', \[Convert\]::FromBase64String\(\[IO\.File\]::ReadAllText\('([^']+)'\)\)\)/.exec(script);
      if (b64Match) {
        const outP = toHostPath(b64Match[1]), inP = toHostPath(b64Match[2]);
        writeFileSync(outP, Buffer.from(readFileSync(inP, "utf8"), "base64"));
        return { code: 0, stdout: "", stderr: "" };
      }
      const lenMatch = /Get-Item -LiteralPath '([^']+)'\)\.Length/.exec(script);
      if (lenMatch) return { code: 0, stdout: String(statSync(toHostPath(lenMatch[1])).size), stderr: "" };
      const moveMatch = /\[IO\.File\]::(?:Replace|Move)\('([^']+)', '([^']+)'/.exec(script);
      if (moveMatch) {
        renameSync(toHostPath(moveMatch[1]), toHostPath(moveMatch[2]));
        return { code: 0, stdout: "", stderr: "" };
      }
    }
    return { code: 1, stdout: "", stderr: "unexpected" };
  };
  const logoRel = await findRepoIcon("/home/dev/-weird 'proj’", "wsl");
  assert.ok(logoRel && logoRel.startsWith("data/paddock-icons/repo/wsl-"));
  assert.equal(await iconOnDisk(logoRel), true);
  assert.ok(calls.some(([c, a, o]) => c === "sh" && a[3] === "/home/dev/-weird 'proj’" && o?.on === "wsl"));
  assert.ok(calls.some(([c, a, o]) => c === "powershell.exe" && a.at(-1).includes("[Convert]::FromBase64String") && o === undefined));
  assert.equal(readdirSync(join(home, "data/paddock-icons/repo")).some((f) => f.endsWith(".b64") || f.endsWith(".tmp")), false);

  // 3. Local Windows repo logo uses [IO.File]::Copy with curly-quote doubling.
  mkdirSync(join(repoDir, "assets"), { recursive: true });
  writeFileSync(join(repoDir, "assets/logo.png"), REAL_PNG);
  calls.length = 0;
  globalThis.__adePanelHost.exec = async (cmd, args, opts) => {
    calls.push([cmd, args, opts]);
    if (cmd === "git") return { code: 1, stdout: "", stderr: "" };
    if (cmd === "powershell.exe") {
      const script = args.at(-1);
      const copyMatch = /\[IO\.File\]::Copy\('((?:[^']|'')+)', '((?:[^']|'')+)', \$true\)/.exec(script);
      if (copyMatch) {
        writeFileSync(toHostPath(copyMatch[2]), readFileSync(toHostPath(copyMatch[1])));
        return { code: 0, stdout: "", stderr: "" };
      }
      const lenMatch = /Get-Item -LiteralPath '([^']+)'\)\.Length/.exec(script);
      if (lenMatch) return { code: 0, stdout: String(statSync(toHostPath(lenMatch[1])).size), stderr: "" };
      const moveMatch = /\[IO\.File\]::(?:Replace|Move)\('([^']+)', '([^']+)'/.exec(script);
      if (moveMatch) {
        renameSync(toHostPath(moveMatch[1]), toHostPath(moveMatch[2]));
        return { code: 0, stdout: "", stderr: "" };
      }
    }
    return { code: 1, stdout: "", stderr: "unexpected" };
  };
  const winLocal = await findRepoIcon(repoDir, null);
  assert.ok(winLocal && winLocal.startsWith("data/paddock-icons/repo/local-"));
  const copyCall = calls.find(([c, a]) => c === "powershell.exe" && a.at(-1).includes("[IO.File]::Copy"));
  assert.ok(copyCall, "uses [IO.File]::Copy on local Windows");
  assert.ok(copyCall[1].at(-1).includes("''’’"), "doubles ASCII and typographic curly quotes");
});

test("Linux & macOS command selection and remote isolation work cleanly", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "ade-unix-icons-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));

  // GNU/Linux with JPEG avatar falling back from magick -> convert, remote ssh-linux.
  const calls = [];
  globalThis.__adePanelHost = {
    appHome: () => home,
    window: () => ({ platform: "linux", active: true }),
    exec: async (cmd, args, opts) => {
      calls.push([cmd, args, opts]);
      if (cmd === "git") return { code: 0, stdout: "https://github.com/linuxuser/proj.git\n", stderr: "" };
      if (cmd === "curl") { writeFileSync(args[args.indexOf("-o") + 1], REAL_JPG); return { code: 0, stdout: "", stderr: "" }; }
      if (cmd === "magick") throw new Error("not installed");
      if (cmd === "convert") { writeFileSync(args.at(-1).slice(4), REAL_PNG); return { code: 0, stdout: "", stderr: "" }; }
      if (cmd === "stat") return { code: 0, stdout: String(statSync(args.at(-1)).size), stderr: "" };
      if (cmd === "mv") { renameSync(args[2], args[3]); return { code: 0, stdout: "", stderr: "" }; }
      return { code: 1, stdout: "", stderr: "" };
    },
  };
  const linuxRel = await findRepoIcon("/srv/proj", "ssh-linux");
  assert.equal(linuxRel, "data/paddock-icons/github/linuxuser.png");
  assert.ok(calls.some(([c, , o]) => c === "curl" && o === undefined));
  assert.ok(calls.some(([c, , o]) => c === "magick" && o === undefined));
  assert.ok(calls.some(([c, , o]) => c === "convert" && o === undefined));
  assert.ok(calls.some(([c, a, o]) => c === "stat" && a[0] === "-c%s" && o === undefined));
  assert.ok(calls.some(([c, , o]) => c === "mv" && o === undefined));

  // macOS UI uses stable BSD absolute tool paths against remote-macos repo.
  calls.length = 0;
  globalThis.__adePanelHost = {
    appHome: () => home,
    window: () => ({ platform: "macos", active: true }),
    exec: async (cmd, args, opts) => {
      calls.push([cmd, args, opts]);
      if (cmd === "git") return { code: 1, stdout: "", stderr: "" };
      if (cmd === "sh" && opts?.on === "ssh-mac" && args[1]?.includes("cksum")) return { code: 0, stdout: "logo.jpg\n42\n", stderr: "" };
      if (cmd === "sh" && opts?.on === "ssh-mac" && args[1]?.includes("base64")) return { code: 0, stdout: REAL_JPG.toString("base64"), stderr: "" };
      if (cmd === "sh" && !opts?.on && args[1]?.includes("/usr/bin/base64 -D")) {
        writeFileSync(args[4], Buffer.from(args[3], "base64"));
        return { code: 0, stdout: "", stderr: "" };
      }
      if (cmd === "/usr/bin/sips") { writeFileSync(args[args.indexOf("--out") + 1], REAL_PNG); return { code: 0, stdout: "", stderr: "" }; }
      if (cmd === "/usr/bin/stat") return { code: 0, stdout: String(statSync(args[1]).size), stderr: "" };
      if (cmd === "/bin/mv") { renameSync(args[2], args[3]); return { code: 0, stdout: "", stderr: "" }; }
      return { code: 1, stdout: "", stderr: "" };
    },
  };
  const macRel = await findRepoIcon("/Users/dev/-mac repo", "ssh-mac");
  assert.ok(macRel && macRel.endsWith(".png"));
  assert.ok(calls.some(([c, a, o]) => c === "sh" && a[1].includes("/usr/bin/base64 -D") && o === undefined));
  assert.ok(calls.some(([c, , o]) => c === "/usr/bin/sips" && o === undefined));
  assert.ok(calls.some(([c, a, o]) => c === "/usr/bin/stat" && a[0] === "-f%z" && o === undefined));
  assert.ok(calls.some(([c, , o]) => c === "/bin/mv" && o === undefined));
});

test("fail-closed: 0-byte writer, short copy, HTML/SVG response, failed rename, and empty cached avatar publish nothing", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "ade-failclosed-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const ghDir = join(home, "data/paddock-icons/github");
  mkdirSync(ghDir, { recursive: true });
  // Seed a 0-byte cached avatar + fresh .ts timestamp to prove it is unlinked, not trusted for 24h!
  writeFileSync(join(ghDir, "hugohe3.png"), "");
  writeFileSync(join(ghDir, "hugohe3.ts"), String(Date.now()));

  let mode = "zero";
  globalThis.__adePanelHost = {
    appHome: () => home,
    window: () => ({ platform: "linux", active: true }),
    exec: async (cmd, args) => {
      if (cmd === "git") return { code: 0, stdout: "https://github.com/hugohe3/demo.git\n", stderr: "" };
      if (cmd === "curl") {
        const out = args[args.indexOf("-o") + 1];
        if (mode === "zero") writeFileSync(out, "");
        else if (mode === "html") writeFileSync(out, "<html><body>blocked</body></html>");
        else if (mode === "svg") writeFileSync(out, STAR);
        else writeFileSync(out, REAL_PNG);
        return { code: 0, stdout: "", stderr: "" };
      }
      if (cmd === "stat") {
        if (mode === "short") return { code: 0, stdout: "2", stderr: "" };
        return { code: 0, stdout: String(statSync(args.at(-1)).size), stderr: "" };
      }
      if (cmd === "mv") {
        if (mode === "mvfail") return { code: 1, stdout: "", stderr: "EACCES" };
        renameSync(args[2], args[3]);
        return { code: 0, stdout: "", stderr: "" };
      }
      return { code: 1, stdout: "", stderr: "" };
    },
  };

  for (const m of ["zero", "html", "svg", "short", "mvfail"]) {
    mode = m;
    await assert.rejects(findRepoIcon("/repo", null), /./, `${m} must reject so caller retries`);
    assert.equal(existsSync(join(ghDir, "hugohe3.png")), false, `${m} leaves no empty/bad hugohe3.png`);
    assert.equal(readdirSync(ghDir).some((f) => f.includes(".tmp") || f.includes(".download")), false, `${m} cleans temp files`);
  }

  // Clean miss (no GitHub remote and no repo logo) returns null rather than rejecting.
  globalThis.__adePanelHost.exec = async (cmd) => {
    if (cmd === "git") return { code: 1, stdout: "", stderr: "" };
    return { code: 0, stdout: "", stderr: "" };
  };
  assert.equal(await findRepoIcon("/repo", null), null);
});

test("concurrent same-owner GitHub avatars deduplicate and never unlink sibling .tmp files; Linux ffmpeg fallback passes -f image2 -c:v png", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "ade-concurrent-icons-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));

  let curlCalls = 0;
  let ffmpegArgs = null;
  globalThis.__adePanelHost = {
    appHome: () => home,
    window: () => ({ platform: "linux", active: true }),
    exec: async (cmd, args) => {
      if (cmd === "git") return { code: 0, stdout: "https://github.com/sharedorg/repo.git\n", stderr: "" };
      if (cmd === "curl") {
        curlCalls++;
        await new Promise((r) => setTimeout(r, 15));
        writeFileSync(args[args.indexOf("-o") + 1], REAL_JPG);
        return { code: 0, stdout: "", stderr: "" };
      }
      if (cmd === "magick" || cmd === "convert") throw new Error("not installed");
      if (cmd === "ffmpeg") {
        ffmpegArgs = args;
        writeFileSync(args.at(-1), REAL_PNG);
        return { code: 0, stdout: "", stderr: "" };
      }
      if (cmd === "stat") return { code: 0, stdout: String(statSync(args.at(-1)).size), stderr: "" };
      if (cmd === "mv") { renameSync(args[2], args[3]); return { code: 0, stdout: "", stderr: "" }; }
      return { code: 1, stdout: "", stderr: "" };
    },
  };

  const [a, b] = await Promise.all([
    findRepoIcon("/work/repo-a", null),
    findRepoIcon("/work/repo-b", null),
  ]);
  assert.equal(a, "data/paddock-icons/github/sharedorg.png");
  assert.equal(b, a);
  assert.equal(curlCalls, 1, "concurrent lookups for same GitHub owner share one download");
  assert.ok(ffmpegArgs && ffmpegArgs.includes("-f") && ffmpegArgs.includes("image2") && ffmpegArgs.includes("-c:v") && ffmpegArgs.includes("png"),
    "Linux ffmpeg fallback specifies -f image2 -c:v png for .tmp output");
  assert.equal(await iconOnDisk(a), true);
});

function makePng(w, h) {
  const b = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]).copy(b, 0);
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b;
}

test("rasterDimensions parses headers and oversized PNG/GIF logos are downscaled to <= 96px PNG while Windows prefers curl.exe", async (t) => {
  const smallPng = makePng(96, 96);
  const hugePng = makePng(2048, 1024);
  const gif = Buffer.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x80, 0x02, 0xe0, 0x01]);
  assert.deepEqual(rasterDimensions(smallPng), { w: 96, h: 96 });
  assert.deepEqual(rasterDimensions(hugePng), { w: 2048, h: 1024 });
  assert.deepEqual(rasterDimensions(gif), { w: 640, h: 480 });

  const home = mkdtempSync(join(tmpdir(), "ade-resize-icons-"));
  const toHostPath = (s) => s.replace(/''/g, "'").replace(/’’/g, "’").replace(/\\/g, "/");
  t.after(() => rmSync(home, { recursive: true, force: true }));

  // 1. Windows prefers curl.exe for GitHub avatar and skips System.Drawing when PNG is already <= 96x96.
  const calls = [];
  globalThis.__adePanelHost = {
    appHome: () => home,
    window: () => ({ platform: "windows", active: true }),
    exec: async (cmd, args, opts) => {
      calls.push([cmd, args, opts]);
      if (cmd === "git") return { code: 0, stdout: "https://github.com/fadhel/repo.git\n", stderr: "" };
      if (cmd === "curl.exe") {
        writeFileSync(toHostPath(args[args.indexOf("-o") + 1]), smallPng);
        return { code: 0, stdout: "", stderr: "" };
      }
      if (cmd === "powershell.exe") {
        const script = args.at(-1);
        const lenMatch = /Get-Item -LiteralPath '([^']+)'\)\.Length/.exec(script);
        if (lenMatch) return { code: 0, stdout: String(statSync(toHostPath(lenMatch[1])).size), stderr: "" };
        const moveMatch = /\[IO\.File\]::(?:Replace|Move)\('([^']+)', '([^']+)'/.exec(script);
        if (moveMatch) { renameSync(toHostPath(moveMatch[1]), toHostPath(moveMatch[2])); return { code: 0, stdout: "", stderr: "" }; }
      }
      return { code: 1, stdout: "", stderr: "unexpected" };
    },
  };
  const avatarRel = await findRepoIcon("/home/dev/herdr-ade", "wsl");
  assert.equal(avatarRel, "data/paddock-icons/github/fadhel.png");
  assert.ok(calls.some(([c, , o]) => c === "curl.exe" && o === undefined), "uses native curl.exe first on Windows");
  assert.equal(calls.some(([c, a]) => c === "powershell.exe" && a.at(-1).includes("System.Drawing")), false, "already-96px PNG skips resize");

  // 2. Oversized 2048x1024 PNG repo logo on Windows is downscaled via System.Drawing HighQualityBicubic.
  calls.length = 0;
  globalThis.__adePanelHost.exec = async (cmd, args, opts) => {
    calls.push([cmd, args, opts]);
    if (cmd === "git") return { code: 1, stdout: "", stderr: "" };
    if (cmd === "sh" && args[1]?.includes("cksum")) return { code: 0, stdout: "assets/logo.png\n777\n", stderr: "" };
    if (cmd === "sh" && args[1]?.includes("base64")) return { code: 0, stdout: hugePng.toString("base64"), stderr: "" };
    if (cmd === "powershell.exe") {
      const script = args.at(-1);
      const b64Match = /WriteAllBytes\('([^']+)', \[Convert\]::FromBase64String\('([^']+)'\)\)/.exec(script);
      if (b64Match) { writeFileSync(toHostPath(b64Match[1]), Buffer.from(b64Match[2], "base64")); return { code: 0, stdout: "", stderr: "" }; }
      const saveMatch = /\$bmp\.Save\('([^']+)'/.exec(script);
      if (saveMatch) { writeFileSync(toHostPath(saveMatch[1]), smallPng); return { code: 0, stdout: "", stderr: "" }; }
      const lenMatch = /Get-Item -LiteralPath '([^']+)'\)\.Length/.exec(script);
      if (lenMatch) return { code: 0, stdout: String(statSync(toHostPath(lenMatch[1])).size), stderr: "" };
      const moveMatch = /\[IO\.File\]::(?:Replace|Move)\('([^']+)', '([^']+)'/.exec(script);
      if (moveMatch) { renameSync(toHostPath(moveMatch[1]), toHostPath(moveMatch[2])); return { code: 0, stdout: "", stderr: "" }; }
    }
    return { code: 1, stdout: "", stderr: "unexpected" };
  };
  const resizedRel = await findRepoIcon("/home/dev/huge-logo", "wsl");
  assert.ok(resizedRel && resizedRel.endsWith(".png"));
  assert.ok(calls.some(([c, a]) => c === "powershell.exe" && a.at(-1).includes("HighQualityBicubic")), "oversized PNG triggers System.Drawing downscale to <= 96px");

  // 3. GIF logo on Linux is flattened to frame-0 <= 96px PNG ([0] + -resize 96x96>).
  calls.length = 0;
  globalThis.__adePanelHost = {
    appHome: () => home,
    window: () => ({ platform: "linux", active: true }),
    exec: async (cmd, args, opts) => {
      calls.push([cmd, args, opts]);
      if (cmd === "git") return { code: 1, stdout: "", stderr: "" };
      if (cmd === "sh" && opts?.on === "ssh-linux" && args[1]?.includes("cksum")) return { code: 0, stdout: "logo.gif\n888\n", stderr: "" };
      if (cmd === "sh" && opts?.on === "ssh-linux" && args[1]?.includes("base64")) return { code: 0, stdout: gif.toString("base64"), stderr: "" };
      if (cmd === "sh" && !opts?.on && args[1]?.includes("base64 -d")) { writeFileSync(args[4], Buffer.from(args[3], "base64")); return { code: 0, stdout: "", stderr: "" }; }
      if (cmd === "magick") { writeFileSync(args.at(-1).slice(4), smallPng); return { code: 0, stdout: "", stderr: "" }; }
      if (cmd === "stat") return { code: 0, stdout: String(statSync(args.at(-1)).size), stderr: "" };
      if (cmd === "mv") { renameSync(args[2], args[3]); return { code: 0, stdout: "", stderr: "" }; }
      return { code: 1, stdout: "", stderr: "" };
    },
  };
  const gifRel = await findRepoIcon("/srv/gif-proj", "ssh-linux");
  assert.ok(gifRel && gifRel.endsWith(".png"), "GIF logo saved as static PNG");
  const magickCall = calls.find(([c]) => c === "magick");
  assert.ok(magickCall && magickCall[1][0].endsWith("[0]") && magickCall[1].includes("96x96>"), "flattens GIF frame 0 and caps at 96x96");
});
