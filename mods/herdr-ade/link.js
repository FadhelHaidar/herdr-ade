// Herdr's terminal file-link handler for herdr-ade: Ctrl/Cmd-click a file path
// in a terminal and it opens in the editor tab at the diagnostic line/column.
// It runs without a view context, so it uses only shared state and app commands.
import { exec, home } from "herdr";
import { openEditor } from "./lib/editor.js";
import { fileExists } from "./lib/fileops.js";
import { fileLinkTarget } from "./lib/fileLink.js";

const remoteHomes = new Map();

async function homeFor(on) {
  if (on === null) return typeof home === "function" ? home() : null;
  if (remoteHomes.has(on)) return remoteHomes.get(on);
  const r = await exec("sh", ["-c", 'printf %s "$HOME"'], { on, timeout: 5000 }).catch(() => null);
  const dir = r?.code === 0 ? r.stdout.trim() : null;
  if (dir) remoteHomes.set(on, dir);
  return dir || null;
}

const wantsHome = (link) => {
  const candidate = typeof link?.path === "string" && link.path ? link.path : typeof link?.raw === "string" ? link.raw.trim() : "";
  return candidate.startsWith("~/") || candidate.startsWith("~\\");
};

export async function handleLink(click) {
  const source = click?.source;
  if (!source) return "pass";
  const on = source.machine ?? null;
  let from = source;
  if (!from.home && wantsHome(click.link)) {
    const dir = await homeFor(on);
    if (dir) from = { ...from, home: dir };
  }
  const target = fileLinkTarget(click.link, from);
  if (!target) return "pass";
  try {
    if (!(await fileExists(target.path, on))) return "pass";
    return openEditor({
      space: source.space ?? null,
      path: target.path, on, root: source.cwd ?? null,
      line: target.line, column: target.column,
    }) ? "handled" : "pass";
  } catch {
    return "pass";
  }
}
