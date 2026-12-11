import { exec, window } from "herdr";
import { resolveHostPath } from "./fileops.js";

const platform = () => window()?.platform ?? "linux";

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
