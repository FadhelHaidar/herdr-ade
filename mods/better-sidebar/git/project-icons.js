// Project icons, ported from the paddock mod: its "Set icon…" pick, else the GitHub
// owner's avatar, else a logo in the repo. Shares paddock's cache in data/paddock-icons.
import { exec, appHome, shared, window } from "herdr";
import * as fs from "fs/promises";

const fileExists = (path) =>
  typeof fs.exists === "function"
    ? fs.exists(path).catch(() => false)
    : fs.readFile(path).then(() => true, () => false);

const DATA_DIR = "data/paddock-icons";
const TYPES = ["png", "jpg", "jpeg", "gif", "webp", "svg"];
const TYPE_OF = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/svg+xml": "svg",
};
const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const B64_INDEX = Object.fromEntries([...B64].map((c, i) => [c, i]));

const safe = (s) => String(s).replace(/[^A-Za-z0-9_-]/g, "_");
const isJpeg = (type) => type === "jpg" || type === "jpeg";
const savedType = (type) => (isJpeg(type) ? "png" : type);
const psQuote = (s) => "'" + String(s).replace(/['‘’‚‛]/g, "$&$&") + "'";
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
  return at === out.length ? out : out.subarray(0, at);
}

function iconType(path) {
  const name = String(path ?? "").replace(/\\/g, "/").split("/").pop();
  const dot = name.lastIndexOf(".");
  const type = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
  return TYPES.includes(type) ? type : null;
}

// The icon picked in paddock for the project at `root`, if any.
export function pickedIcon(machine, root) {
  const m = machine ?? "";
  const project = (shared("paddock.projects")?.[m]?.list ?? []).find((p) => p.root === root);
  return project ? ((shared("paddock.icons") ?? {})[`${m}:${project.id}`] ?? null) : null;
}

// image() draws no JPEG in this build, so those become PNGs.
//
// Every copy is checked on disk afterwards. The mod runtime's own `fs.writeFile` can
// accept a byte array and leave an empty file behind, which succeeds as far as the
// caller can tell, and `image()` then draws nothing: a blank 18 px tile with nothing
// to explain it. A copy that cannot be proven is a miss, so the letter tile draws.
async function bytesAt(path) {
  try {
    const bytes = await fs.readFile(path);
    return bytes?.length ?? bytes?.byteLength ?? 0;
  } catch {
    return 0;
  }
}

// A file copy through the shell, which moves bytes as bytes.
async function shellCopy(src, dest) {
  if (window()?.platform === "windows") {
    const cmd = `$ErrorActionPreference='Stop'; [IO.File]::Copy(${psQuote(src.replace(/\//g, "\\"))}, ${psQuote(dest.replace(/\//g, "\\"))}, $true)`;
    const r = await exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", cmd]).catch(() => ({ code: 1 }));
    if (r.code === 0) return null;
  }
  const r = await exec("cp", ["--", src, dest]).catch(() => ({ code: 1 }));
  return r.code === 0 ? null : (r.stderr || r.stdout || "copy failed").trim();
}

async function place(src, dest, type) {
  const want = await bytesAt(src);
  if (!want) return "the download was empty";
  if (isJpeg(type)) {
    const platform = window()?.platform;
    const r = platform === "windows"
      ? await exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Drawing; $img=[System.Drawing.Image]::FromFile(${psQuote(src.replace(/\//g, "\\"))}); try { $img.Save(${psQuote(dest.replace(/\//g, "\\"))}, [System.Drawing.Imaging.ImageFormat]::Png) } finally { $img.Dispose() }`]).catch(() => ({ code: 1 }))
      : platform === "macos"
        ? await exec("sips", ["-s", "format", "png", src, "--out", dest]).catch(() => ({ code: 1 }))
        : await exec("convert", [src, `png:${dest}`]).catch(() => ({ code: 1, stderr: "needs ImageMagick" }));
    if (r.code !== 0) return (r.stderr || r.stdout || "failed").trim();
    return (await bytesAt(dest)) ? null : "the conversion wrote nothing";
  }
  const failed = await shellCopy(src, dest);
  if (!failed && (await bytesAt(dest)) === want) return null;
  // No shell to copy with (or it copied short): the runtime's own writer, checked.
  try {
    await fs.writeFile(dest, await fs.readFile(src));
  } catch (e) {
    return failed ?? String(e?.message ?? e);
  }
  return (await bytesAt(dest)) === want ? null : "the copy wrote nothing";
}

async function githubAvatar(root, machine) {
  const r = await exec("git", ["-C", root, "remote", "get-url", "origin"], machine ? { on: machine } : {});
  const owner = r.code === 0 && /github\.com[:/]+([^/]+)\//i.exec(r.stdout.trim())?.[1];
  if (!owner) return null;
  const dir = `${appHome()}/${DATA_DIR}/github`;
  const name = safe(owner);
  const existing = await fs.readdir(dir).catch(() => []);
  const tsRaw = await fs.readFile(`${dir}/${name}.ts`, "utf8").catch(() => null);
  const ts = Number(tsRaw);
  for (const file of existing) {
    if (!file.startsWith(`${name}.`) || !iconType(file)) continue;
    // An empty one is a copy that never arrived: drop it so the download below runs again.
    if (!(await bytesAt(`${dir}/${file}`))) {
      await fs.unlink(`${dir}/${file}`).catch(() => {});
      continue;
    }
    if (ts && Date.now() - ts < 86400000) return `${DATA_DIR}/github/${file}`;
  }
  await fs.mkdir(dir, { recursive: true });
  const tmp = `${dir}/${name}.download`;
  // The download lands in this computer's app home, so it runs here even when the space
  // lives on another machine: the machine only supplied the owner name above, and a
  // process there cannot write a path this computer owns.
  const d = await exec("curl", [
    "-fsSL", "--max-time", "10", "-o", tmp, "-w", "%{content_type}",
    `https://github.com/${owner}.png?size=96`,
  ]).catch(() => ({ code: 1, stdout: "" }));
  const type = TYPE_OF[d.stdout.trim().split(";")[0].toLowerCase()];
  if (d.code !== 0 || !type) {
    await fs.unlink(tmp).catch(() => {});
    throw new Error("avatar download failed");
  }
  await Promise.all(["png", "jpg", "gif", "webp", "svg"].map((ext) => fs.unlink(`${dir}/${name}.${ext}`).catch(() => {})));
  const failed = await place(tmp, `${dir}/${name}.${savedType(type)}`, type);
  await fs.unlink(tmp).catch(() => {});
  if (failed) throw new Error(failed);
  await fs.writeFile(`${dir}/${name}.ts`, String(Date.now())).catch(() => {});
  return `${DATA_DIR}/github/${name}.${savedType(type)}`;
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
export const FIND = `cd "$1" 2>/dev/null || exit 0
pick() { printf '%s\\n' "$1"; cksum < "$1" | cut -d' ' -f1; exit 0; }
for f in ${CANDIDATES.join(" ")}; do [ -f "$f" ] && pick "$f"; done
f=$(git ls-files 2>/dev/null | grep -v node_modules | grep -iE '(^|/)(logo|icon|favicon|app-icon|apple-touch-icon|logomark)${RASTER}' | grep -viE '(^|/)(icons?|icon-sets?|templates?|fixtures?|__fixtures__|vendor|node_modules|third_party)(/|$)' | awk -F/ 'NF<=3 {print NF"\\t"$0}' | sort -n | head -1 | cut -f2-)
[ -n "$f" ] && [ -f "$f" ] && pick "$f"; true`;

async function findLocalWindowsIcon(root) {
  for (const rel of CANDIDATES) {
    const full = `${root}/${rel}`;
    if (!(await fileExists(full))) continue;
    const bytes = await fs.readFile(full).catch(() => null);
    if (bytes) return { file: rel, sum: `${bytes.length}-${hashBytes(bytes)}` };
  }
  return null;
}

async function repoFileIcon(root, machine) {
  let file = null, sum = null;
  if (!machine && window()?.platform === "windows") {
    const hit = await findLocalWindowsIcon(root);
    if (hit) { file = hit.file; sum = hit.sum; }
  } else {
    const r = await exec("sh", ["-c", FIND, "sh", root], machine ? { on: machine } : {}).catch(() => null);
    if (r?.code === 0) [file, sum] = r.stdout.trim().split("\n");
  }
  if (!file || !sum || !iconType(file)) return null;
  const type = iconType(file);
  const rel = `${DATA_DIR}/repo/${safe(machine ?? "local")}-${hashText(root)}-${safe(sum)}.${savedType(type)}`;
  const dest = `${appHome()}/${rel}`;
  if (await fileExists(dest)) return rel;
  await fs.mkdir(`${appHome()}/${DATA_DIR}/repo`, { recursive: true });
  const src = `${root}/${file}`;
  if (!machine) return (await place(src, dest, type)) ? null : rel;
  const b = await exec("sh", ["-c", 'base64 < "$1"', "sh", src], { on: machine }).catch(() => null);
  if (!b || b.code !== 0) return null;
  const decoded = decodeBase64(b.stdout);
  if (!decoded?.length) return null;
  if (!isJpeg(type)) {
    try {
      await fs.writeFile(dest, decoded);
    } catch {
      return null;
    }
    return (await bytesAt(dest)) === decoded.length ? rel : null;
  }
  const raw = `${dest}.src`;
  await fs.writeFile(raw, decoded);
  const failed = await place(raw, dest, type);
  await fs.unlink(raw).catch(() => {});
  return failed ? null : rel;
}

// A repo's default icon, as a path relative to the app folder, or null.
export async function findRepoIcon(root, machine) {
  const avatar = await githubAvatar(root, machine).catch(() => null);
  return avatar ?? (await repoFileIcon(root, machine).catch(() => null));
}

/** Whether an icon `findRepoIcon` or `pickedIcon` named can actually be drawn: a file
 *  that is there and has bytes. `image()` draws nothing for an empty or missing one, so
 *  publishing it would leave an 18 px hole where the letter tile belongs. */
export async function iconOnDisk(rel) {
  if (!rel || typeof rel !== "string") return false;
  if (/^data:/i.test(rel)) return true;
  return (await bytesAt(`${appHome()}/${rel}`)) > 0;
}
