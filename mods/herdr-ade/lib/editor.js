// Files open as tabs, beside the terminals, as in herdr-ade: each file is a Herdr
// tab whose only pane is the `editor` part. Herdr keeps those tabs (and their
// props) with the space, so open files come back after a restart.
// shared "herdr-ade.editors": { [tabId]: { path, on, space } } maps tabs to
// files, "herdr-ade.editorPanes": { [paneId]: { path, on, space, tab } } maps
// split editor panes, and "herdr-ade.dirty": { [fileKey]: true } marks unsaved ones.
import { spaces, panes, focused, run, shared, setShared } from "herdr";

export const fileKey = (path, on) => `${on ?? ""}:${path}`;
export const baseName = (path) => path.split(/[\\/]/).pop() || path;

// The language id a file gets, from its extension: EditorState colours it with
// this, and the comment tables below key off the same value, so the two cannot
// name different languages.
export const LANG = { ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", cjs: "js", toml: "yaml", jsonc: "json", json5: "json", svelte: "html", vue: "html", htm: "html", svg: "html", xml: "html", zsh: "bash", sh: "bash", yml: "yaml", py: "python", rb: "ruby", rs: "rust", md: "markdown", mdx: "markdown", mmd: "markdown", mermaid: "markdown" };

// One marker per line, inserted after the indentation. null means the language
// has no line comment, so nothing is inserted.
export const LINE_COMMENT = {
  js: "//", c: "//", cc: "//", h: "//", cpp: "//", hpp: "//", cs: "//", java: "//", go: "//", rust: "//",
  swift: "//", kt: "//", kts: "//", scala: "//", php: "//", dart: "//", zig: "//", v: "//", proto: "//",
  graphql: "//", gql: "//", sol: "//",
  python: "#", ruby: "#", bash: "#", yaml: "#", perl: "#", r: "#", julia: "#", ini: "#",
  lua: "--", sql: "--", haskell: "--", ada: "--",
  lisp: ";", clojure: ";", scheme: ";",
  json: null,
};

// Languages commented by wrapping the block once, because they have no line
// marker at all.
export const BLOCK_COMMENT = {
  html: ["<!--", "-->"], markdown: ["<!--", "-->"], css: ["/*", "*/"], scss: ["/*", "*/"], less: ["/*", "*/"],
};

// Files whose kind is in the name instead of an extension. They all take "#",
// which is bash's marker in the table above.
const NAMED_COMMENT = {
  dockerfile: "bash", containerfile: "bash", makefile: "bash", gnumakefile: "bash",
  ".gitignore": "bash", ".gitattributes": "bash", ".dockerignore": "bash", ".npmrc": "bash",
  ".bashrc": "bash", ".zshrc": "bash", ".profile": "bash", ".bash_profile": "bash",
  ".editorconfig": "ini",
};

// The comment language of a file, read from its name first: `.env`, `Dockerfile`
// and `Makefile` have no extension to split off, and `.env.local`'s last segment
// is "local".
export function commentLang(path) {
  const base = baseName(String(path ?? "")).toLowerCase();
  if (base === ".env" || base.startsWith(".env.")) return "bash";
  const named = NAMED_COMMENT[base];
  if (named) return named;
  const dot = base.lastIndexOf(".");
  const ext = dot > 0 ? base.slice(dot + 1) : "";
  return LANG[ext] ?? ext;
}

export function editorTabs() {
  const v = shared("herdr-ade.editors");
  return v && typeof v === "object" ? v : {};
}

export function editorPanes() {
  const v = shared("herdr-ade.editorPanes");
  return v && typeof v === "object" ? v : {};
}

export function setDirty(path, on, dirty) {
  const all = { ...(shared("herdr-ade.dirty") ?? {}) }, key = fileKey(path, on);
  if (Boolean(all[key]) === dirty) return;
  if (dirty) all[key] = true; else delete all[key];
  setShared("herdr-ade.dirty", all);
}

// Forgets tabs and split panes that no longer exist.
export function pruneEditors() {
  const live = new Set(spaces().flatMap((s) => s.tabs.map((t) => t.id)));
  const all = editorTabs(), kept = Object.fromEntries(Object.entries(all).filter(([id]) => live.has(id)));
  if (Object.keys(kept).length !== Object.keys(all).length) setShared("herdr-ade.editors", kept);
  const livePanes = new Set(panes().map((p) => p.pane));
  const allPanes = editorPanes(), keptPanes = Object.fromEntries(Object.entries(allPanes).filter(([id]) => livePanes.has(id)));
  if (Object.keys(keptPanes).length !== Object.keys(allPanes).length) setShared("herdr-ade.editorPanes", keptPanes);
  const diffs = diffTabs(), keptDiffs = Object.fromEntries(Object.entries(diffs).filter(([id]) => live.has(id)));
  if (Object.keys(keptDiffs).length !== Object.keys(diffs).length) setShared("herdr-ade.diffTabs", keptDiffs);
}

export function diffTabs() {
  const v = shared("herdr-ade.diffTabs");
  return v && typeof v === "object" ? v : {};
}

let diffSequence = 0;

function recordDiffTab(tabId, { space = null, root = null, on = null }) {
  const all = diffTabs(), old = all[tabId];
  if (old && old.space === space && old.root === root && (old.on ?? null) === (on ?? null)) return;
  setShared("herdr-ade.diffTabs", { ...all, [tabId]: { space, root, on } });
}

// Opens (or reuses) a Diff tab in the space's main panel for a changed file, a
// commit (on the History tab), or the History tab alone.
export function openDiffTab({ space = null, root = null, on = null, file = null, staged = null, commit = null, tab = null, status = null, fresh = null, from = null } = {}) {
  const targetSpace = spaceFor(space, on);
  if (!targetSpace) return null;
  const hint = {
    ...(status ? { status } : {}),
    ...(fresh != null ? { fresh: Boolean(fresh) } : {}),
    ...(from ? { from } : {}),
  };
  const target = { space: targetSpace.id, file, staged, commit, tab, ...hint, nonce: `${Date.now()}:${++diffSequence}` };
  setShared("herdr-ade.diffTarget", target);
  const mine = new Set(targetSpace.tabs.map((t) => t.id));
  const existing = Object.entries(diffTabs()).find(([id, d]) => mine.has(id) && (d.space ?? targetSpace.id) === targetSpace.id)?.[0] ?? null;
  if (existing) {
    run("tab.select", { id: existing });
    return { tab: existing, created: false, space: targetSpace.id };
  }
  const before = new Set(targetSpace.tabs.map((t) => t.id));
  run("tab.new", {
    space: targetSpace.id, name: "Diff", mod: "herdr-ade",
    props: { part: "diff", mode: "tab", space: targetSpace.id, root, on, file, staged, ...hint, ...(commit ? { commit } : {}), ...(tab ? { tab } : {}) },
  });
  const created = spaces().find((s) => s.id === targetSpace.id)?.tabs.find((t) => !before.has(t.id));
  if (created) recordDiffTab(created.id, { space: targetSpace.id, root, on });
  return { tab: created?.id ?? null, created: true, space: targetSpace.id };
}

export function adoptDiffTab(cx, { space = null, root = null, on = null }) {
  if (!space) return;
  let tries = 20;
  const attempt = () => {
    const f = focused(), tab = f?.tab;
    if (tab && (f.space ?? null) === space && !diffTabs()[tab]) {
      const info = spaces().find((s) => s.id === space)?.tabs.find((t) => t.id === tab);
      if (info?.name === "Diff" && panes().some((p) => p.tab === tab && p.mod === "herdr-ade")) {
        recordDiffTab(tab, { space, root, on });
        return;
      }
    }
    if (--tries > 0) cx.timer.after(100, attempt);
  };
  attempt();
}

// A 1-based line/column as terminal links and diagnostics carry them. A column
// without a line means nothing; a line without one starts at column 1.
export function jumpPosition(line, column) {
  if (!Number.isInteger(line) || line < 1) return null;
  return { line, column: Number.isInteger(column) && column >= 1 ? column : 1 };
}

// The UTF-16 caret offset for a 1-based line/column in `text`; EditorState
// selections use these offsets. Past-the-end lines land at the text's end and
// past-the-end columns stop before the line's newline.
export function lineColumnOffset(text, line, column = 1) {
  if (typeof text !== "string" || !Number.isInteger(line) || line < 1) return null;
  let start = 0;
  for (let i = 1; i < line; i++) {
    const nl = text.indexOf("\n", start);
    if (nl === -1) return text.length;
    start = nl + 1;
  }
  let end = text.indexOf("\n", start);
  if (end === -1) end = text.length;
  if (end > start && text[end - 1] === "\r") end--;
  const col = Number.isInteger(column) && column >= 1 ? column : 1;
  return Math.min(start + col - 1, end);
}

// The 1-based line/column a UTF-16 caret offset sits on, for splitting the
// editor at the caret or naming a position in the status line.
export function offsetPosition(text, offset) {
  if (typeof text !== "string" || !Number.isInteger(offset)) return null;
  const at = Math.max(0, Math.min(offset, text.length));
  let line = 1, start = 0;
  for (let i = text.indexOf("\n"); i !== -1 && i < at; i = text.indexOf("\n", start)) {
    line++;
    start = i + 1;
  }
  return { line, column: at - start + 1 };
}

// Every occurrence of `query` in `text` as UTF-16 offsets, case-insensitively
// where lowercasing keeps every offset where it was. A few scripts change
// length when lowercased, so those fall back to an exact match. Stops at `limit`.
export function findMatches(text, query, limit = 2000) {
  if (typeof text !== "string" || typeof query !== "string" || !query) return [];
  const lower = text.toLowerCase(), needle = query.toLowerCase();
  const exact = lower.length === text.length && needle.length === query.length;
  const hay = exact ? lower : text, want = exact ? needle : query;
  const out = [];
  for (let i = hay.indexOf(want); i !== -1 && out.length < limit; i = hay.indexOf(want, i + want.length)) {
    out.push({ start: i, end: i + want.length });
  }
  return out;
}

const newlines = (s) => { let n = 0; for (let i = s.indexOf("\n"); i !== -1; i = s.indexOf("\n", i + 1)) n++; return n; };
const indentOf = (line) => { let i = 0; while (i < line.length && (line[i] === " " || line[i] === "\t")) i++; return i; };
const blankLine = (line) => line.trim() === "";

// A line with its leading marker and one following space removed, or null.
function unmark(line, token) {
  const i = indentOf(line);
  if (!line.startsWith(token, i)) return null;
  let j = i + token.length;
  if (line[j] === " ") j++;
  return line.slice(0, i) + line.slice(j);
}

// Toggles comments over every line the range `start`..`end` touches. `kind` is a
// file extension, or the language `commentLang()` resolved from a path; it decides
// between a per-line marker and a block wrapper. Returns the range to hand to
// replace(), the text to put there, and the selection to keep afterwards; null
// when there is nothing to do (no marker for the language, or the text came back
// unchanged). A range that ends at the start of a line leaves that line out, as
// VS Code does.
export function toggleComments(text, start, end, kind) {
  if (typeof text !== "string") return null;
  const name = String(kind ?? "").toLowerCase();
  const lang = LANG[name] ?? name;
  const token = LINE_COMMENT[lang], pair = BLOCK_COMMENT[lang];
  if (!token && !pair) return null;
  let a = Number.isInteger(start) ? start : 0, b = Number.isInteger(end) ? end : a;
  if (a > b) [a, b] = [b, a];
  a = Math.max(0, Math.min(a, text.length)); b = Math.max(0, Math.min(b, text.length));

  const blockStart = text.lastIndexOf("\n", Math.max(0, a - 1)) + 1;
  const last = b > a && b > 0 && text[b - 1] === "\n" ? b - 1 : b;
  const at = text.indexOf("\n", last);
  const blockEnd = at === -1 ? text.length : at;
  const block = text.slice(blockStart, blockEnd);
  // Splitting on "\n" keeps each "\r" at the end of its line, so CRLF text
  // comes back byte-identical.
  const lines = block.split("\n");

  let next;
  if (pair) {
    const [open, close] = pair;
    const o = block.indexOf(open), c = block.lastIndexOf(close);
    if (o !== -1 && c > o) {
      let inner = block.slice(o + open.length, c);
      if (inner.startsWith(" ")) inner = inner.slice(1);
      if (inner.endsWith(" ")) inner = inner.slice(0, -1);
      next = block.slice(0, o) + inner + block.slice(c + close.length);
    } else next = `${open} ${block} ${close}`;
  } else {
    const marked = lines.every((line) => blankLine(line) || unmark(line, token) !== null);
    next = lines.map((line) => {
      if (blankLine(line)) return line;
      if (marked) return unmark(line, token);
      const i = indentOf(line);
      return line.slice(0, i) + token + " " + line.slice(i);
    }).join("\n");
  }
  if (next === block) return null;

  // A caret stays a caret: same line, same place in that line's text, so a
  // marker inserted before it moves it along instead of pulling it left.
  const caret = a === b;
  let select = { start: blockStart, end: blockStart + next.length };
  if (caret) {
    const before = lines, after = next.split("\n");
    const line = Math.min(newlines(text.slice(blockStart, a)), after.length - 1);
    const oldLine = before[line] ?? "", newLine = after[line] ?? "";
    const starts = before.slice(0, line).reduce((n, l) => n + l.length + 1, 0);
    const column = a - blockStart - starts;
    const shift = column >= indentOf(oldLine) ? newLine.length - oldLine.length : 0;
    const width = newLine.endsWith("\r") ? newLine.length - 1 : newLine.length;
    let offset = blockStart;
    for (let i = 0; i < line; i++) offset += after[i].length + 1;
    offset += Math.max(0, Math.min(column + shift, width));
    select = { start: offset, end: offset };
  }
  return { start: blockStart, end: blockEnd, text: next, select };
}

function spaceFor(id, on) {
  const local = spaces().filter((s) => (s.machine ?? null) === (on ?? null));
  if (id != null) return local.find((s) => s.id === id) ?? null;
  return local.find((s) => s.active) ?? local[0] ?? null;
}

function findEditorTab(space, path, on) {
  const mine = new Set(space.tabs.map((t) => t.id));
  const hit = Object.entries(editorTabs()).find(([id, e]) =>
    mine.has(id) && e.path === path && (e.on ?? null) === (on ?? null) && (e.space ?? space.id) === space.id);
  return hit?.[0] ?? null;
}

function recordEditorTab(tabId, { path, on = null, space = null }) {
  const all = editorTabs(), old = all[tabId];
  if (old && old.path === path && (old.on ?? null) === (on ?? null) && (old.space ?? null) === (space ?? null)) return;
  setShared("herdr-ade.editors", { ...all, [tabId]: { path, on, ...(space ? { space } : {}) } });
}

export function recordEditorPane(paneId, { path, on = null, space = null, tab = null }) {
  if (!paneId || typeof path !== "string") return;
  const all = editorPanes(), old = all[paneId];
  if (old && old.path === path && (old.on ?? null) === (on ?? null) && (old.space ?? null) === (space ?? null) && (old.tab ?? null) === (tab ?? null)) return;
  setShared("herdr-ade.editorPanes", { ...all, [paneId]: { path, on, ...(space ? { space } : {}), ...(tab ? { tab } : {}) } });
}

export function forgetEditorPane(paneId) {
  if (!paneId) return;
  const all = editorPanes();
  if (!(paneId in all)) return;
  const next = { ...all };
  delete next[paneId];
  setShared("herdr-ade.editorPanes", next);
}

let jumpSequence = 0;

// Asks the editor of a file in a space to move its caret to a 1-based
// line/column. Pending jumps are keyed per file so two rapid clicks to
// different files do not overwrite each other before their editors render.
function requestEditorJump({ space = null, path, on = null, line, column, autoFocus = true }) {
  const target = jumpPosition(line, column);
  if (!target) return null;
  const key = fileKey(path, on);
  const request = {
    key, space, line: target.line, column: target.column,
    ...(autoFocus === false ? { autoFocus: false } : {}),
    nonce: `${Date.now()}:${++jumpSequence}`,
  };
  const current = shared("herdr-ade.editorJump");
  const jumps = current && typeof current === "object" ? { ...current } : {};
  jumps[key] = request;
  setShared("herdr-ade.editorJump", jumps);
  return request;
}

// The one editor-open entry point for panels and terminal links: a source space
// and machine, an absolute path on that machine, and optional 1-based
// line/column. It needs no view context; a tab it creates claims itself when
// its editor starts (see adoptEditorTab). Returns { tab, created, space }, with
// `tab` null when Herdr has not listed the new tab yet.
const RECENT_KEY = "herdr-ade.recentFiles";
const RECENT_MAX = 20;
const normSlash = (p) => String(p ?? "").replace(/\\/g, "/").replace(/\/+$/, "");

export function recentFiles(root, on = null) {
  if (!root) return [];
  const all = shared(RECENT_KEY);
  const key = `${on ?? ""}\u0000${normSlash(root)}`;
  const list = all && typeof all === "object" ? all[key] : null;
  return Array.isArray(list) ? list : [];
}

function recordRecentFile(root, on = null, path = null) {
  if (!root || typeof path !== "string" || !path) return;
  const r = normSlash(root), p = normSlash(path);
  const rel = p.startsWith(r + "/") ? p.slice(r.length + 1) : null;
  if (!rel) return;
  const all = shared(RECENT_KEY);
  const map = all && typeof all === "object" ? { ...all } : {};
  const key = `${on ?? ""}\u0000${r}`;
  const prev = Array.isArray(map[key]) ? map[key] : [];
  if (prev[0] === rel) return;
  map[key] = [rel, ...prev.filter((x) => x !== rel)].slice(0, RECENT_MAX);
  // Keep at most 16 roots in shared state so it stays bounded.
  const keys = Object.keys(map);
  if (keys.length > 16) delete map[keys[0]];
  setShared(RECENT_KEY, map);
}

export function openEditor({ space = null, path, on = null, root = null, line = null, column = null, autoFocus = true }) {
  if (typeof path !== "string" || !path) return null;
  const targetSpace = spaceFor(space, on);
  if (!targetSpace) return null;
  if (root) recordRecentFile(root, on, path);
  const target = jumpPosition(line, column);
  const tab = findEditorTab(targetSpace, path, on);
  if (tab) {
    run("tab.select", { id: tab });
    if (target) requestEditorJump({ space: targetSpace.id, path, on, line: target.line, column: target.column, autoFocus });
    return { tab, created: false, space: targetSpace.id };
  }
  const before = new Set(targetSpace.tabs.map((t) => t.id));
  run("tab.new", {
    space: targetSpace.id, name: baseName(path), mod: "herdr-ade",
    props: { part: "editor", path, on, root, space: targetSpace.id, ...(target ?? {}), ...(autoFocus === false ? { autoFocus: false } : {}) },
  });
  const created = spaces().find((s) => s.id === targetSpace.id)?.tabs.find((t) => !before.has(t.id));
  if (created) recordEditorTab(created.id, { path, on, space: targetSpace.id });
  // A new tab gets its jump in props; this covers the case where Herdr has not
  // listed the tab yet, and the editor matches the request to its space.
  else if (target) requestEditorJump({ space: targetSpace.id, path, on, line: target.line, column: target.column, autoFocus });
  return { tab: created?.id ?? null, created: true, space: targetSpace.id };
}

// Opens a file in a pane split off the focused one, instead of in a tab: the
// agent keeps its terminal and the file sits beside it.
export function openInSplit({ space = null, path, on = null, root = null, line = null, column = null, direction = "right" }) {
  if (typeof path !== "string" || !path) return null;
  const target = jumpPosition(line, column);
  const before = new Set(panes().map((p) => p.pane));
  const props = { part: "editor", path, on, root, split: true, ...(space ? { space } : {}), ...(target ?? {}) };
  run("pane.split", { direction, mod: "herdr-ade", props });
  const created = panes().find((p) => !before.has(p.pane) && p.mod === "herdr-ade");
  if (created) recordEditorPane(created.pane, { path, on, space: space ?? spaces().find((s) => s.active)?.id ?? null, tab: created.tab ?? null });
  return { split: true, space, ...(created ? { pane: created.pane } : {}) };
}

// Shows a file: its tab if one is open in the space, else a new tab. The view
// context lets it wait for the tab id so the tab strip can show the file at once.
export async function openFile(cx, opts) {
  const space = spaceFor(opts.space, opts.on);
  if (!space) return null;
  const before = new Set(space.tabs.map((t) => t.id));
  const opened = openEditor({ ...opts, space: space.id });
  if (!opened) return null;
  if (opened.tab) return opened.tab;
  for (let i = 0; i < 40; i++) {
    const tab = spaces().find((x) => x.id === opened.space)?.tabs.find((t) => !before.has(t.id));
    if (tab) { recordEditorTab(tab.id, { path: opts.path, on: opts.on ?? null, space: opened.space }); return tab.id; }
    await cx.sleep(50);
  }
  return null;
}

// A tab opened without a view context (a terminal link) has no id yet, so its
// editor claims the shown tab when it starts. The tab's name and its mod pane
// keep it from claiming a terminal tab.
export function adoptEditorTab(cx, { space = null, path, on = null }) {
  if (!space || typeof path !== "string") return;
  let tries = 20;
  const attempt = () => {
    const f = focused(), tab = f?.tab;
    if (tab && (f.space ?? null) === space && !editorTabs()[tab]) {
      const info = spaces().find((s) => s.id === space)?.tabs.find((t) => t.id === tab);
      if (info?.name === baseName(path) && panes().some((p) => p.tab === tab && p.mod === "herdr-ade")) {
        recordEditorTab(tab, { path, on, space });
        return;
      }
    }
    if (--tries > 0) cx.timer.after(100, attempt);
  };
  attempt();
}

// A split editor pane claims its pane id when it starts so closePane / closeTab
// can detect unsaved changes even when the pane lives beside a terminal.
export function adoptEditorPane(cx, { space = null, path, on = null }, onAdopt = null) {
  if (typeof path !== "string") return null;
  let tries = 20;
  let task = null;
  const attempt = () => {
    task = null;
    const allSpaces = spaces();
    const sp = space != null ? allSpaces.find((s) => s.id === space) : allSpaces.find((s) => s.active);
    const activeTab = (sp?.tabs ?? []).find((t) => t.active)?.id ?? focused()?.tab ?? null;
    const knownPanes = editorPanes();
    const knownTabs = editorTabs();
    const sameTab = panes().filter((p) => p.mod === "herdr-ade" && (!activeTab || p.tab === activeTab));
    const candidates = sameTab.filter((p) => !knownPanes[p.pane] && (sameTab.length > 1 || !knownTabs[p.tab]));
    const picked = candidates.find((p) => p.focused) ?? candidates.at(-1) ?? null;
    if (picked) {
      recordEditorPane(picked.pane, { path, on, space: sp?.id ?? space, tab: picked.tab ?? activeTab });
      onAdopt?.(picked.pane);
      return;
    }
    const already = sameTab.filter((p) => knownPanes[p.pane]?.path === path && (knownPanes[p.pane]?.on ?? null) === (on ?? null));
    const matched = already.find((p) => p.focused) ?? already.at(-1) ?? null;
    if (matched) {
      onAdopt?.(matched.pane);
      return;
    }
    if (--tries > 0) task = cx.timer.after(100, attempt);
  };
  attempt();
  return { cancel() { tries = 0; task?.cancel?.(); task = null; } };
}

// Asks the shown editor of a file to save, discard or close (it reads this in render).
export function requestEditor(path, on, action, tab = null, pane = null) {
  setShared("herdr-ade.editorRequest", { key: fileKey(path, on), action, ...(tab ? { tab } : {}), ...(pane ? { pane } : {}), nonce: Date.now() + Math.random() });
}
