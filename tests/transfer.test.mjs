// Cross-machine transfer tests: route classification, UNC bridge, single-leg scp,
// A -> B relay isolation/cleanup, temp cleanup, rename retry, and cut removal fallback.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadPanel } from "./panelHarness.mjs";

const winMachines = [
  { name: "wsl", target: "wsl.exe -d Ubuntu-24.04 -e sh -c", via: "local", state: "connected" },
  { name: "dgx-1", target: "dgx-1", via: null, state: "connected" },
  { name: "dgx-2", target: "dgx-2", via: null, state: "connected" },
  { name: "offline", target: "offline", via: null, state: "disconnected" },
  { name: "hop", target: "user@box", via: "jump", state: "connected" },
  { name: "bad", target: "ssh -p 22 box", via: null, state: "connected" },
];

async function makeTransfer(id, { platform = "windows", home = null, machineList = winMachines, hcHandler = null, execHandler = null } = {}) {
  const calls = { hc: [], exec: [] };
  const mod = await loadPanel(`../mods/herdr-ade/lib/transfer.js?case=${id}`, {
    window: () => ({ platform }),
    appHome: () => home ?? (platform === "windows" ? "C:\\Users\\me\\.herdr" : "/home/me/.herdr"),
    hc: async (args) => {
      calls.hc.push(args);
      if (hcHandler) return hcHandler(args);
      return { code: 0, stdout: JSON.stringify({ machines: machineList }), stderr: "" };
    },
    exec: async (cmd, args, opts) => {
      calls.exec.push([cmd, args, opts]);
      if (execHandler) return execHandler(cmd, args, opts);
      return { code: 0, stdout: "", stderr: "" };
    },
  });
  return { ...mod, calls };
}

test("machines() parses hc output and route() classifies every machine pair and refusal", async () => {
  const { machines, route } = await makeTransfer("routes-1");
  const map = await machines();
  assert.equal(map.get("dgx-1").target, "dgx-1");
  assert.equal(map.get("wsl").via, "local");

  assert.equal(await route(null, null), null);
  assert.equal(await route("dgx-1", "dgx-1"), null);
  assert.equal((await route(null, "wsl")).kind, "unc");
  assert.equal((await route("wsl", null)).kind, "unc");
  assert.equal((await route(null, "dgx-1")).kind, "scp");
  assert.equal((await route("wsl", "dgx-1")).kind, "scp");
  assert.equal((await route("dgx-1", "wsl")).kind, "scp");
  assert.equal((await route("dgx-1", "dgx-2")).kind, "relay");

  assert.deepEqual(await route(null, "offline"), { kind: "refused", code: "machineUnreachable", detail: "offline" });
  assert.deepEqual(await route(null, "missing"), { kind: "refused", code: "machineUnreachable", detail: "missing" });
  assert.deepEqual(await route(null, "hop"), { kind: "refused", code: "pasteUnsupported", detail: "hop" });
  assert.deepEqual(await route(null, "bad"), { kind: "refused", code: "pasteUnsupported", detail: "bad" });

  // WSL target on non-Windows host is refused (has whitespace, not SSH).
  const linux = await makeTransfer("routes-linux", { platform: "linux" });
  assert.deepEqual(await linux.route(null, "wsl"), { kind: "refused", code: "pasteUnsupported", detail: "wsl" });

  // hc failure returns machineUnreachable.
  const broken = await makeTransfer("routes-hc-fail", {
    hcHandler: async () => ({ code: 1, stdout: "", stderr: "core down" }),
  });
  assert.equal((await broken.route(null, "dgx-1")).code, "machineUnreachable");
  await assert.rejects(() => broken.machines(), /core down/);
});

test("Windows <-> WSL uses UNC duplicatePath + destination rename (never cross-volume Move)", async () => {
  const { transfer, calls } = await makeTransfer("unc-1", {
    execHandler: async (cmd, args, opts) => {
      if (cmd === "wslpath") {
        return { code: 0, stdout: `\\\\wsl.localhost\\Ubuntu-24.04${args[1].replace(/\//g, "\\")}\n`, stderr: "" };
      }
      if (cmd === "sh" && args[1]?.includes("[ -e ")) return { code: 1, stdout: "", stderr: "" };
      if (cmd === "powershell.exe" && args.join(" ").includes("Test-Path")) return { code: 0, stdout: "false\n", stderr: "" };
      return { code: 0, stdout: "", stderr: "" };
    },
  });

  // Windows -> WSL copy.
  const res = await transfer([{ path: "C:\\src\\a'b.txt", dir: false }], "/home/me/dst", "copy", null, "wsl");
  assert.deepEqual(res.done, [{ path: "/home/me/dst/a'b.txt", dir: false }]);
  assert.deepEqual(res.failed, []);
  assert.deepEqual(res.pairs, [{ from: "C:\\src\\a'b.txt", to: "/home/me/dst/a'b.txt", dir: false }]);
  assert.equal(res.cancelled, false);
  assert.equal(res.permanentFallback, false);
  assert.equal(res.sourceError, null);
  const copyCall = calls.exec.find(([cmd, args]) => cmd === "powershell.exe" && args.join(" ").includes("Copy-Item"));
  assert.ok(copyCall, "copies locally via PowerShell Copy-Item");
  assert.ok(copyCall[1].join(" ").includes("\\\\wsl.localhost\\Ubuntu-24.04\\home\\me\\dst\\.herdr-ade-"));
  const mvCall = calls.exec.find(([cmd, args, opts]) => cmd === "sh" && opts?.on === "wsl" && args[1]?.includes("mv --"));
  assert.ok(mvCall, "renames into place on WSL, never cross-volume Move");
  assert.equal(mvCall[1][4], "/home/me/dst/a'b.txt");

  // WSL -> Windows cut removes WSL source only after arrival.
  calls.exec.length = 0;
  const cutRes = await transfer([{ path: "/home/me/src/doc.txt", dir: false }], "C:\\dst", "cut", "wsl", null);
  assert.deepEqual(cutRes.done, [{ path: "C:\\dst/doc.txt", dir: false }]);
  assert.deepEqual(cutRes.failed, []);
  assert.equal(cutRes.cancelled, false);
  assert.equal(cutRes.permanentFallback, false);
  assert.equal(cutRes.sourceError, null);
  const winRename = calls.exec.find(([cmd, args]) => cmd === "powershell.exe" && args.join(" ").includes("[IO.File]::Move"));
  assert.ok(winRename, "renames into place locally on Windows");
  const srcRemove = calls.exec.find(([cmd, args, opts]) => cmd === "sh" && opts?.on === "wsl" && args[1]?.includes("/usr/bin/trash"));
  assert.ok(srcRemove, "removes WSL source via trash after arrival");
});

test("WSL <-> SSH uses single-leg scp via UNC with unquoted SFTP argv and cleans up temp on failure", async () => {
  let failScp = false;
  let renameAttempts = 0;
  const { transfer, calls } = await makeTransfer("scp-1", {
    execHandler: async (cmd, args, opts) => {
      if (cmd === "wslpath") return { code: 0, stdout: "\\\\wsl.localhost\\Ubuntu-24.04\\home\\me\\a' [1].txt\n", stderr: "" };
      if (cmd === "scp") return failScp ? { code: 1, stdout: "", stderr: "scp boom" } : { code: 0, stdout: "", stderr: "" };
      if (cmd === "sh" && args[1]?.includes("[ -e ")) return { code: 1, stdout: "", stderr: "" };
      if (cmd === "sh" && args[1]?.includes("mv --") && opts?.on === "dgx-1") {
        renameAttempts++;
        if (renameAttempts === 1) return { code: 1, stdout: "", stderr: "already exists" };
      }
      return { code: 0, stdout: "", stderr: "" };
    },
  });

  // Success with rename collision retry (does not re-run scp!).
  const res = await transfer([{ path: "/home/me/a' [1].txt", dir: false }], "/srv/out", "copy", "wsl", "dgx-1");
  assert.deepEqual(res.failed, []);
  assert.equal(res.done[0].path, "/srv/out/a' [1] copy.txt");
  const scpCalls = calls.exec.filter(([cmd]) => cmd === "scp");
  assert.equal(scpCalls.length, 1, "single-leg scp without re-running on rename race");
  const [, scpArgs, scpOpts] = scpCalls[0];
  assert.equal(scpOpts.timeout, 600_000);
  assert.equal(scpOpts.on, undefined, "scp runs on UI host");
  assert.deepEqual(scpArgs.slice(0, 6), ["-s", "-r", "-o", "BatchMode=yes", "--", "\\\\wsl.localhost\\Ubuntu-24.04\\home\\me\\a' [1].txt"]);
  assert.match(scpArgs[6], /^dgx-1:\/srv\/out\/\.herdr-ade-[^']+\.tmp$/, "unquoted target:path for SFTP mode");

  // Failure cleans up partial remote temp file.
  calls.exec.length = 0;
  failScp = true;
  const failed = await transfer([{ path: "/home/me/a' [1].txt", dir: false }], "/srv/out", "cut", "wsl", "dgx-1");
  assert.equal(failed.done.length, 0);
  assert.equal(failed.failed.length, 1);
  assert.match(failed.failed[0].error, /scp boom/);
  const cleanup = calls.exec.find(([cmd, args, opts]) => cmd === "sh" && opts?.on === "dgx-1" && args[1]?.includes("rm -rf"));
  assert.ok(cleanup, "partial temp file is removed on scp failure");
  const srcTrash = calls.exec.find(([cmd, args, opts]) => cmd === "sh" && opts?.on === "wsl" && args[1]?.includes("/usr/bin/trash"));
  assert.equal(srcTrash, undefined, "cut does not remove source when transfer failed");
});

test("cut falls back to permanent delete only when trash is unavailable, keeping sources on other errors", async () => {
  // 1. Trash unavailable -> falls back to rm -rf.
  const t1 = await makeTransfer("cut-fallback", {
    execHandler: async (cmd, args, opts) => {
      if (cmd === "sh" && args[1]?.includes("[ -e ")) return { code: 1, stdout: "", stderr: "" };
      if (cmd === "sh" && args[1]?.includes("/usr/bin/trash") && opts?.on === "dgx-1") {
        return { code: 1, stdout: "", stderr: "Trash is unavailable" };
      }
      return { code: 0, stdout: "", stderr: "" };
    },
  });
  const okRes = await t1.transfer([{ path: "/src/f.txt", dir: false }], "C:\\dst", "cut", "dgx-1", null);
  assert.deepEqual(okRes.failed, []);
  assert.equal(okRes.permanentFallback, true);
  assert.ok(t1.calls.exec.some(([cmd, args, opts]) => cmd === "sh" && opts?.on === "dgx-1" && args[1]?.includes("rm -rf")));

  // 2. Trash permission denied -> does NOT call rm -rf and reports sourceError separately from failed.
  const t2 = await makeTransfer("cut-perm", {
    execHandler: async (cmd, args, opts) => {
      if (cmd === "sh" && args[1]?.includes("[ -e ")) return { code: 1, stdout: "", stderr: "" };
      if (cmd === "sh" && args[1]?.includes("/usr/bin/trash") && opts?.on === "dgx-1") {
        return { code: 1, stdout: "", stderr: "Permission denied" };
      }
      return { code: 0, stdout: "", stderr: "" };
    },
  });
  const errRes = await t2.transfer([{ path: "/src/f.txt", dir: false }], "C:\\dst", "cut", "dgx-1", null);
  assert.equal(errRes.done.length, 1);
  assert.equal(errRes.failed.length, 0, "source deletion error stays separate from transfer failed");
  assert.match(errRes.sourceError, /Permission denied/);
  assert.equal(t2.calls.exec.some(([cmd, args, opts]) => cmd === "sh" && opts?.on === "dgx-1" && args[1]?.includes("rm -rf")), false);
});

test("A -> B relay isolates duplicate basenames per item subdir and always cleans up relay dir", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "ade-relay-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const { transfer, calls } = await makeTransfer("relay-1", {
    platform: "linux",
    home,
    machineList: [
      { name: "dgx-1", target: "dgx-1", via: null, state: "connected" },
      { name: "dgx-2", target: "dgx-2", via: null, state: "connected" },
    ],
    execHandler: async (cmd, args) => {
      if (cmd === "sh" && args[1]?.includes("[ -e ")) return { code: 1, stdout: "", stderr: "" };
      return { code: 0, stdout: "", stderr: "" };
    },
  });

  const res = await transfer([
    { path: "/a/index.js", dir: false },
    { path: "/b/index.js", dir: false },
  ], "/dst", "copy", "dgx-1", "dgx-2");
  assert.deepEqual(res.failed, []);
  assert.equal(res.done.length, 2);

  const scpCalls = calls.exec.filter(([cmd]) => cmd === "scp");
  assert.equal(scpCalls.length, 4, "two legs per item");
  const leg1A = scpCalls[0][1][6], leg1B = scpCalls[2][1][6];
  assert.notEqual(leg1A, leg1B, "same-basename items use isolated relay subdirs");
  const homeNorm = home.replace(/\\/g, "/");
  assert.ok(leg1A.startsWith(`${homeNorm}/data/ade-transfer-`) && leg1A.endsWith("/0/item"));
  assert.ok(leg1B.startsWith(`${homeNorm}/data/ade-transfer-`) && leg1B.endsWith("/1/item"));

  const relayCleanup = calls.exec.find(([cmd, args, opts]) => cmd === "sh" && !opts?.on && args[1]?.includes("rm -rf") && args[3]?.includes("ade-transfer-"));
  assert.ok(relayCleanup, "relay directory is removed in finally");
});

test("relay reports leg progress, stops between legs without touching dest or cut sources, and cleans relay dir", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "ade-relay-stop-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const events = [];
  let stop = false;
  const { transfer, calls } = await makeTransfer("relay-stop", {
    platform: "linux",
    home,
    machineList: [
      { name: "dgx-1", target: "dgx-1", via: null, state: "connected" },
      { name: "dgx-2", target: "dgx-2", via: null, state: "connected" },
    ],
    execHandler: async (cmd, args) => {
      if (cmd === "sh" && args[1]?.includes("[ -e ")) return { code: 1, stdout: "", stderr: "" };
      if (cmd === "scp") stop = true;
      return { code: 0, stdout: "", stderr: "" };
    },
  });

  const res = await transfer(
    [{ path: "/a/big.bin", dir: false }, { path: "/b/next.bin", dir: false }],
    "/dst",
    "cut",
    "dgx-1",
    "dgx-2",
    undefined,
    { onProgress: (info) => events.push(info), shouldStop: () => stop },
  );
  assert.equal(res.cancelled, true);
  assert.equal(res.done.length, 0);
  assert.equal(res.failed.length, 0);
  assert.deepEqual(events, [{ index: 1, total: 2, name: "big.bin", leg: [1, 2], phase: "transfer" }]);
  assert.equal(calls.exec.filter(([cmd]) => cmd === "scp").length, 1, "stopped before leg 2");
  assert.equal(calls.exec.some(([cmd, args, opts]) => cmd === "sh" && opts?.on === "dgx-2" && args[1]?.includes("rm -rf")), false, "dest was never touched");
  assert.equal(calls.exec.some(([cmd, args, opts]) => cmd === "sh" && opts?.on === "dgx-1" && args[1]?.includes("/usr/bin/trash")), false, "cut sources untouched on cancel");
  assert.ok(calls.exec.some(([cmd, args, opts]) => cmd === "sh" && !opts?.on && args[1]?.includes("rm -rf") && args[3]?.includes("ade-transfer-")), "relay dir still cleaned up");
});

test("stop during last item of cut skips source removal, and UNC blocks self-containment", async () => {
  let stop = false;
  const t1 = await makeTransfer("stop-last-cut", {
    execHandler: async (cmd, args) => {
      if (cmd === "scp") stop = true;
      if (cmd === "sh" && args[1]?.includes("[ -e ")) return { code: 1, stdout: "", stderr: "" };
      return { code: 0, stdout: "", stderr: "" };
    },
  });
  const stopped = await t1.transfer([{ path: "/src/only.txt", dir: false }], "C:\\dst", "cut", "dgx-1", null, undefined, { shouldStop: () => stop });
  assert.equal(stopped.cancelled, true);
  assert.equal(stopped.done.length, 1);
  assert.equal(t1.calls.exec.some(([cmd, args]) => cmd === "sh" && args[1]?.includes("/usr/bin/trash")), false, "source kept when Stop clicked during last item");

  const t2 = await makeTransfer("unc-self", {
    execHandler: async (cmd, args) => {
      if (cmd === "wslpath") return { code: 0, stdout: `C:\\repo\\sub\n`, stderr: "" };
      return { code: 0, stdout: "", stderr: "" };
    },
  });
  const selfRes = await t2.transfer([{ path: "C:\\repo", dir: true }], "/mnt/c/repo/sub", "copy", null, "wsl");
  assert.equal(selfRes.done.length, 0);
  assert.match(selfRes.failed[0].error, /itself/i);
});
