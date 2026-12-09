// The editors the new menu offers: Zed's URLs and CLI arguments, the probe that decides
// which rows are usable, and that the probe script itself runs in a POSIX shell.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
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
