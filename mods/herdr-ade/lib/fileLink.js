// Terminal file links. Herdr resolves plain paths when it can; for remote,
// unresolved or non-UTF-8 ones `link.path` is null, while a diagnostic suffix
// can still arrive as 1-based line/column. `link.raw` keeps the text. This
// module turns either shape into an absolute path on the source machine plus
// optional coordinates. It is pure: the handler does the one existence check.
const CONTROL = /[\u0000-\u001f\u007f]/;
const positive = (n) => (Number.isInteger(n) && n >= 1 ? n : null);

export function isAbsolutePath(path) {
  return typeof path === "string"
    && (path.startsWith("/") || path.startsWith("\\\\") || /^[A-Za-z]:[\\/]/.test(path));
}

// Native detection skips bare filenames and backslash-only paths; raw fallback
// follows the same rule so arbitrary output is not turned into a path.
export function looksLikeFilePath(path) {
  return typeof path === "string" && path.length > 0 && !CONTROL.test(path)
    && (isAbsolutePath(path) || path.includes("/"));
}

function fileUriTarget(text) {
  if (!/^file:/i.test(text)) return null;
  let rest = text.slice(5), host = "";
  if (rest.startsWith("//")) {
    rest = rest.slice(2);
    const slash = rest.indexOf("/");
    host = slash === -1 ? rest : rest.slice(0, slash);
    rest = slash === -1 ? "/" : rest.slice(slash);
  }
  rest = rest.split(/[?#]/, 1)[0];
  // Herdr verifies file URIs only for an empty or localhost host.
  if (host && host.toLowerCase() !== "localhost") return null;
  let path;
  try { path = decodeURIComponent(rest); } catch { return null; }
  if (/^\/[A-Za-z]:[\\/]/.test(path)) path = path.slice(1);
  return looksLikeFilePath(path) ? { path, line: null, column: null } : null;
}

// The path and coordinates in a raw plain-path link, or null when it is a URL,
// a bare filename, or malformed. Coordinates follow Herdr's diagnostic suffix
// fallback: :line, :line:column, :first-last, and #L first-last anchors.
export function parseRawFileLink(raw) {
  if (typeof raw !== "string") return null;
  const text = raw.trim();
  if (!text || CONTROL.test(text)) return null;
  const uri = fileUriTarget(text);
  if (uri) return uri;
  // Any other scheme is a URL, not a path; a Windows drive is not a scheme.
  if (/^[a-z][a-z0-9+.-]*:/i.test(text) && !/^[A-Za-z]:[\\/]/.test(text)) return null;
  const anchor = /^(.*)#L(\d+)(?:-L?\d+)?$/i.exec(text);
  if (anchor && looksLikeFilePath(anchor[1]) && positive(Number(anchor[2]))) {
    return { path: anchor[1], line: Number(anchor[2]), column: 1 };
  }
  const range = /^(.*):(\d+)-(\d+)$/.exec(text);
  if (range && looksLikeFilePath(range[1]) && positive(Number(range[2]))) {
    return { path: range[1], line: Number(range[2]), column: 1 };
  }
  const both = /^(.*):(\d+):(\d+)$/.exec(text);
  if (both && looksLikeFilePath(both[1]) && positive(Number(both[2])) && positive(Number(both[3]))) {
    return { path: both[1], line: Number(both[2]), column: Number(both[3]) };
  }
  const lineOnly = /^(.*):(\d+)$/.exec(text);
  if (lineOnly && looksLikeFilePath(lineOnly[1]) && positive(Number(lineOnly[2]))) {
    return { path: lineOnly[1], line: Number(lineOnly[2]), column: 1 };
  }
  return looksLikeFilePath(text) ? { path: text, line: null, column: null } : null;
}

function joinPath(baseDir, rel) {
  const slash = baseDir.includes("\\") && !baseDir.includes("/") ? "\\" : "/";
  const base = baseDir.replace(/[\\/]+$/, "");
  return base ? `${base}${slash}${rel}` : `${slash}${rel}`;
}

function resolveAgainstCwd(path, cwd, homeDir = null) {
  if (isAbsolutePath(path)) return path;
  if (path.startsWith("~/") || path.startsWith("~\\")) {
    if (!isAbsolutePath(homeDir) || CONTROL.test(homeDir)) return null;
    const rest = path.slice(2);
    return rest ? joinPath(homeDir, rest) : null;
  }
  if (path.startsWith("~") || /^[A-Za-z]:/.test(path)) return null;
  if (!isAbsolutePath(cwd) || CONTROL.test(cwd)) return null;
  return joinPath(cwd, path.replace(/^\.[\\/]/, ""));
}

// What a file link points at on its source machine: { path, line, column }.
// A resolved literal path wins over `raw`; coordinates come from the parsed
// link fields. Null means the handler should pass to the next one.
export function fileLinkTarget(link, source) {
  if (!link || link.kind !== "file") return null;
  const from = source && typeof source === "object" ? source : {};
  let path = typeof link.path === "string" && link.path && !CONTROL.test(link.path) ? link.path : null;
  let line = positive(link.line), column = positive(link.column);
  if (path === null) {
    const parsed = parseRawFileLink(link.raw);
    if (!parsed) return null;
    path = parsed.path;
    // Herdr parses the diagnostic suffix too; its fields win when present.
    line = line ?? positive(parsed.line);
    column = line === null ? null : column ?? positive(parsed.column);
  } else if (/^[a-z][a-z0-9+.-]*:/i.test(path) && !/^[A-Za-z]:[\\/]/.test(path)) {
    return null;
  }
  const resolved = resolveAgainstCwd(path, from.cwd, from.home ?? null);
  if (!resolved || CONTROL.test(resolved)) return null;
  return line === null ? { path: resolved, line: null, column: null } : { path: resolved, line, column: column ?? 1 };
}
