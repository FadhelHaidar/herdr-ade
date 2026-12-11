// The editors the new menu offers: Zed's URLs and CLI arguments, the probe that decides
// which rows are usable, and that the probe script itself runs in a POSIX shell.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { EDITORS, editorsFrom, probeScript } from "../mods/my-new-menu/editors.js";
import { cliArgs, resolveHost, uriPath, zedUrl } from "../mods/open-zed/uri.js";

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

test("the probe reads what the script printed, and prints only editor ids", () => {
  assert.deepEqual(editorsFrom("vscode\r\nzed\r\n"), { vscode: true, zed: true });
  assert.deepEqual(editorsFrom("zed\n"), { vscode: false, zed: true });
  assert.deepEqual(editorsFrom(""), { vscode: false, zed: false });
  // /bin/sh, not "sh": the emptied PATH is what proves nothing is found.
  const printed = execFileSync("/bin/sh", ["-c", probeScript(false)], { encoding: "utf8", env: { ...process.env, PATH: "/nonexistent" } });
  for (const line of printed.split("\n").filter(Boolean)) assert.ok(EDITORS.some((e) => e.id === line.trim()), line);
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
test("a scheme-only editor is found on Linux, and only its id reaches stdout", { skip: process.platform === "darwin" }, () => {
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
test("the scheme is not queried when the CLI already answered", { skip: process.platform === "darwin" }, () => {
  sandbox((bin, home) => {
    const asked = join(bin, "asked");
    for (const name of ["code", "zed"]) writeFileSync(join(bin, name), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    writeFileSync(join(bin, "xdg-mime"), `#!/bin/sh\nprintf '%s\\n' "$3" >> '${asked}'\n`, { mode: 0o755 });
    const printed = execFileSync("/bin/sh", ["-c", probeScript(false)], { encoding: "utf8", env: { PATH: bin, HOME: home } });
    assert.equal(printed, "vscode\nzed\n");
    assert.equal(existsSync(asked), false, "no xdg-mime process runs");
  });
});
