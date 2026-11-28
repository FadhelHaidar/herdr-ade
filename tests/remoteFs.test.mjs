// The remote save protocol: a SHA-256 snapshot check, a temp file beside the
// target, and a rename, run through the real POSIX shell against real files so
// the script is what is tested — paths, quoting, modes and bytes included.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const mock = "data:text/javascript," + encodeURIComponent(`
  export const exec = (...args) => globalThis.adeHost.exec(...args);
  export const readTextFile = (...args) => globalThis.adeHost.readTextFile(...args);
  export const writeTextFile = (...args) => globalThis.adeHost.writeTextFile(...args);
`);
const hook = registerHooks({ resolve: (id, ctx, next) => id === "herdr" ? { url: mock, shortCircuit: true } : next(id, ctx) });
const { saveText, readText, readBytes, decodeBase64, SaveError, MAX_REMOTE_BYTES, payloadChunks, base64Text } = await import("../mods/herdr-ade/lib/remoteFs.js");
hook.deregister();

const run = (cmd, args, { timeout } = {}) => new Promise((resolve, reject) => {
  execFile(cmd, args, { timeout }, (error, stdout, stderr) => {
    if (error && typeof error.code !== "number") reject(error);
    else resolve({ code: error?.code ?? 0, stdout, stderr });
  });
});

// A host whose exec really runs the command, so the save script is exercised.
function useHost(over = {}) {
  const calls = { exec: [], writes: [], reads: [] };
  globalThis.adeHost = {
    exec: async (cmd, args = [], opts = {}) => { calls.exec.push([cmd, args, opts]); return run(cmd, args, opts); },
    writeTextFile: async (...args) => { calls.writes.push(args); return null; },
    readTextFile: async (...args) => { calls.reads.push(args); return null; },
    ...over,
  };
  return calls;
}

const posix = process.platform === "win32" ? { skip: "requires sh" } : {};
const result = (code, stdout = "", stderr = "") => ({ code, stdout, stderr });
const temps = (names) => names.filter((n) => n.startsWith(".herdr-ade-"));

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "ade remote "));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test("a remote save replaces the file and leaves no temp file", posix, async (t) => {
  const root = await fixture(t), dir = join(root, "Néw folder [1]"), path = join(dir, "a 'b’ $c.txt");
  await mkdir(dir);
  await writeFile(path, "before\n");
  const calls = useHost();
  const text = "héllo ‘world’ 🎉\r\nline \"two\"\n$HOME `x`\n";

  assert.equal(await saveText(path, text, "before\n", "wsl"), null);
  assert.equal(await readFile(path, "utf8"), text);
  assert.deepEqual(temps(await readdir(dir)), []);
  assert.equal(calls.exec.length, 1);
  const [[cmd, args, opts]] = calls.exec;
  assert.equal(cmd, "sh");
  assert.equal(args.at(-1) !== undefined, true);
  assert.ok(args.includes(path), "the path is a positional argument");
  assert.equal(opts.on, "wsl");
});

test("a remote save refuses a file an agent changed since it was read", posix, async (t) => {
  const root = await fixture(t), path = join(root, "agent.txt");
  await writeFile(path, "mine\n");
  useHost();
  await writeFile(path, "the agent got here first\n");

  await assert.rejects(saveText(path, "my edit\n", "mine\n", "wsl"), { name: "SaveError", kind: "conflict" });
  assert.equal(await readFile(path, "utf8"), "the agent got here first\n");
  assert.deepEqual(temps(await readdir(root)), []);
});

test("a remote save creates a file only where nothing exists", posix, async (t) => {
  const root = await fixture(t), path = join(root, "fresh.txt");
  useHost();

  assert.equal(await saveText(path, "one\n", null, "wsl"), null);
  assert.equal(await readFile(path, "utf8"), "one\n");
  await assert.rejects(saveText(path, "two\n", null, "wsl"), { kind: "conflict" });
  assert.equal(await readFile(path, "utf8"), "one\n");
});

test("a remote save keeps the mode, so a script stays executable", posix, async (t) => {
  const root = await fixture(t), path = join(root, "run.sh");
  await writeFile(path, "#!/bin/sh\necho one\n");
  await chmod(path, 0o755);
  useHost();

  await saveText(path, "#!/bin/sh\necho two\n", "#!/bin/sh\necho one\n", "wsl");
  assert.equal((await stat(path)).mode & 0o777, 0o755);
});

test("a remote save splits the base64 into argv-sized chunks", posix, async (t) => {
  const root = await fixture(t), path = join(root, "big.txt");
  const text = "x".repeat(MAX_REMOTE_BYTES);
  const calls = useHost();

  assert.equal(await saveText(path, text, null, "wsl"), null);
  assert.equal((await readFile(path, "utf8")).length, MAX_REMOTE_BYTES);
  const [[, args]] = calls.exec;
  assert.ok(args.length > 3, "more than one chunk");
  assert.ok(args.slice(3).every((chunk) => chunk.length <= 60_000));
});

test("a remote save can write an empty file (zero base64 chunks)", posix, async (t) => {
  const root = await fixture(t), path = join(root, "empty.txt");
  await writeFile(path, "something\n");
  useHost();

  assert.deepEqual(payloadChunks(""), []);
  assert.equal(await saveText(path, "", "something\n", "wsl"), null);
  assert.equal(await readFile(path, "utf8"), "");

  const fresh = join(root, "fresh-empty.txt");
  assert.equal(await saveText(fresh, "", null, "wsl"), null);
  assert.equal(await readFile(fresh, "utf8"), "");
});

test("a remote save past the size limit asks for nothing", async () => {
  const calls = useHost();
  await assert.rejects(saveText("/tmp/never.txt", "x".repeat(MAX_REMOTE_BYTES + 1), null, "wsl"), { kind: "tooLarge" });
  assert.equal(calls.exec.length, 0);
});

test("base64 chunks are byte-exact for text that is not one byte per character", () => {
  const text = "a".repeat(60_000) + "é" + "🎉".repeat(30_000);
  const chunks = payloadChunks(text);
  assert.equal(chunks.join(""), Buffer.from(text, "utf8").toString("base64"));
  assert.ok(chunks.every((chunk) => chunk.length <= 60_000));
});

test("a machine without a shell or a base64 tool says so", async () => {
  useHost({ exec: async () => result(4, "", "no base64 decoder on this machine\n") });
  await assert.rejects(saveText("/tmp/x", "x", null, "wsl"), { kind: "unavailable" });
  useHost({ exec: async () => result(3, "", "no SHA-256 tool on this machine\n") });
  await assert.rejects(saveText("/tmp/x", "x", null, "wsl"), { kind: "unavailable" });
  useHost({ exec: async () => { throw new Error("no such program: sh"); } });
  await assert.rejects(saveText("/tmp/x", "x", null, "wsl"), { kind: "unavailable" });
  useHost({ exec: async () => result(5, "", "could not write the new text\n") });
  await assert.rejects(saveText("/tmp/x", "x", null, "wsl"), { kind: "failed", message: "could not write the new text" });
});

test("a local save goes through writeTextFile with its snapshot", async () => {
  const calls = useHost();
  assert.equal(await saveText("/here/a.txt", "new\n", "old\n"), null);
  assert.deepEqual(calls.writes, [["/here/a.txt", "new\n", "old\n"]]);
  assert.equal(calls.exec.length, 0);
});

test("a local save turns a stale snapshot into a conflict", async () => {
  useHost({
    writeTextFile: async () => { throw new Error("the file changed"); },
    readTextFile: async () => "someone else\n",
  });
  await assert.rejects(saveText("/here/a.txt", "new\n", "old\n"), { kind: "conflict" });
});

test("a local save that fails with the same content is a failure, not a conflict", async () => {
  useHost({
    writeTextFile: async () => { throw new Error("permission denied"); },
    readTextFile: async () => "old\n",
  });
  await assert.rejects(saveText("/here/a.txt", "new\n", "old\n"), { kind: "failed", message: "permission denied" });
});

test("a read asks the right machine", async () => {
  const calls = useHost();
  await readText("/a.txt", "wsl");
  await readText("/b.txt");
  assert.deepEqual(calls.reads, [["/a.txt", { on: "wsl" }], ["/b.txt"]]);
  assert.equal(SaveError.prototype instanceof Error, true);
});

test("the base64 encoder matches every byte boundary the shell will decode", () => {
  // The mod runtime's `buffer` module has no encoder, so this one has to agree
  // with the shell's `base64 -d` byte for byte.
  const cases = ["", "a", "ab", "abc", "abcd", "héllo", "🎉🎉", "a\r\nb", "q'\"$`\\ \n\t\u0000 ü", "\u00ff\u0100\u07ff\u0800\uffff"];
  for (const text of cases) assert.equal(base64Text(text), Buffer.from(text, "utf8").toString("base64"), JSON.stringify(text));
});

test("the base64 decoder undoes the encoder byte for byte", () => {
  for (const bytes of [[], [0], [255, 254], [0, 1, 2, 3], [200, 128, 63, 255, 0]]) {
    const encoded = Buffer.from(Uint8Array.from(bytes)).toString("base64");
    assert.deepEqual([...decodeBase64(encoded)], bytes, encoded);
    // Line breaks and padding are a tool's formatting, not data.
    assert.deepEqual([...decodeBase64(encoded.replace(/(.{4})/g, "$1\n"))], bytes);
  }
  assert.throws(() => decodeBase64("not base64!"), /not base64/);
  for (const broken of ["Q", "QQ", "QQ=", "QQ=A", "QQ===", "===A"]) {
    assert.throws(() => decodeBase64(broken), /not base64/, `should reject ${JSON.stringify(broken)}`);
  }
});

test("bytes come from another machine as base64", async () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff]);
  const calls = useHost({ exec: async (cmd, args, opts) => {
    calls.exec.push([cmd, args, opts]);
    return result(0, png.toString("base64") + "\n");
  } });
  const bytes = await readBytes("/repo/logo.png", "wsl");
  assert.deepEqual([...bytes], [...png]);
  const [command, args, options] = calls.exec[0];
  assert.equal(command, "sh");
  assert.equal(options.on, "wsl");
  assert.ok(!args[1].includes("/repo/logo.png"), "the path is a positional argument");
});

test("an unreadable or oversized image is simply null", async () => {
  useHost({ exec: async () => result(1, "", "No such file") });
  assert.equal(await readBytes("/repo/missing.png", "wsl"), null);
  useHost({ exec: async () => result(0, "x".repeat(8 * 1024 * 1024)) });
  assert.equal(await readBytes("/repo/huge.png", "wsl"), null);
  useHost({ exec: async () => result(0, "QQ=") });
  assert.equal(await readBytes("/repo/truncated.png", "wsl"), null);
  useHost();
  assert.equal(await readBytes("/nonexistent/here.png"), null);
});
