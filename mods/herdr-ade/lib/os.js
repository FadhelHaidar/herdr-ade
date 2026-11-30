import { exec, window, appHome } from "herdr";
import * as fs from "fs/promises";
import { git } from "./git.js";
import { resolveHostPath } from "./fileops.js";

const platform = () => window()?.platform ?? "linux";
const normalizedAppHome = () => String(appHome() ?? "").replace(/\\/g, "/").replace(/\/+$/, "");

export { resolveHostPath };

// Opens a folder, or reveals/selects a file, in Finder / Explorer / the desktop's file manager.
export async function reveal(path, { dir = true, on = null } = {}) {
  const target = await resolveHostPath(path, on);
  if (!target) throw new Error("Cannot open this remote path in the local file manager");
  const p = platform();
  if (p === "macos") return exec("open", dir ? [target] : ["-R", target]);
  if (p === "windows") {
    const winPath = target.replace(/\//g, "\\");
    return exec("explorer.exe", dir ? [winPath] : ["/select,", winPath]);
  }
  const folder = dir ? target : (target.replace(/[\\/][^\\/]*$/, "") || "/");
  return exec("xdg-open", [folder]);
}

// Opens a folder in an app: macOS by app name (`open -a`), elsewhere by command.
export async function openWith(app, path) {
  if (platform() === "macos" && app.mac) return exec("open", ["-a", app.mac, path]);
  return exec(app.cmd, [path]);
}

// The GitHub owner of a checkout's origin, or null.
export async function githubOwner(path, on) {
  const r = await git(path, ["remote", "get-url", "origin"], on);
  const m = r.ok && /github\.com[:/]+([^/]+)\//i.exec(r.out);
  return m ? m[1] : null;
}

// A GitHub avatar, downloaded once into appHome/data/ (Herdr draws
// images from its own folder, and data/ writes never trigger mod reloads).
// Resolves with the path for image(), or null.
export async function githubAvatar(owner) {
  if (!owner || !/^[A-Za-z0-9-]+$/.test(owner)) return null;
  const home = normalizedAppHome();
  const dir = `${home}/data/herdr-ade-cache/avatars`;
  const rel = `data/herdr-ade-cache/avatars/${owner.toLowerCase()}.png`, abs = `${home}/${rel}`;
  if (await fs.exists(abs).catch(() => false)) return rel;
  try {
    // fetch() only reads text, so the picture comes down with curl (also on Windows 10+).
    await fs.mkdir(dir, { recursive: true }).catch(() => {});
    const r = await exec("curl", ["-fsSL", "--max-time", "15", "-o", abs, `https://avatars.githubusercontent.com/${owner}?s=64&v=4`]);
    return r.code === 0 ? rel : null;
  } catch {
    return null;
  }
}
