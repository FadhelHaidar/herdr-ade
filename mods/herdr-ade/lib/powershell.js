import { exec, window } from "herdr";

export const localWindows = (on = null) => !on && window()?.platform === "windows";

const psLiteral = (arg) => "'" + String(arg).replace(/['‘’‚‛]/g, "$&$&") + "'";

/** Splits PowerShell literal arguments by both item count and a cumulative command-line budget. */
export function chunkArgs(items, maxItems = 50, maxChars = 20_000) {
  const chunks = [];
  let cur = [], curChars = 0;
  for (const item of items ?? []) {
    const cost = psLiteral(item).length + 1;
    if (cur.length && (cur.length >= maxItems || curChars + cost > maxChars)) {
      chunks.push(cur);
      cur = [];
      curChars = 0;
    }
    cur.push(item);
    curChars += cost;
  }
  if (cur.length) chunks.push(cur);
  return chunks;
}

export async function powershell(script, args, options = {}) {
  // -Command parses its entire tail as source, so bind only escaped literals.
  const literals = args.map(psLiteral).join(" ");
  const command = `$ErrorActionPreference = 'Stop'; [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); & { ${script} } ${literals}`;
  const r = await exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], options);
  if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || `PowerShell exited with ${r.code}`);
  return r.stdout;
}
