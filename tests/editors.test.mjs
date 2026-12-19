// The editors the new menu offers: Zed's URLs and CLI arguments, the probe that decides
// which rows are usable, and that the probe script itself runs in a POSIX shell.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { EDITORS, editorsFrom, probeScript } from "../mods/ade-new-menu/editors.js";
import { cliArgs, folderOf as folderOfZed, resolveHost, uriPath, wslDistro as wslDistroZed, zedUrl } from "../mods/ade-open-zed/uri.js";
import { folderOf as folderOfVscode, wslDistro as wslDistroVscode } from "../mods/ade-open-vscode/uri.js";

test("zed links and cli arguments for local, ssh and wsl folders", () => {
  assert.equal(uriPath("C:\\Users\\dev\\my app"), "/C:/Users/dev/my%20app");
  assert.equal(zedUrl("/home/dev/my repo", null), "zed://file/home/dev/my%20repo");
  assert.equal(zedUrl("/home/dev/repo", { kind: "ssh", host: "devbox" }), "zed://ssh/devbox/home/dev/repo");
  assert.equal(zedUrl("/home/dev/repo", { kind: "wsl", distro: "Ubuntu", user: "dev" }), null);
  assert.deepEqual(cliArgs("C:\\Users\\dev\\my app", null), ["C:\\Users\\dev\\my app"]);
  assert.deepEqual(cliArgs("/home/dev/repo", { kind: "ssh", host: "devbox" }), ["ssh://devbox/home/dev/repo"]);
  assert.deepEqual(cliArgs("/home/dev/repo", { kind: "wsl", distro: "Ubuntu", user: "dev" }), ["--wsl", "dev@Ubuntu", "/home/dev/repo"]);
});

test("an ssh host comes from hosts.json, else from a plain machine target", () => {
  const machines = [{ name: "devbox", target: "dev@10.0.0.5" }, { name: "jump", target: "jump", via: "bastion" }, { name: "odd", target: "two words" }];
  assert.equal(resolveHost("devbox", machines, {}), "dev@10.0.0.5");
  assert.equal(resolveHost("devbox", machines, { devbox: "alias" }), "alias");
  assert.equal(resolveHost("jump", machines, {}), null);
  assert.equal(resolveHost("odd", machines, {}), null);
  assert.equal(resolveHost("missing", machines, {}), null);
});

for (const [name, wslDistro] of [["open-zed", wslDistroZed], ["open-vscode", wslDistroVscode]]) {
  test(`${name} extracts the WSL distro from hc machine target when WSL_DISTRO_NAME is unset`, () => {
    const machines = [
      { name: "wsl", via: true, target: "wsl.exe -d Ubuntu-24.04 -e sh -c" },
      { name: "eq", via: true, target: "wsl --distribution=Debian --exec sh -c" },
      { name: "quoted", via: true, target: 'C:\\Windows\\System32\\wsl.exe -d "Ubuntu 24.04" -e sh -c' },
      { name: "no-d", via: true, target: "wsl.exe -e sh -c 'echo -d fake'" },
      { name: "ssh", target: "dev@10.0.0.5" },
    ];
    assert.equal(wslDistro("wsl", machines), "Ubuntu-24.04");
    assert.equal(wslDistro("eq", machines), "Debian");
    assert.equal(wslDistro("quoted", machines), "Ubuntu 24.04");
    assert.equal(wslDistro("no-d", machines), "");
    assert.equal(wslDistro("ssh", machines), "");
    assert.equal(wslDistro("missing", machines), "");
  });
}

test("the probe reads what the script printed, and prints only editor ids", () => {
  assert.deepEqual(editorsFrom("vscode\r\nzed\r\n"), { vscode: true, zed: true });
  assert.deepEqual(editorsFrom("zed\n"), { vscode: false, zed: true });
  assert.deepEqual(editorsFrom(""), { vscode: false, zed: false });
  // /bin/sh, not "sh": the emptied PATH is what proves nothing is found.
  if (process.platform !== "win32") {
    const printed = execFileSync("/bin/sh", ["-c", probeScript(false)], { encoding: "utf8", env: { ...process.env, PATH: "/nonexistent" } });
    for (const line of printed.split("\n").filter(Boolean)) assert.ok(EDITORS.some((e) => e.id === line.trim()), line);
  }
  assert.match(probeScript(true), /HKEY_CLASSES_ROOT\\zed/);
});

/** Two temp dirs: one is the whole PATH, the other an empty HOME so no app bundle answers. */
function sandbox(main) {
  const bin = mkdtempSync(join(tmpdir(), "ade-editors-bin-"));
  const home = mkdtempSync(join(tmpdir(), "ade-editors-home-"));
  try {
    return main(bin, home);
  } finally {
    rmSync(bin, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
}

// A Flatpak or Snap install registers the URL scheme and no CLI: the row must still work.
// Skipped on macOS, where /Applications can answer whatever PATH holds.
test("a scheme-only editor is found on Linux, and only its id reaches stdout", { skip: process.platform === "darwin" || process.platform === "win32" }, () => {
  sandbox((bin, home) => {
    const asked = join(bin, "asked");
    writeFileSync(join(bin, "xdg-mime"), [
      "#!/bin/sh",
      `printf '%s\\n' "$3" >> '${asked}'`,
      'case "$3" in *zed*) printf "%s\\n" zed.desktop ;; *) : ;; esac',
      "",
    ].join("\n"), { mode: 0o755 });
    const printed = execFileSync("/bin/sh", ["-c", probeScript(false)], { encoding: "utf8", env: { PATH: bin, HOME: home } });
    assert.equal(printed, "zed\n", "the .desktop handler name is never printed");
    assert.equal(readFileSync(asked, "utf8"), "x-scheme-handler/vscode\nx-scheme-handler/zed\n", "both schemes are asked");
  });
});

// The responsiveness claim, in writing: a machine that answers with its CLIs forks no xdg-mime.
test("the scheme is not queried when the CLI already answered", { skip: process.platform === "darwin" || process.platform === "win32" }, () => {
  sandbox((bin, home) => {
    const asked = join(bin, "asked");
    for (const name of ["code", "zed"]) writeFileSync(join(bin, name), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    writeFileSync(join(bin, "xdg-mime"), `#!/bin/sh\nprintf '%s\\n' "$3" >> '${asked}'\n`, { mode: 0o755 });
    const printed = execFileSync("/bin/sh", ["-c", probeScript(false)], { encoding: "utf8", env: { PATH: bin, HOME: home } });
    assert.equal(printed, "vscode\nzed\n");
    assert.equal(existsSync(asked), false, "no xdg-mime process runs");
  });
});

// Where an editor opens, and where an action runs, when the focus is not on a terminal.
// A file tab's pane is a mod pane: no folder of its own, and `focused().cwd` is not a
// terminal's there, so home used to win.
for (const [name, folderOf] of [["open-zed", folderOfZed], ["open-vscode", folderOfVscode]]) {
  test(`${name} opens the project, not home, when a file tab has the focus`, () => {
    const space = { id: "s1", folder: "/home/dev", tabs: [{ id: "t-file" }, { id: "t-term" }] };
    const modPane = { pane: "p-file", mod: "herdr-ade", tab: "t-file" };
    const onFile = { space: "s1", tab: "t-file", pane: "p-file", terminal: null, cwd: "/home/dev" };
    // The file tab's own pane has no folder; the space's terminal does.
    assert.equal(folderOf(onFile, space, [modPane, { pane: "p-term", tab: "t-term", cwd: "/home/dev/proj" }]), "/home/dev/proj");
    // A terminal in the same tab (an editor split beside it) wins over the space's first.
    assert.equal(folderOf(onFile, space, [modPane, { pane: "p-term", tab: "t-file", cwd: "/home/dev/proj/sub" }, { pane: "p-other", tab: "t-term", cwd: "/home/dev/other" }]), "/home/dev/proj/sub");
    // A terminal in focus still answers for itself, with or without a pane.
    const onTerminal = { space: "s1", tab: "t-term", pane: "p-term", terminal: "term1", cwd: "/home/dev/proj" };
    assert.equal(folderOf(onTerminal, space, [{ pane: "p-term", tab: "t-term", cwd: "/home/dev/proj" }]), "/home/dev/proj");
    assert.equal(folderOf({ ...onTerminal, pane: null }, space, []), "/home/dev/proj");
    // Nothing to read anywhere: the space's own folder, else nothing at all.
    assert.equal(folderOf(onFile, space, [modPane]), "/home/dev");
    assert.equal(folderOf(null, null, []), "");
  });
}

// The action mods carry their own copy (a mod never imports a sibling mod): keep them on it.
test("the run actions resolve their folder through folderOf", () => {
  for (const file of ["mods/ade-actions/main.js", "mods/ade-tabs/actions.js"]) {
    const text = readFileSync(join(import.meta.dirname, "..", file), "utf8");
    assert.match(text, /const folder = cwd \|\| folderOf\(f, sp, panes\(\)\);/, file);
    assert.doesNotMatch(text, /f\?\.cwd \|\|/, file);
  }
});
