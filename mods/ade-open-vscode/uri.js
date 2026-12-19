// Pure helpers: where a folder is, as the URIs VS Code understands.

// Everything but unreserved characters, so the URI survives PowerShell and code.cmd.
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

// Herdr's JS has no TextEncoder: encodeURIComponent gives the UTF-8 bytes.
function utf8Hex(s) {
  return encodeURIComponent(s)
    .replace(/%([0-9A-F]{2})|([\s\S])/g, (_, hex, c) => (hex ?? c.charCodeAt(0).toString(16).padStart(2, "0")).toLowerCase());
}

// VS Code lowercases URI authorities, so a Host with capitals only survives hex-encoded.
function sshAuthority(host) {
  if (/^[a-z0-9._@-]+$/.test(host)) return `ssh-remote+${host}`;
  return `ssh-remote+${utf8Hex(JSON.stringify({ hostName: host }))}`;
}

function remoteAuthority(target) {
  if (!target) return null;
  if (typeof target === "string") return sshAuthority(target);
  if (target.kind === "wsl" && target.distro) return `wsl+${encodeSegment(target.distro)}`;
  return target.host ? sshAuthority(target.host) : null;
}

// target: null for a folder on this computer, or host string / { kind: "ssh" | "wsl", ... }.
export function folderUri(folder, target) {
  const auth = remoteAuthority(target);
  return auth ? `vscode-remote://${auth}${uriPath(folder)}` : `file://${uriPath(folder)}`;
}

// The same place as a link the OS hands to VS Code, for when `code` isn't on PATH.
export function protocolUrl(folder, target) {
  const auth = remoteAuthority(target);
  return auth ? `vscode://vscode-remote/${auth}${uriPath(folder)}` : `vscode://file${uriPath(folder)}`;
}

// Where to open. A terminal pane's live folder first. A file tab's pane is a mod pane with no
// folder and `f.cwd` is not a terminal's there (`focused().terminal` is null), so fall back to
// a terminal in the same tab, then the space's first live folder, then where the space was made
// (often home) — never the mod pane's own `cwd`.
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

// What ssh should be given for a machine, from `hc machine ls` and hosts.json.
// Returns a host, or null when the machine has none VS Code could use.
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
