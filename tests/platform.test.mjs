import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const mock = "data:text/javascript," + encodeURIComponent(`
  export const exec = (...args) => globalThis.adeTestHost.exec(...args);
  export const appHome = () => globalThis.adeTestHost.home;
  export const window = () => ({ platform: globalThis.adeTestHost.platform });
  export const readTextFile = async () => null;
  export const writeTextFile = async () => null;
`);
const hook = registerHooks({ resolve: (id, ctx, next) => id === "herdr" ? { url: mock, shortCircuit: true } : next(id, ctx) });
const { createFile, createFolder, rename } = await import("../mods/herdr-ade/lib/fileops.js");
const { imageVersions, imageSize } = await import("../mods/herdr-ade/lib/images.js");
hook.deregister();

const run = (cmd, args, { cwd } = {}) => new Promise((resolve, reject) => {
  execFile(cmd, args, { cwd }, (error, stdout, stderr) => {
    if (error && typeof error.code !== "number") reject(error);
    else resolve({ code: error?.code ?? 0, stdout, stderr });
  });
});
const result = (code = 0, stdout = "", stderr = "") => ({ code, stdout, stderr });
const useHost = (platform, home, exec = run) => { globalThis.adeTestHost = { platform, home, exec }; };
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "ade & image’s "));
  t.after(() => rm(dir, { recursive: true }));
  return dir;
}

const posix = process.platform === "win32" ? { skip: "requires sh" } : {};

test("a remote POSIX space keeps its own file ops even on a Windows host", posix, async (t) => {
  const root = await fixture(t), calls = [];
  useHost("windows", root, (...args) => { calls.push(args); return run(...args); });
  const dir = join(root, "Néw folder [1]"), path = join(dir, "a'!.txt"), dest = join(dir, "renamed.txt");
  await createFolder(dir, "wsl");
  await createFile(path, "wsl");
  await writeFile(path, "keep this");
  await assert.rejects(createFile(path, "wsl"));
  await rename(path, dest, "wsl");
  assert.equal(await readFile(dest, "utf8"), "keep this");
  assert.ok(calls.every(([command, , opts]) => command === "sh" && opts.on === "wsl"));
});

test("Windows file creation quotes literal paths and reports errors", async () => {
  const calls = [];
  useHost("windows", "unused", (...args) => { calls.push(args); return result(1, "", "File exists\n"); });
  const path = String.raw`D:\Work & files\a'’b [x].txt`;
  await assert.rejects(createFile(path, null), { message: "File exists" });
  assert.equal(calls.length, 1);
  const [[cmd, args]] = calls;
  assert.equal(cmd, "powershell.exe");
  assert.match(args.at(-1), /\[IO\.FileMode\]::CreateNew/);
  assert.ok(args.at(-1).endsWith(String.raw`'D:\Work & files\a''’’b [x].txt'`));
});

test("Git image history and working-tree previews preserve binary bytes", posix, async (t) => {
  const root = await fixture(t), app = join(root, "app home"), repo = join(root, "repo");
  await mkdir(repo);
  useHost("linux", app);
  const git = async (...args) => {
    const r = await run("git", ["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", ...args], { cwd: repo });
    assert.equal(r.code, 0, r.stderr);
  };
  await git("init", "-q");
  const path = "a' [image].png";
  const png = Buffer.alloc(30, 0xfe);
  png.set([0x89, 0x50]);
  png.writeUInt32BE(7, 16); png.writeUInt32BE(12, 20);
  const changed = Buffer.concat([png, Buffer.from([0x00, 0xff])]);
  await writeFile(join(repo, path), png);
  await git("add", "--", path);
  await git("-c", "user.name=Fixture", "-c", "user.email=test@example.invalid", "commit", "-qm", "Add fixture");
  await writeFile(join(repo, path), changed);
  const versions = await imageVersions(repo, { path, status: "M" });
  assert.deepEqual(await readFile(join(app, versions.before)), png);
  assert.deepEqual(await readFile(join(app, versions.after)), changed);
  assert.deepEqual(await imageSize(versions.after), { w: 7, h: 12 });
  const added = await imageVersions(repo, { path, status: "A" }, "HEAD^", "HEAD");
  assert.equal(added.before, undefined);
  assert.deepEqual(await readFile(join(app, added.after)), png);
});

test("Windows image history passes verified Git object IDs to a byte stream", async (t) => {
  const app = await fixture(t), calls = [], hash = "a".repeat(40);
  const path = "my image’s name [1].png";
  useHost("windows", app, (cmd, args, opts) => {
    calls.push([cmd, args, opts]);
    return cmd === "git" ? result(0, hash + "\r\n") : result();
  });
  const versions = await imageVersions("D:/repo", { path, status: "A" }, "HEAD^", "HEAD");
  assert.ok(versions.after);
  assert.deepEqual(calls[0], ["git", ["rev-parse", "--verify", "--end-of-options", `HEAD:${path}`], { cwd: "D:/repo" }]);
  const [cmd, args, opts] = calls[1];
  assert.equal(cmd, "powershell.exe");
  assert.match(args.at(-1), /StandardOutput\.BaseStream\.CopyTo/);
  assert.ok(args.at(-1).includes(`'${hash}'`));
  assert.ok(!args.at(-1).includes(path));
  assert.equal(opts.cwd, "D:/repo");
});
