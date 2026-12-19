// Pure helpers: where a folder is, as the URLs and CLI arguments Zed understands.
// Copies of open-vscode's helpers, because a mod never imports a sibling mod.

// Everything but unreserved characters, so the URI survives PowerShell and a shell.
function encodeSegment(s) {
  return encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

// "/a b/c" -> "/a%20b/c"; "C:\\a b" -> "/C:/a%20b"; "\\\\server\\share\\a" -> "//server/share/a".
export function uriPath(folder) {
  const slashed = folder.replace(/\\/g, "/");
  if (slashed.startsWith("//")) {
    return "//" + slashed.slice(2).split("/").map(encodeSegment).join("/");
  }
  const drive = slashed.match(/^([A-Za-z]):(\/.*)?$/);
  if (drive) return `/${drive[1]}:${(drive[2] ?? "/").split("/").map(encodeSegment).join("/")}`;
  return slashed.split("/").map(encodeSegment).join("/");
}

// The link the OS hands to Zed, for when `zed` isn't on PATH. null: Zed has no
// zed:// link for WSL, only the CLI opens one.
export function zedUrl(folder, target) {
  if (!target) return `zed://file${uriPath(folder)}`;
  if (target.kind === "wsl") return null;
  return `zed://ssh/${target.host}${uriPath(folder)}`;
}

// What the CLI opens. A local folder stays a plain path (Windows drive letters included).
export function cliArgs(folder, target) {
  if (!target) return [folder];
  if (target.kind === "wsl") return ["--wsl", `${target.user}@${target.distro}`, folder];
  return [`ssh://${target.host}${uriPath(folder)}`];
}

// Where to open. A terminal pane's live folder first. A file tab's pane is a mod pane with no
// folder and `f.cwd` is not a terminal's there (`focused().terminal` is null), so fall back to
// a terminal in the same tab, then the space's first live folder, then where the space was made
// (often home) — never the mod pane's own `cwd`. A copy of open-vscode's, which a mod cannot import.
export function folderOf(f, space, all = []) {
  const pane = f?.pane ? all.find((p) => p.pane === f.pane) : null;
  const tabs = new Set((space?.tabs ?? []).map((t) => t.id));
  return pane?.cwd
    || (f?.terminal ? f.cwd : null)
    || all.find((p) => p.tab === f?.tab && p.cwd)?.cwd
    || all.find((p) => tabs.has(p.tab) && p.cwd)?.cwd
    || space?.folder
    || "";
}

// What ssh should be given for a machine, from `hc machine ls` and the hosts.json files.
// Returns a host, or null when the machine has none Zed could use.
export function resolveHost(name, machines, overrides) {
  if (overrides?.[name]) return overrides[name];
  const m = machines.find((x) => x.name === name);
  if (!m || m.via || !m.target || /\s/.test(m.target)) return null;
  return m.target;
}

// Extracts the distro from a `herdr-core` WSL target like `wsl.exe -d Ubuntu-24.04 -e sh -c`,
// used when a detached WSL daemon does not carry `WSL_DISTRO_NAME`.
export function wslDistro(name, machines) {
  const m = (machines ?? []).find((x) => x.name === name);
  const target = m?.target ?? "";
  if (!/\bwsl(?:\.exe)?\b/i.test(target)) return "";
  const head = target.split(/\s+(?:-e|--exec|--)(?=\s|$)/i)[0];
  const match = /(?:^|\s)(?:-d|--distribution)(?:\s+|=)(?:"([^"]+)"|'([^']+)'|(\S+))/i.exec(head);
  return match ? (match[1] || match[2] || match[3]) : "";
}
