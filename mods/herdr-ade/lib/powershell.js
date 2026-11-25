import { exec, window } from "herdr";

export const localWindows = (on = null) => !on && window()?.platform === "windows";

export async function powershell(script, args, options = {}) {
  // -Command parses its entire tail as source, so bind only escaped literals.
  const literals = args.map((arg) => "'" + arg.replace(/['‘’‚‛]/g, "$&$&") + "'").join(" ");
  const command = `$ErrorActionPreference = 'Stop'; [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); & { ${script} } ${literals}`;
  const r = await exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], options);
  if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || `PowerShell exited with ${r.code}`);
  return r.stdout;
}
