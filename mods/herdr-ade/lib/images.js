import { appHome, exec, window } from "herdr";
import * as fs from "fs/promises";
import { localWindows, powershell } from "./powershell.js";
import { readBytes, decodeBase64 } from "./remoteFs.js";

export const isImage = (path) => /\.(png|jpe?g|gif|webp|svg|bmp|ico|avif|tiff?)$/i.test(path);
export const isSvg = (path) => /\.svg$/i.test(path);
// Herdr's GPUI image() build renders PNG, GIF, WebP, and SVG natively; JPEG/BMP/ICO/TIFF/AVIF
// need transcoding to PNG in the local cache so image() can draw them.
const NATIVE_DRAWABLE = /\.(png|gif|webp|svg)$/i;
// Store cached images under appHome/data/ (never a dot-directory inside mods/):
// GPUI's asset loader resolves data/* reliably and writes outside mods/ never trigger mod reloads.
export const IMAGE_CACHE = "data/herdr-ade-cache";
const MAX_REMOTE_BLOB_BYTES = 5 * 1024 * 1024;

export const normalizedAppHome = () => String(appHome() ?? "").replace(/\\/g, "/").replace(/\/+$/, "");

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

async function prepare(rel) {
  const abs = `${normalizedAppHome()}/${rel}`;
  await fs.mkdir(abs.slice(0, abs.lastIndexOf("/")), { recursive: true });
  return abs;
}

export async function cacheImage(path, rel, on = null) {
  const abs = await prepare(rel);
  if (on) {
    // Another machine: Herdr has no binary read, so base64 over exec and decode here.
    const bytes = await readBytes(path, on);
    if (!bytes || !bytes.length) throw new Error("could not read the image from that machine");
    await fs.writeFile(abs, bytes);
    return bytes.length;
  }
  const bytes = await fs.readFile(path).catch(() => null);
  if (bytes !== null) {
    await fs.writeFile(abs, bytes);
    return bytes.length;
  }
  // The mod's JS filesystem may not be able to read a checkout outside home.
  if (localWindows()) await powershell("param($src, $dst) [IO.File]::Copy($src, $dst, $true)", [path.replace(/\//g, "\\"), abs.replace(/\//g, "\\")]);
  else {
    const r = await exec("cp", ["--", path, abs]);
    if (r.code !== 0) throw new Error(r.stderr.trim() || `copy exited with ${r.code}`);
  }
  const copied = await fs.readFile(abs).catch(() => null);
  return copied?.length ?? null;
}

// Converts non-native cached raster images (JPEG, BMP, ICO, TIFF, AVIF) to PNG
// so GPUI image() can draw them. Returns the relative path to draw.
export async function ensureDrawable(rel) {
  if (!rel || NATIVE_DRAWABLE.test(rel)) return rel;
  const pngRel = rel.replace(/\.[^.]+$/, ".png");
  const home = normalizedAppHome();
  const src = `${home}/${rel}`, dst = `${home}/${pngRel}`;
  try {
    if (localWindows()) {
      const winSrc = src.replace(/\//g, "\\"), winDst = dst.replace(/\//g, "\\");
      await powershell(`param($src, $dst)
        Add-Type -AssemblyName System.Drawing
        try {
          $img = [System.Drawing.Image]::FromFile($src)
          try { $img.Save($dst, [System.Drawing.Imaging.ImageFormat]::Png) } finally { $img.Dispose() }
        } catch {
          $ico = [System.Drawing.Icon]::new($src)
          try {
            $bmp = $ico.ToBitmap()
            try { $bmp.Save($dst, [System.Drawing.Imaging.ImageFormat]::Png) } finally { $bmp.Dispose() }
          } finally { $ico.Dispose() }
        }`, [winSrc, winDst]);
    } else if (window()?.platform === "macos") {
      const r = await exec("sips", ["-s", "format", "png", src, "--out", dst]);
      if (r.code !== 0) return rel;
    } else {
      const script = 'if command -v convert >/dev/null 2>&1; then convert "$1" "png:$2"; elif command -v ffmpeg >/dev/null 2>&1; then ffmpeg -y -v error -i "$1" "$2"; elif command -v python3 >/dev/null 2>&1; then python3 -c "import sys; from PIL import Image; Image.open(sys.argv[1]).save(sys.argv[2], format=\\"PNG\\")" "$1" "$2"; else exit 1; fi';
      const r = await exec("sh", ["-c", script, "herdr-ade", src, dst]);
      if (r.code !== 0) return rel;
    }
    const out = await fs.readFile(dst).catch(() => null);
    if (out && out.length > 0) {
      await fs.unlink(src).catch(() => {});
      return pngRel;
    }
  } catch {}
  await fs.unlink(dst).catch(() => {});
  return rel;
}

async function cacheBlob(root, rev, path, rel, on = null) {
  const abs = await prepare(rel);
  try {
    if (on) {
      // Remote machine: base64-encode the git blob so binary bytes cross exec's text stdout safely.
      const r = await exec("sh", ["-c", 'git cat-file blob "$1:$2" | base64', "herdr-ade", rev, path], { cwd: root, on, timeout: 60_000 });
      if (r.code !== 0 || !r.stdout.trim()) return false;
      const bytes = decodeBase64(r.stdout);
      if (!bytes.length || bytes.length > MAX_REMOTE_BLOB_BYTES) return false;
      await fs.writeFile(abs, bytes);
      return true;
    }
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
  const ext = file.path.split(".").pop().toLowerCase();
  const before = `${IMAGE_CACHE}/diff/${id}-a.${ext}`, after = `${IMAGE_CACHE}/diff/${id}-b.${ext}`;
  const out = {};
  if (file.status !== "A" && await cacheBlob(root, rev, file.from ?? file.path, before, on)) out.before = await ensureDrawable(before);
  if (file.status !== "D") {
    if (next === null) {
      try { await cacheImage(`${root}/${file.path}`, after, on); out.after = await ensureDrawable(after); } catch {}
    } else if (await cacheBlob(root, next, file.path, after, on)) out.after = await ensureDrawable(after);
  }
  return out;
}

const u16le = (b, i) => b[i] | (b[i + 1] << 8);
const u16be = (b, i) => (b[i] << 8) | b[i + 1];
const u32be = (b, i) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
const i32le = (b, i) => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24);
const ascii = (b, i, n) => String.fromCharCode(...b.slice(i, i + n));

function svgSize(text) {
  const tag = /<svg\b[^>]*>/i.exec(text)?.[0];
  if (!tag) return null;
  const num = (attr) => {
    const m = new RegExp(`\\b${attr}\\s*=\\s*["']\\s*([0-9]+(?:\\.[0-9]+)?)(?:px)?\\s*["']`, "i").exec(tag);
    return m ? Number(m[1]) : null;
  };
  const w = num("width"), h = num("height");
  if (w > 0 && h > 0) return { w: Math.round(w), h: Math.round(h) };
  const vb = /\bviewBox\s*=\s*["']\s*[-0-9.]+[\s,]+[-0-9.]+[\s,]+([0-9.]+)[\s,]+([0-9.]+)\s*["']/i.exec(tag);
  if (vb) {
    const vw = Number(vb[1]), vh = Number(vb[2]);
    if (vw > 0 && vh > 0) return { w: Math.round(vw), h: Math.round(vh) };
  }
  return null;
}

// An image's pixel dimensions from its header (PNG, GIF, JPEG, WebP, BMP, ICO, SVG), or null.
export function parseImageSize(b, ext = "") {
  if (!b || !b.length) return null;
  // PNG
  if (b.length > 24 && b[0] === 0x89 && b[1] === 0x50) {
    return { w: u32be(b, 16), h: u32be(b, 20) };
  }
  // GIF
  if (b.length > 10 && ascii(b, 0, 4) === "GIF8") {
    return { w: u16le(b, 6), h: u16le(b, 8) };
  }
  // JPEG
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8) {
    for (let i = 2; i + 9 < b.length;) {
      if (b[i] !== 0xff) { i++; continue; }
      const m = b[i + 1], len = u16be(b, i + 2);
      if (len < 2) break;
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
        return { w: u16be(b, i + 7), h: u16be(b, i + 5) };
      }
      i += 2 + len;
    }
  }
  // WebP (VP8, VP8L, VP8X)
  if (b.length >= 30 && ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 4) === "WEBP") {
    const chunk = ascii(b, 12, 4);
    if (chunk === "VP8 " && b[23] === 0x9d && b[24] === 0x01 && b[25] === 0x2a) {
      return { w: u16le(b, 26) & 0x3fff, h: u16le(b, 28) & 0x3fff };
    }
    if (chunk === "VP8L" && b[20] === 0x2f) {
      const bits = b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24);
      return { w: (bits & 0x3fff) + 1, h: ((bits >> 14) & 0x3fff) + 1 };
    }
    if (chunk === "VP8X") {
      const w = 1 + (b[24] | (b[25] << 8) | (b[26] << 16));
      const h = 1 + (b[27] | (b[28] << 8) | (b[29] << 16));
      return { w, h };
    }
  }
  // BMP
  if (b.length >= 26 && b[0] === 0x42 && b[1] === 0x4d) {
    const w = i32le(b, 18), h = Math.abs(i32le(b, 22));
    if (w > 0 && h > 0) return { w, h };
  }
  // ICO (pick largest entry)
  if (b.length >= 22 && b[0] === 0 && b[1] === 0 && b[2] === 1 && b[3] === 0) {
    const count = u16le(b, 4);
    let best = null;
    for (let i = 0; i < count && 6 + i * 16 + 16 <= b.length; i++) {
      const off = 6 + i * 16;
      const w = b[off] || 256, h = b[off + 1] || 256;
      if (!best || w * h > best.w * best.h) best = { w, h };
    }
    if (best) return best;
  }
  // SVG (XML text)
  if (ext.toLowerCase() === "svg" || b[0] === 0x3c || b[0] === 0xef) {
    const head = ascii(b, 0, Math.min(b.length, 4096));
    if (/<svg\b/i.test(head)) return svgSize(head);
  }
  return null;
}

export async function imageSize(rel) {
  let b;
  try { b = await fs.readFile(`${normalizedAppHome()}/${rel}`); } catch { return null; }
  const ext = rel.includes(".") ? rel.split(".").pop() : "";
  return parseImageSize(b, ext);
}

let pruneTask = null;

export async function pruneImageCache(maxFiles = 40, { keep = null } = {}) {
  const run = async () => {
    const pruned = [];
    for (const sub of ["view", "diff", "mermaid"]) {
      const dir = `${normalizedAppHome()}/${IMAGE_CACHE}/${sub}`;
      try {
        const names = await fs.readdir(dir);
        if (names.length <= maxFiles) continue;
        // Evaluate `keep` AFTER readdir and only ever consider the oldest `excess` entries,
        // so protected older entries can never shift eviction onto brand-new files at the tail.
        const protectedSet = typeof keep === "function" ? keep() : keep;
        const drop = [...names]
          .sort()
          .slice(0, names.length - maxFiles)
          .filter((name) => !protectedSet?.has(`${IMAGE_CACHE}/${sub}/${name}`));
        await Promise.all(drop.map(async (name) => {
          await fs.unlink(`${dir}/${name}`).catch(() => {});
          pruned.push(`${IMAGE_CACHE}/${sub}/${name}`);
        }));
      } catch {}
    }
    return pruned;
  };
  const next = pruneTask ? pruneTask.then(run, run) : run();
  pruneTask = next.finally(() => { if (pruneTask === next) pruneTask = null; });
  return next;
}

export function fit(size, maxW, maxH) {
  if (!size?.w || !size?.h) return { w: maxW, h: maxH };
  const k = Math.min(1, maxW / size.w, maxH / size.h);
  return { w: Math.max(1, Math.round(size.w * k)), h: Math.max(1, Math.round(size.h * k)) };
}
