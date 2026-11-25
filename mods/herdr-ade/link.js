// Herdr's terminal file-link handler for herdr-ade: Ctrl/Cmd-click a file path
// in a terminal and it opens in the editor tab at the diagnostic line/column.
// It runs without a view context, so it uses only shared state and app commands.
import { openEditor } from "./lib/editor.js";
import { fileExists } from "./lib/fileops.js";
import { fileLinkTarget } from "./lib/fileLink.js";

export async function handleLink(click) {
  const source = click?.source;
  if (!source) return "pass";
  const target = fileLinkTarget(click.link, source);
  if (!target) return "pass";
  const on = source.machine ?? null;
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
