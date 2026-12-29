// Cross-machine file transfer via Windows↔WSL UNC bridge and UI-host OpenSSH `scp -s`.
import { appHome, exec, hc, window } from "herdr";
import * as fs from "fs/promises";
import {
  duplicatePath,
  freeName,
  isExistsError,
  joinDest,
  nextNameStart,
  removeMany,
  removeManyPermanently,
  rename,
  resolveHostPath,
  transferPaths,
} from "./fileops.js";

const SCP_TIMEOUT_MS = 600_000;
const MAX_RENAME_RETRIES = 20;

const isWinHost = () => (window()?.platform ?? "linux") === "windows";
const toWinSlashes = (p) => String(p ?? "").replace(/\//g, "\\");
const makeNonce = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
const errText = (e) => String(e?.message ?? e);

/** Lists machines known to herdr-core as `name -> { target, via, state }`. */
export async function machines() {
  const r = await hc(["machine", "ls", "--json"]);
  if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || `hc machine ls exited ${r.code}`);
  const list = JSON.parse(r.stdout || "{}").machines ?? [];
  const map = new Map();
  for (const m of list) {
    if (!m?.name) continue;
    map.set(m.name, { target: m.target ?? "", via: m.via ?? null, state: m.state ?? "" });
  }
  return map;
}

function classify(name, list) {
  if (!name) return { side: "local", on: null };
  const m = list.get(name);
  if (!m || m.state !== "connected") return { refused: "machineUnreachable", detail: name };
  if (isWinHost() && /\bwsl(?:\.exe)?\b/i.test(m.target)) return { side: "wsl", on: name, target: m.target };
  if (!m.via && m.target && !/\s/.test(m.target)) return { side: "ssh", on: name, target: m.target };
  return { refused: "pasteUnsupported", detail: name };
}

/**
 * Picks the transport between two machines:
 * `null` for same-machine, `{ kind: "unc" | "scp" | "relay", src, dst }`,
 * or `{ kind: "refused", code: "pasteUnsupported" | "machineUnreachable", detail }`.
 */
export async function route(source, dest) {
  const srcOn = source ?? null, destOn = dest ?? null;
  if (srcOn === destOn) return null;
  let list;
  try {
    list = await machines();
  } catch (e) {
    return { kind: "refused", code: "machineUnreachable", detail: srcOn || destOn || errText(e) };
  }
  const src = classify(srcOn, list);
  if (src.refused) return { kind: "refused", code: src.refused, detail: src.detail };
  const dst = classify(destOn, list);
  if (dst.refused) return { kind: "refused", code: dst.refused, detail: dst.detail };
  if (src.side !== "ssh" && dst.side !== "ssh") return { kind: "unc", src, dst };
  if (src.side === "ssh" && dst.side === "ssh") return { kind: "relay", src, dst };
  return { kind: "scp", src, dst };
}

async function scpSpec(endpoint, path) {
  // `-s` uses SFTP mode, which passes remote paths literally instead of through a shell.
  if (endpoint.side === "ssh") return `${endpoint.target}:${path}`;
  if (endpoint.side === "wsl") {
    const hostPath = await resolveHostPath(path, endpoint.on);
    if (!hostPath) throw new Error(`Cannot resolve WSL path: ${path}`);
    return toWinSlashes(hostPath);
  }
  return isWinHost() ? toWinSlashes(path) : path;
}

async function runScp(srcSpec, dstSpec) {
  const r = await exec("scp", ["-s", "-r", "-o", "BatchMode=yes", "--", srcSpec, dstSpec], { timeout: SCP_TIMEOUT_MS });
  if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || `scp exited ${r.code}`);
}

async function renameIntoFree(tmpPath, dest, base, dir, destOn) {
  let start = 0;
  for (let attempt = 0; attempt < MAX_RENAME_RETRIES; attempt++) {
    const name = await freeName(dest, base, dir, destOn, start);
    const to = joinDest(dest, name);
    try {
      await rename(tmpPath, to, destOn);
      return to;
    } catch (e) {
      if (isExistsError(e) && attempt + 1 < MAX_RENAME_RETRIES) {
        start = nextNameStart(base, dir, name, start);
        continue;
      }
      throw e;
    }
  }
  throw new Error(`No free name for ${base}`);
}

/**
 * Transfers `{ path, dir }[]` between machines into `dest`, staging each item
 * at a hidden temp name and renaming without overwriting. In `cut` mode,
 * sources are removed only after every item arrives.
 */
export async function transfer(items, dest, mode, sourceOn, destOn, resolvedRoute = undefined, opts = {}) {
  const list = (items ?? []).filter((it) => it?.path);
  const srcOn = sourceOn ?? null, dstOn = destOn ?? null;
  const { onProgress, shouldStop } = opts ?? {};
  if (!list.length) return { done: [], failed: [], pairs: [], cancelled: false, permanentFallback: false, sourceError: null };
  const plan = resolvedRoute === undefined ? await route(srcOn, dstOn) : resolvedRoute;
  if (!plan) return { ...(await transferPaths(list, dest, mode, dstOn, opts)), permanentFallback: false, sourceError: null };
  if (plan.kind === "refused") {
    return {
      done: [],
      failed: list.map((it) => ({ path: it.path, error: plan.detail || plan.code })),
      pairs: [],
      cancelled: false,
      permanentFallback: false,
      sourceError: null,
      refused: plan.code,
    };
  }

  const done = [], failed = [], pairs = [];
  let cancelled = false, permanentFallback = false, sourceError = null;
  let relayDir = null;
  try {
    if (plan.kind === "relay") {
      const home = String(appHome() ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
      if (!home) throw new Error("No app home for transfer relay");
      relayDir = `${home}/data/ade-transfer-${makeNonce()}`;
    }

    for (let idx = 0; idx < list.length; idx++) {
      if (shouldStop?.()) { cancelled = true; break; }
      const src = list[idx].path, dir = Boolean(list[idx].dir);
      const base = src.split(/[\\/]/).pop() || src;
      const destTmp = joinDest(dest, `.herdr-ade-${makeNonce()}.tmp`);
      let touchedDest = false;
      try {
        if (plan.kind === "unc") {
          onProgress?.({ index: idx + 1, total: list.length, name: base, leg: null, phase: "transfer" });
          const srcHost = await resolveHostPath(src, srcOn);
          if (!srcHost) throw new Error(`Cannot resolve WSL path: ${src}`);
          const destDirHost = await resolveHostPath(dest, dstOn);
          if (!destDirHost) throw new Error(`Cannot resolve WSL path: ${dest}`);
          const winSrc = toWinSlashes(srcHost);
          const winDestDir = toWinSlashes(destDirHost).replace(/\\+$/, "");
          const cmpSrc = winSrc.replace(/\\+$/, "").toLowerCase();
          const cmpDst = winDestDir.toLowerCase();
          if (cmpDst === cmpSrc || cmpDst.startsWith(cmpSrc + "\\")) {
            throw new Error("Cannot paste a folder into itself");
          }
          const winTmp = `${winDestDir}\\${destTmp.split(/[\\/]/).pop()}`;
          touchedDest = true;
          await duplicatePath(winSrc, winTmp, null);
        } else if (plan.kind === "scp") {
          onProgress?.({ index: idx + 1, total: list.length, name: base, leg: null, phase: "transfer" });
          const fromSpec = await scpSpec(plan.src, src);
          const toSpec = await scpSpec(plan.dst, destTmp);
          touchedDest = true;
          await runScp(fromSpec, toSpec);
        } else {
          const itemDir = `${relayDir}/${idx}`;
          await fs.mkdir(itemDir, { recursive: true });
          // Fixed stage name avoids Windows NTFS-forbidden chars and keeps relay paths short.
          const stageNative = `${itemDir}/item`;
          const stageSpec = isWinHost() ? toWinSlashes(stageNative) : stageNative;
          onProgress?.({ index: idx + 1, total: list.length, name: base, leg: [1, 2], phase: "transfer" });
          await runScp(await scpSpec(plan.src, src), stageSpec);
          if (shouldStop?.()) { cancelled = true; break; }
          onProgress?.({ index: idx + 1, total: list.length, name: base, leg: [2, 2], phase: "transfer" });
          touchedDest = true;
          await runScp(stageSpec, await scpSpec(plan.dst, destTmp));
        }
        const to = await renameIntoFree(destTmp, dest, base, dir, dstOn);
        done.push({ path: to, dir });
        pairs.push({ from: src, to, dir });
      } catch (e) {
        if (touchedDest) await removeManyPermanently([destTmp], dstOn).catch(() => {});
        failed.push({ path: src, error: errText(e) });
      }
    }
  } catch (e) {
    for (let idx = done.length + failed.length; idx < list.length; idx++) {
      failed.push({ path: list[idx].path, error: errText(e) });
    }
  } finally {
    if (relayDir) {
      await removeManyPermanently([isWinHost() ? toWinSlashes(relayDir) : relayDir], null).catch(() => {});
    }
  }

  if (mode === "cut" && !cancelled && failed.length === 0 && done.length > 0) {
    if (shouldStop?.()) {
      cancelled = true;
    } else {
      onProgress?.({ index: list.length, total: list.length, name: "", leg: null, phase: "finishing" });
      const sources = list.map((it) => it.path);
      try {
        await removeMany(sources, srcOn);
      } catch (e) {
        if (/trash is unavailable/i.test(errText(e))) {
          try {
            await removeManyPermanently(sources, srcOn);
            permanentFallback = true;
          } catch (rmErr) { sourceError = errText(rmErr); }
        } else {
          sourceError = errText(e);
        }
      }
    }
  }

  return { done, failed, pairs, cancelled, permanentFallback, sourceError };
}
