// Project icons, ported from the paddock mod: its "Set icon…" pick, else the GitHub
// owner's avatar, else a logo in the repo. Shares paddock's cache in data/paddock-icons.
//
// Core invariant: repository reads (`git remote get-url origin`, `FIND`, remote
// `base64 < "$1"`) run on the repository machine (`{ on: machine }`), while every
// download, copy, base64 decode, conversion, magic-byte/size verification, atomic
// rename, and timestamp write runs exclusively on the UI machine.
import { exec, appHome, shared, window } from "herdr";
import * as fs from "fs/promises";

const DATA_DIR = "data/paddock-icons";
const TYPES = ["png", "jpg", "jpeg", "gif", "webp"];
const DRAWABLE_TYPES = new Set(["png", "gif", "webp"]);
const MAX_LOGO_BYTES = 2 * 1024 * 1024;
const MAX_ICON_PX = 96;
const MAX_UNRESIZED_PX = 512;
const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const B64_INDEX = Object.fromEntries([...B64].map((c, i) => [c, i]));

const safe = (s) => String(s).replace(/[^A-Za-z0-9_-]/g, "_");
const isJpeg = (type) => type === "jpg" || type === "jpeg";
const savedType = (type) => (isJpeg(type) ? "png" : type);
const psQuote = (s) => "'" + String(s).replace(/['‘’‚‛]/g, "$&$&") + "'";
const winPath = (p) => String(p).replace(/\//g, "\\");
const homeDir = () => String(appHome() ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
let tmpSeq = 0;
const uniqueTmp = (dest, suffix = "tmp") => `${dest}.${Date.now().toString(36)}-${++tmpSeq}.${suffix}`;

const hashText = (text) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(16).padStart(8, "0");
};
const hashBytes = (bytes) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) h = Math.imul(h ^ bytes[i], 0x01000193) >>> 0;
  return h.toString(16).padStart(8, "0");
};

const fileExists = (path) =>
  typeof fs.exists === "function"
    ? fs.exists(path).catch(() => false)
    : fs.readFile(path).then(() => true, () => false);

async function readFileBytes(path) {
  try {
    const bytes = await fs.readFile(path);
    return bytes && (bytes.length ?? bytes.byteLength ?? 0) > 0 ? bytes : null;
  } catch {
    return null;
  }
}

function decodeBase64(text) {
  const raw = String(text ?? "").replace(/\s+/g, "");
  if (!raw.length || raw.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(raw)) return null;
  const clean = raw.replace(/=+$/, "");
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let bits = 0, value = 0, at = 0;
  for (let i = 0; i < clean.length; i++) {
    const d = B64_INDEX[clean[i]];
    if (d === undefined) return null;
    value = (value << 6) | d;
    bits += 6;
    if (bits >= 8) { bits -= 8; out[at++] = (value >> bits) & 0xff; }
  }
  return { raw, bytes: at === out.length ? out : out.subarray(0, at) };
}

function iconType(path) {
  const name = String(path ?? "").replace(/\\/g, "/").split("/").pop();
  const dot = name.lastIndexOf(".");
  const type = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
  return TYPES.includes(type) ? type : null;
}

/**
 * Inspects leading magic bytes to verify a raster format (`png`, `jpg`, `gif`, `webp`).
 * Rejects 0-byte files, HTML/text responses, and SVGs.
 */
export function detectRasterType(bytes) {
  if (!bytes) return null;
  const len = bytes.length ?? bytes.byteLength ?? 0;
  if (len < 3) return null;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    len >= 8 &&
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
    bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  ) return "png";
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpg";
  // GIF: GIF87a / GIF89a
  if (
    len >= 6 &&
    bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61
  ) return "gif";
  // WebP: RIFF....WEBP
  if (
    len >= 12 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) return "webp";
  return null;
}

const isDrawableType = (type) => Boolean(type && DRAWABLE_TYPES.has(type));

const u16be = (b, i) => (b[i] << 8) | b[i + 1];
const u16le = (b, i) => b[i] | (b[i + 1] << 8);
const u32be = (b, i) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;

/** Parses pixel dimensions `{ w, h }` from leading raster header bytes, or `null` if unknown. */
export function rasterDimensions(bytes, type = detectRasterType(bytes)) {
  if (!bytes || !type) return null;
  const len = bytes.length ?? bytes.byteLength ?? 0;
  const sane = (w, h) => (w > 0 && h > 0 && w <= 65536 && h <= 65536 ? { w, h } : null);
  if (type === "png" && len >= 24 && bytes[12] === 0x49 && bytes[13] === 0x48 && bytes[14] === 0x44 && bytes[15] === 0x52) {
    return sane(u32be(bytes, 16), u32be(bytes, 20));
  }
  if (type === "gif" && len >= 10) {
    return sane(u16le(bytes, 6), u16le(bytes, 8));
  }
  if (type === "webp" && len >= 30) {
    const chunk = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
    if (chunk === "VP8X") {
      const w = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
      const h = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
      return sane(w, h);
    }
    if (chunk === "VP8 " && len >= 30) {
      return sane(u16le(bytes, 26) & 0x3fff, u16le(bytes, 28) & 0x3fff);
    }
    if (chunk === "VP8L" && len >= 25) {
      const bits = bytes[21] | (bytes[22] << 8) | (bytes[23] << 16) | (bytes[24] << 24);
      return sane((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
    }
  }
  if (isJpeg(type) && len >= 12) {
    let i = 2;
    while (i + 8 < len) {
      if (bytes[i] !== 0xff) break;
      while (i < len && bytes[i] === 0xff) i++;
      if (i >= len) break;
      const m = bytes[i++];
      if (m === 0xd8 || m === 0xd9 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) continue;
      if (i + 1 >= len) break;
      const segLen = u16be(bytes, i);
      if (segLen < 2 || i + segLen > len) break;
      if (
        (m >= 0xc0 && m <= 0xc3) || (m >= 0xc5 && m <= 0xc7) ||
        (m >= 0xc9 && m <= 0xcb) || (m >= 0xcd && m <= 0xcf)
      ) {
        if (i + 7 <= len) return sane(u16be(bytes, i + 5), u16be(bytes, i + 3));
      }
      i += segLen;
    }
  }
  return null;
}

function needsNormalizeToPng(actual, bytes) {
  if (isJpeg(actual) || actual === "gif") return true;
  const dims = rasterDimensions(bytes, actual);
  return Boolean(dims && (dims.w > MAX_ICON_PX || dims.h > MAX_ICON_PX));
}

// The icon picked in paddock for the project at `root`, if any.
export function pickedIcon(machine, root) {
  const m = machine ?? "";
  const project = (shared("paddock.projects")?.[m]?.list ?? []).find((p) => p.root === root);
  return project ? ((shared("paddock.icons") ?? {})[`${m}:${project.id}`] ?? null) : null;
}

const uiPlatform = () => window()?.platform ?? "linux";

async function runUi(cmd, args) {
  const r = await exec(cmd, args);
  if (r.code !== 0) throw new Error((r.stderr || r.stdout || `${cmd} exited ${r.code}`).trim());
  return r;
}

async function runPowershell(script) {
  return runUi("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; ${script}`]);
}

async function downloadToTemp(url, tmp) {
  const platform = uiPlatform();
  if (platform === "windows") {
    // Prefer Windows' built-in curl.exe (fast, native Schannel TLS 1.2/1.3, matches prior reliable path),
    // falling back to PowerShell Invoke-WebRequest if curl.exe is unavailable or fails.
    try {
      await runUi("curl.exe", ["-fsSL", "--max-time", "10", "-o", winPath(tmp), "--", url]);
      return;
    } catch {}
    await runPowershell(
      `[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12; ` +
      `Invoke-WebRequest -UseBasicParsing -TimeoutSec 10 -Uri ${psQuote(url)} -OutFile ${psQuote(winPath(tmp))}`,
    );
    return;
  }
  const curl = platform === "macos" ? "/usr/bin/curl" : "curl";
  await runUi(curl, ["-fsSL", "--max-time", "10", "-o", tmp, "--", url]);
}

async function copyLocalToTemp(src, tmp) {
  const platform = uiPlatform();
  if (platform === "windows") {
    await runPowershell(`[IO.File]::Copy(${psQuote(winPath(src))}, ${psQuote(winPath(tmp))}, $true)`);
    return;
  }
  const cp = platform === "macos" ? "/bin/cp" : "cp";
  await runUi(cp, ["--", src, tmp]);
}

async function decodeBase64ToTemp(cleanB64, tmp) {
  const platform = uiPlatform();
  const b64Path = `${tmp}.b64`;
  try {
    if (platform === "windows") {
      const wTmp = psQuote(winPath(tmp));
      if (cleanB64.length > 16_000) {
        await fs.writeFile(b64Path, cleanB64);
        const written = await fs.readFile(b64Path, "utf8").catch(() => "");
        if (written.length !== cleanB64.length) throw new Error("base64 staging write failed");
        await runPowershell(`[IO.File]::WriteAllBytes(${wTmp}, [Convert]::FromBase64String([IO.File]::ReadAllText(${psQuote(winPath(b64Path))})))`);
      } else {
        await runPowershell(`[IO.File]::WriteAllBytes(${wTmp}, [Convert]::FromBase64String(${psQuote(cleanB64)}))`);
      }
      return;
    }
    const base64Cmd = platform === "macos" ? "/usr/bin/base64 -D" : "base64 -d";
    if (cleanB64.length > 60_000) {
      await fs.writeFile(b64Path, cleanB64);
      const written = await fs.readFile(b64Path, "utf8").catch(() => "");
      if (written.length !== cleanB64.length) throw new Error("base64 staging write failed");
      await runUi("sh", ["-c", `${base64Cmd} < "$1" > "$2"`, "sh", b64Path, tmp]);
    } else {
      await runUi("sh", ["-c", `printf "%s" "$1" | ${base64Cmd} > "$2"`, "sh", cleanB64, tmp]);
    }
  } finally {
    await fs.unlink(b64Path).catch(() => {});
  }
}

async function convertAndResizeToPng(src, tmp, actual, dims = null) {
  const platform = uiPlatform();
  const oversized = Boolean(dims && (dims.w > MAX_ICON_PX || dims.h > MAX_ICON_PX));
  if (platform === "windows") {
    // .NET Framework System.Drawing supports PNG, JPEG, and GIF (extracting static frame 0)
    // but not WebP; downscale to <= 96x96 so GPUI never decodes multi-MB RGBA textures.
    if (actual !== "webp") {
      await runPowershell(
        `Add-Type -AssemblyName System.Drawing; ` +
        `$img=[System.Drawing.Image]::FromFile(${psQuote(winPath(src))}); ` +
        `try { ` +
        `$w=$img.Width; $h=$img.Height; ` +
        `if ($w -gt ${MAX_ICON_PX} -or $h -gt ${MAX_ICON_PX}) { ` +
        `$s=[Math]::Min(${MAX_ICON_PX}.0/$w, ${MAX_ICON_PX}.0/$h); ` +
        `$nw=[Math]::Max(1,[int][Math]::Round($w*$s)); $nh=[Math]::Max(1,[int][Math]::Round($h*$s)); ` +
        `} else { $nw=$w; $nh=$h } ` +
        `$bmp=New-Object System.Drawing.Bitmap $nw, $nh; ` +
        `try { ` +
        `$g=[System.Drawing.Graphics]::FromImage($bmp); ` +
        `try { ` +
        `$g.InterpolationMode=[System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic; ` +
        `$g.SmoothingMode=[System.Drawing.Drawing2D.SmoothingMode]::HighQuality; ` +
        `$g.PixelOffsetMode=[System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality; ` +
        `$g.DrawImage($img, 0, 0, $nw, $nh); ` +
        `} finally { $g.Dispose() } ` +
        `$bmp.Save(${psQuote(winPath(tmp))}, [System.Drawing.Imaging.ImageFormat]::Png); ` +
        `} finally { $bmp.Dispose() } ` +
        `} finally { $img.Dispose() }`,
      );
      return;
    }
  }
  if (platform === "macos") {
    const args = oversized
      ? ["-Z", String(MAX_ICON_PX), "-s", "format", "png", src, "--out", tmp]
      : ["-s", "format", "png", src, "--out", tmp];
    await runUi("/usr/bin/sips", args);
    return;
  }
  const attempts = [
    ["magick", [`${src}[0]`, "-resize", `${MAX_ICON_PX}x${MAX_ICON_PX}>`, `png:${tmp}`]],
    ["convert", [`${src}[0]`, "-resize", `${MAX_ICON_PX}x${MAX_ICON_PX}>`, `png:${tmp}`]],
    ["ffmpeg", ["-y", "-v", "error", "-i", src, "-frames:v", "1", "-vf", `scale='min(${MAX_ICON_PX},iw)':'min(${MAX_ICON_PX},ih)':force_original_aspect_ratio=decrease`, "-f", "image2", "-c:v", "png", tmp]],
    ["python3", ["-c", `import sys; from PIL import Image; im=Image.open(sys.argv[1]); im.thumbnail((${MAX_ICON_PX},${MAX_ICON_PX})); im.save(sys.argv[2], format="PNG")`, src, tmp]],
  ];
  let lastErr = null;
  for (const [cmd, args] of attempts) {
    try {
      await runUi(cmd, args);
      return;
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr ?? new Error("no image converter available");
}

async function verifyTempFile(tmp, expectedBytes = null, requiredType = null) {
  const platform = uiPlatform();
  if (platform === "windows") {
    const wTmp = psQuote(winPath(tmp));
    const r = await runPowershell(`(Get-Item -LiteralPath ${wTmp}).Length`);
    const size = Number(r.stdout.trim());
    if (!Number.isFinite(size) || size <= 0) throw new Error("icon temp file was empty");
    if (expectedBytes !== null && size !== expectedBytes) throw new Error("icon temp file size mismatch");
  } else {
    const statBin = platform === "macos" ? "/usr/bin/stat" : "stat";
    const statArgs = platform === "macos" ? ["-f%z", tmp] : ["-c%s", "--", tmp];
    const r = await runUi(statBin, statArgs);
    const size = Number(r.stdout.trim());
    if (!Number.isFinite(size) || size <= 0) throw new Error("icon temp file was empty");
    if (expectedBytes !== null && size !== expectedBytes) throw new Error("icon temp file size mismatch");
  }
  const bytes = await readFileBytes(tmp);
  const len = bytes?.length ?? bytes?.byteLength ?? 0;
  if (!len || (expectedBytes !== null && len !== expectedBytes)) throw new Error("icon temp file unreadable or short");
  const kind = detectRasterType(bytes);
  if (!isDrawableType(kind)) throw new Error("icon file is not a supported drawable raster");
  if (requiredType && kind !== requiredType) throw new Error(`expected ${requiredType}, got ${kind}`);
  return kind;
}

async function atomicPublishTemp(tmp, dest) {
  const platform = uiPlatform();
  if (platform === "windows") {
    const wTmp = psQuote(winPath(tmp));
    const wDest = psQuote(winPath(dest));
    await runPowershell(
      `if ([IO.File]::Exists(${wDest})) { ` +
      `try { [IO.File]::Replace(${wTmp}, ${wDest}, $null) } ` +
      `catch { [IO.File]::Copy(${wTmp}, ${wDest}, $true); [IO.File]::Delete(${wTmp}) } ` +
      `} else { [IO.File]::Move(${wTmp}, ${wDest}) }`,
    );
    return;
  }
  const mv = platform === "macos" ? "/bin/mv" : "mv";
  await runUi(mv, ["-f", "--", tmp, dest]);
}

async function verifyAndPublish(tmp, dest, expectedBytes = null, requiredType = null) {
  await verifyTempFile(tmp, expectedBytes, requiredType);
  await atomicPublishTemp(tmp, dest);
}

const GITHUB_OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const AVATAR_EXTS = ["png", "jpg", "jpeg", "gif", "webp", "svg"];
const inFlightAvatars = new Map(); // `${home}\0${name}` -> Promise<string|null>

async function githubAvatar(root, machine) {
  const r = await exec("git", ["-C", root, "remote", "get-url", "origin"], machine ? { on: machine } : {});
  const rawOwner = r.code === 0 ? /github\.com[:/]+([^/]+)\//i.exec(r.stdout.trim())?.[1] : null;
  const owner = rawOwner && GITHUB_OWNER_RE.test(rawOwner) ? rawOwner : null;
  if (!owner) return null;
  const home = homeDir();
  const dir = `${home}/${DATA_DIR}/github`;
  const name = safe(owner);
  const flightKey = `${home}\0${name}`;
  const active = inFlightAvatars.get(flightKey);
  if (active) return active;

  const task = (async () => {
    const existing = await fs.readdir(dir).catch(() => []);
    const tsRaw = await fs.readFile(`${dir}/${name}.ts`, "utf8").catch(() => null);
    const ts = Number(tsRaw);
    for (const ext of AVATAR_EXTS) {
      const file = `${name}.${ext}`;
      if (!existing.includes(file)) continue;
      const type = iconType(file);
      const bytes = await readFileBytes(`${dir}/${file}`);
      const actual = detectRasterType(bytes);
      // Any empty, corrupt, SVG, or unconverted JPEG file is unlinked and rebuilt.
      // Only exact `${name}.${ext}` cache files are touched; sibling .tmp/.b64 files are never unlinked.
      if (!type || isJpeg(type) || !isDrawableType(actual)) {
        await fs.unlink(`${dir}/${file}`).catch(() => {});
        continue;
      }
      if (ts && Date.now() - ts < 86400000) return `${DATA_DIR}/github/${file}`;
    }
    await fs.mkdir(dir, { recursive: true });
    const dlTmp = uniqueTmp(`${dir}/${name}.download`);
    let stageTmp = null;
    try {
      // Download runs exclusively on the UI machine; repository machine only supplied `owner`.
      await downloadToTemp(`https://github.com/${owner}.png?size=96`, dlTmp);
      const dlBytes = await readFileBytes(dlTmp);
      if (!dlBytes || dlBytes.length > MAX_LOGO_BYTES) throw new Error("avatar download empty or oversized");
      const actual = detectRasterType(dlBytes);
      if (!actual) throw new Error("avatar download was not a valid raster image");

      const dims = rasterDimensions(dlBytes, actual);
      const shouldConvert = needsNormalizeToPng(actual, dlBytes);
      let outType = shouldConvert ? "png" : savedType(actual);
      let rel = `${DATA_DIR}/github/${name}.${outType}`;
      let dest = `${home}/${rel}`;

      if (shouldConvert) {
        stageTmp = uniqueTmp(dest);
        try {
          await convertAndResizeToPng(dlTmp, stageTmp, actual, dims);
          await verifyAndPublish(stageTmp, dest, null, "png");
        } catch (e) {
          if (isJpeg(actual) || actual === "gif" || !dims || dims.w > MAX_UNRESIZED_PX || dims.h > MAX_UNRESIZED_PX) throw e;
          outType = actual;
          rel = `${DATA_DIR}/github/${name}.${outType}`;
          dest = `${home}/${rel}`;
          await verifyAndPublish(dlTmp, dest, dlBytes.length, actual);
        }
      } else {
        await verifyAndPublish(dlTmp, dest, dlBytes.length, actual);
      }

      // Only unlink alternate extensions and write .ts after atomic publish succeeds.
      await Promise.all(
        AVATAR_EXTS
          .filter((ext) => ext !== outType)
          .map((ext) => fs.unlink(`${dir}/${name}.${ext}`).catch(() => {})),
      );
      await fs.writeFile(`${dir}/${name}.ts`, String(Date.now())).catch(() => {});
      return rel;
    } finally {
      await fs.unlink(dlTmp).catch(() => {});
      if (stageTmp) await fs.unlink(stageTmp).catch(() => {});
    }
  })();

  inFlightAvatars.set(flightKey, task);
  try {
    return await task;
  } finally {
    if (inFlightAvatars.get(flightKey) === task) inFlightAvatars.delete(flightKey);
  }
}

const CANDIDATES = [
  ".github/logo.png", "logo.png", "icon.png",
  "assets/logo.png", "assets/icon.png",
  "app/icon.png", "src/app/icon.png",
  "public/logo.png", "public/icon.png",
  "public/favicon.png", "public/apple-touch-icon.png",
  "static/favicon.png", "docs/logo.png",
  "build/icon.png", "resources/icon.png", "favicon.png",
  ".github/logo.jpg", "logo.jpg", "assets/logo.jpg", "public/logo.jpg",
  ".github/logo.gif", "logo.gif", "assets/logo.gif", "public/logo.gif",
  ".github/logo.webp", "logo.webp", "assets/logo.webp", "public/logo.webp",
];
// Rasters only. An SVG can be a logo, but it can also be a toolbar glyph or an icon
// set's template: one with no `fill` of its own paints black on the dark sidebar and
// reads as no icon at all, and `image()` has no way to report that it drew nothing.
// A raster we copied ourselves either has pixels or was never picked, so the letter
// tile is the only remaining fallback.
const RASTER = "\\.(png|jpe?g|gif|webp)$";
// The repo's own logo: the candidate list above, then the shallowest match for a
// logo-shaped name. Depth 3 is the deepest a real logo sits (`static/img/logo.png`);
// past it the match is an icon library, a template set or another mod's glyphs, which
// is how a template `skills/…/templates/icons/icon.svg` became a blank tile.
// Exported so a test can run it in a throwaway repository.
export const FIND = `cd -- "$1" 2>/dev/null || exit 0
pick() { printf '%s\\n' "$1"; cksum < "$1" | cut -d' ' -f1; exit 0; }
for f in ${CANDIDATES.join(" ")}; do [ -f "$f" ] && pick "$f"; done
f=$(git ls-files 2>/dev/null | grep -v node_modules | grep -iE '(^|/)(logo|icon|favicon|app-icon|apple-touch-icon|logomark)${RASTER}' | grep -viE '(^|/)(icons?|icon-sets?|templates?|fixtures?|__fixtures__|vendor|node_modules|third_party)(/|$)' | awk -F/ 'NF<=3 {print NF"\\t"$0}' | sort -n | head -1 | cut -f2-)
[ -n "$f" ] && [ -f "$f" ] && pick "$f"; true`;

const WIN_LOGO_RE = /(^|\/)(logo|icon|favicon|app-icon|apple-touch-icon|logomark)\.(png|jpe?g|gif|webp)$/i;
const WIN_EXCLUDE_RE = /(^|\/)(icons?|icon-sets?|templates?|fixtures?|__fixtures__|vendor|node_modules|third_party)(\/|$)/i;

async function findLocalWindowsIcon(root) {
  const tryRel = async (rel) => {
    const full = `${root}/${rel}`;
    if (!(await fileExists(full))) return null;
    const bytes = await readFileBytes(full);
    if (!bytes || bytes.length > MAX_LOGO_BYTES || !detectRasterType(bytes)) return null;
    return { file: rel, sum: `${bytes.length}-${hashBytes(bytes)}` };
  };
  for (const rel of CANDIDATES) {
    const hit = await tryRel(rel);
    if (hit) return hit;
  }
  const ls = await exec("git", ["-C", root, "ls-files"]).catch(() => null);
  if (ls?.code === 0 && ls.stdout) {
    const matches = ls.stdout
      .split(/\r?\n/)
      .filter((p) => p && !p.includes("node_modules") && WIN_LOGO_RE.test(p) && !WIN_EXCLUDE_RE.test(p))
      .map((p) => ({ p, depth: p.split("/").length }))
      .filter(({ depth }) => depth <= 3)
      .sort((a, b) => a.depth - b.depth);
    for (const { p } of matches) {
      const hit = await tryRel(p);
      if (hit) return hit;
    }
  }
  return null;
}

const REMOTE_B64_CMD =
  'sz=$(wc -c < "$1" 2>/dev/null | tr -d "[:space:]"); [ -n "$sz" ] || exit 2; [ "$sz" -le 2097152 ] || exit 3; base64 < "$1"';

async function repoFileIcon(root, machine) {
  let file = null, sum = null;
  if (!machine && uiPlatform() === "windows") {
    const hit = await findLocalWindowsIcon(root);
    if (hit) { file = hit.file; sum = hit.sum; }
  } else {
    const r = await exec("sh", ["-c", FIND, "sh", root], machine ? { on: machine } : {});
    if (r.code !== 0) throw new Error((r.stderr || r.stdout || `repo icon search exited ${r.code}`).trim());
    [file, sum] = r.stdout.trim().split("\n");
  }
  if (!file || !sum || !iconType(file)) return null;
  const repoDir = `${homeDir()}/${DATA_DIR}/repo`;
  await fs.mkdir(repoDir, { recursive: true });

  const hintType = iconType(file);
  const src = `${root}/${file}`;
  const baseKey = `${safe(machine ?? "local")}-${hashText(root)}-${safe(sum)}`;

  // Reuse an existing cached file (across all drawable extensions in case content type
  // differed from filename extension) only after verifying nonzero size, magic bytes,
  // and that it is not an oversized (> 96px) or animated GIF asset from an older cache.
  const hintRel = `${DATA_DIR}/repo/${baseKey}.${savedType(hintType)}`;
  const checkExts = [savedType(hintType), ...[...DRAWABLE_TYPES].filter((e) => e !== savedType(hintType))];
  for (const ext of checkExts) {
    const rel = `${DATA_DIR}/repo/${baseKey}.${ext}`;
    const dest = `${homeDir()}/${rel}`;
    if (!(await fileExists(dest))) continue;
    const existingBytes = await readFileBytes(dest);
    const existingKind = detectRasterType(existingBytes);
    const existingDims = rasterDimensions(existingBytes, existingKind);
    const tooLarge = Boolean(existingDims && (existingDims.w > MAX_ICON_PX || existingDims.h > MAX_ICON_PX));
    if (existingBytes && isDrawableType(existingKind) && existingKind !== "gif" && !tooLarge) return rel;
    await fs.unlink(dest).catch(() => {});
  }

  let rawTmp = uniqueTmp(`${repoDir}/${baseKey}`, "raw");
  let convTmp = null;
  try {
    let expectedBytes = null;
    if (!machine) {
      await copyLocalToTemp(src, rawTmp);
    } else {
      const b = await exec("sh", ["-c", REMOTE_B64_CMD, "sh", src], { on: machine });
      if (b.code === 3) return null; // Oversized (> 2 MiB) logo — clean miss without streaming.
      if (b.code !== 0) throw new Error((b.stderr || b.stdout || "remote logo read failed").trim());
      const decoded = decodeBase64(b.stdout);
      if (!decoded) throw new Error("remote logo base64 truncated or invalid");
      if (!decoded.bytes.length || decoded.bytes.length > MAX_LOGO_BYTES) return null;
      if (!detectRasterType(decoded.bytes)) return null;
      expectedBytes = decoded.bytes.length;
      await decodeBase64ToTemp(decoded.raw, rawTmp);
    }

    const rawBytes = await readFileBytes(rawTmp);
    if (!rawBytes || rawBytes.length > MAX_LOGO_BYTES) {
      if (expectedBytes !== null) throw new Error("decoded logo file was empty");
      return null;
    }
    if (expectedBytes !== null && rawBytes.length !== expectedBytes) throw new Error("decoded logo file size mismatch");
    const actual = detectRasterType(rawBytes);
    if (!actual) return null;

    const dims = rasterDimensions(rawBytes, actual);
    const shouldConvert = needsNormalizeToPng(actual, rawBytes);
    let outType = shouldConvert ? "png" : savedType(actual);
    let rel = `${DATA_DIR}/repo/${baseKey}.${outType}`;
    let dest = `${homeDir()}/${rel}`;

    if (rel !== hintRel && (await fileExists(dest))) {
      const existingBytes = await readFileBytes(dest);
      const existingKind = detectRasterType(existingBytes);
      const existingDims = rasterDimensions(existingBytes, existingKind);
      const tooLarge = Boolean(existingDims && (existingDims.w > MAX_ICON_PX || existingDims.h > MAX_ICON_PX));
      if (existingBytes && isDrawableType(existingKind) && existingKind !== "gif" && !tooLarge) return rel;
      await fs.unlink(dest).catch(() => {});
    }

    if (shouldConvert) {
      convTmp = uniqueTmp(dest);
      try {
        await convertAndResizeToPng(rawTmp, convTmp, actual, dims);
        await verifyAndPublish(convTmp, dest, null, "png");
      } catch (e) {
        if (isJpeg(actual) || actual === "gif" || !dims || dims.w > MAX_UNRESIZED_PX || dims.h > MAX_UNRESIZED_PX) throw e;
        outType = actual;
        rel = `${DATA_DIR}/repo/${baseKey}.${outType}`;
        dest = `${homeDir()}/${rel}`;
        await verifyAndPublish(rawTmp, dest, rawBytes.length, actual);
      }
    } else {
      await verifyAndPublish(rawTmp, dest, rawBytes.length, actual);
    }
    return rel;
  } finally {
    await fs.unlink(rawTmp).catch(() => {});
    if (convTmp) await fs.unlink(convTmp).catch(() => {});
  }
}

// A repo's default icon, as a path relative to the app folder, or null on clean miss.
// Throws on transient errors (network, short write, rename, conversion, unreachable host)
// so callers can retry sooner than the clean-miss cadence.
export async function findRepoIcon(root, machine) {
  let avatarError = null;
  try {
    const avatar = await githubAvatar(root, machine);
    if (avatar) return avatar;
  } catch (e) {
    avatarError = e;
  }
  const logo = await repoFileIcon(root, machine);
  if (logo) return logo;
  if (avatarError) throw avatarError;
  return null;
}

/** Whether an icon `findRepoIcon` or `pickedIcon` named can actually be drawn: a file
 *  that is there, has nonzero bytes, and carries a supported drawable raster signature. */
export async function iconOnDisk(rel) {
  if (!rel || typeof rel !== "string") return false;
  if (/^data:/i.test(rel)) return true;
  const bytes = await readFileBytes(`${homeDir()}/${rel}`);
  return isDrawableType(detectRasterType(bytes));
}
