import { appHome, exec } from "herdr";
import * as fs from "fs/promises";
import { localWindows, powershell } from "./powershell.js";
import { readBytes } from "./remoteFs.js";

export const isImage = (path) => /\.(png|jpe?g|gif|webp|svg|bmp|ico)$/i.test(path);
const CACHE = "mods/herdr-ade/.cache";

async function prepare(rel) {
  const abs = `${appHome()}/${rel}`;
  await fs.mkdir(abs.slice(0, abs.lastIndexOf("/")), { recursive: true });
  return abs;
}

export async function cacheImage(path, rel, on = null) {
  const abs = await prepare(rel);
  if (on) {
    // Another machine: Herdr has no binary read, so base64 over exec and decode here.
    const bytes = await readBytes(path, on);
    if (!bytes) throw new Error("could not read the image from that machine");
    return fs.writeFile(abs, bytes);
  }
  const bytes = await fs.readFile(path).catch(() => null);
  if (bytes !== null) return fs.writeFile(abs, bytes);
  // The mod's JS filesystem may not be able to read a checkout outside home.
  if (localWindows()) return powershell("param($src, $dst) [IO.File]::Copy($src, $dst, $true)", [path, abs]);
  const r = await exec("cp", [path, abs]);
  if (r.code !== 0) throw new Error(r.stderr.trim() || `copy exited with ${r.code}`);
}

async function cacheBlob(root, rev, path, rel) {
  const abs = await prepare(rel);
  try {
    if (localWindows()) {
      const oid = await exec("git", ["rev-parse", "--verify", "--end-of-options", `${rev}:${path}`], { cwd: root });
      const hash = oid.stdout.trim();
      if (oid.code !== 0 || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(hash)) return false;
      // PowerShell's native redirection in 5.1 re-encodes stdout as text.
      await powershell(`param($hash, $dst)
        $info = [Diagnostics.ProcessStartInfo]::new()
        $info.FileName = 'git.exe'
        $info.Arguments = "cat-file blob $hash"
        $info.UseShellExecute = $false
        $info.RedirectStandardOutput = $true
        $proc = [Diagnostics.Process]::Start($info)
        try {
          $out = [IO.File]::Create($dst)
          try { $proc.StandardOutput.BaseStream.CopyTo($out) } finally { $out.Dispose() }
          $proc.WaitForExit()
          if ($proc.ExitCode -ne 0) { throw 'Git could not read the image blob' }
        } finally { $proc.Dispose() }`, [hash, abs], { cwd: root });
      return true;
    }
    const r = await exec("sh", ["-c", 'git cat-file blob "$1:$2" > "$3"', "herdr-ade", rev, path, abs], { cwd: root });
    if (r.code === 0) return true;
  } catch {}
  await fs.unlink(abs).catch(() => {});
  return false;
}

export async function imageVersions(root, file, rev = "HEAD", next = null, on = null) {
  const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const ext = file.path.split(".").pop();
  const before = `${CACHE}/diff/${id}-a.${ext}`, after = `${CACHE}/diff/${id}-b.${ext}`;
  const out = {};
  // A blob's bytes cannot come through exec's text stdout, so a historical image
  // is only available where the repo is: this computer.
  if (!on && file.status !== "A" && await cacheBlob(root, rev, file.from ?? file.path, before)) out.before = before;
  if (file.status !== "D") {
    if (next === null) {
      try { await cacheImage(`${root}/${file.path}`, after, on); out.after = after; } catch {}
    } else if (!on && await cacheBlob(root, next, file.path, after)) out.after = after;
  }
  return out;
}

// An image's pixel size from its header (PNG, GIF, JPEG), or null.
export async function imageSize(rel) {
  let b;
  try { b = await fs.readFile(`${appHome()}/${rel}`); } catch { return null; }
  if (b.length > 24 && b[0] === 0x89 && b[1] === 0x50) return { w: (b[16] << 24 | b[17] << 16 | b[18] << 8 | b[19]) >>> 0, h: (b[20] << 24 | b[21] << 16 | b[22] << 8 | b[23]) >>> 0 };
  if (b.length > 10 && b[0] === 0x47 && b[1] === 0x49) return { w: b[6] | b[7] << 8, h: b[8] | b[9] << 8 };
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8) {
    for (let i = 2; i + 9 < b.length;) {
      if (b[i] !== 0xff) { i++; continue; }
      const m = b[i + 1], len = b[i + 2] << 8 | b[i + 3];
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { w: b[i + 7] << 8 | b[i + 8], h: b[i + 5] << 8 | b[i + 6] };
      i += 2 + len;
    }
  }
  return null;
}

export function fit(size, maxW, maxH) {
  if (!size?.w || !size?.h) return { w: maxW, h: maxH };
  const k = Math.min(1, maxW / size.w, maxH / size.h);
  return { w: Math.max(1, Math.round(size.w * k)), h: Math.max(1, Math.round(size.h * k)) };
}
