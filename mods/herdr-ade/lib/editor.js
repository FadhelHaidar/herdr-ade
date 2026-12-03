// Files open as tabs, beside the terminals, as in herdr-ade: each file is a Herdr
// tab whose only pane is the `editor` part. Herdr keeps those tabs (and their
// props) with the space, so open files come back after a restart.
// shared "herdr-ade.editors": { [tabId]: { path, on, space } } maps tabs to
// files, and shared "herdr-ade.dirty": { [fileKey]: true } marks unsaved ones.
import { spaces, panes, focused, run, shared, setShared } from "herdr";

export const fileKey = (path, on) => `${on ?? ""}:${path}`;
export const baseName = (path) => path.split(/[\\/]/).pop() || path;

export function editorTabs() {
  const v = shared("herdr-ade.editors");
  return v && typeof v === "object" ? v : {};
}

export function editorOf(tabId) {
  return editorTabs()[tabId] ?? null;
}

export function isDirty(path, on) {
  return Boolean((shared("herdr-ade.dirty") ?? {})[fileKey(path, on)]);
}

export function setDirty(path, on, dirty) {
  const all = { ...(shared("herdr-ade.dirty") ?? {}) }, key = fileKey(path, on);
  if (Boolean(all[key]) === dirty) return;
  if (dirty) all[key] = true; else delete all[key];
  setShared("herdr-ade.dirty", all);
}

// Forgets tabs that no longer exist.
export function pruneEditors() {
  const live = new Set(spaces().flatMap((s) => s.tabs.map((t) => t.id)));
  const all = editorTabs(), kept = Object.fromEntries(Object.entries(all).filter(([id]) => live.has(id)));
  if (Object.keys(kept).length !== Object.keys(all).length) setShared("herdr-ade.editors", kept);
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
  const target = { space: targetSpace.id, root, on, file, staged, commit, tab, ...hint, nonce: `${Date.now()}:${++diffSequence}` };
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

let jumpSequence = 0;

// Asks the editor of a file in a space to move its caret to a 1-based
// line/column. Pending jumps are keyed per file so two rapid clicks to
// different files do not overwrite each other before their editors render.
export function requestEditorJump({ space = null, path, on = null, line, column }) {
  const target = jumpPosition(line, column);
  if (!target) return null;
  const key = fileKey(path, on);
  const request = {
    key, space, line: target.line, column: target.column,
    nonce: `${Date.now()}:${++jumpSequence}`,
  };
  const current = shared("herdr-ade.editorJump");
  const jumps = current && typeof current === "object" && !current.nonce ? { ...current } : {};
  jumps[key] = request;
  setShared("herdr-ade.editorJump", jumps);
  return request;
}

// The one editor-open entry point for panels and terminal links: a source space
// and machine, an absolute path on that machine, and optional 1-based
// line/column. It needs no view context; a tab it creates claims itself when
// its editor starts (see adoptEditorTab). Returns { tab, created, space }, with
// `tab` null when Herdr has not listed the new tab yet.
export function openEditor({ space = null, path, on = null, root = null, line = null, column = null }) {
  if (typeof path !== "string" || !path) return null;
  const targetSpace = spaceFor(space, on);
  if (!targetSpace) return null;
  const target = jumpPosition(line, column);
  const tab = findEditorTab(targetSpace, path, on);
  if (tab) {
    run("tab.select", { id: tab });
    if (target) requestEditorJump({ space: targetSpace.id, path, on, line: target.line, column: target.column });
    return { tab, created: false, space: targetSpace.id };
  }
  const before = new Set(targetSpace.tabs.map((t) => t.id));
  run("tab.new", {
    space: targetSpace.id, name: baseName(path), mod: "herdr-ade",
    props: { part: "editor", path, on, root, space: targetSpace.id, ...(target ?? {}) },
  });
  const created = spaces().find((s) => s.id === targetSpace.id)?.tabs.find((t) => !before.has(t.id));
  if (created) recordEditorTab(created.id, { path, on, space: targetSpace.id });
  // A new tab gets its jump in props; this covers the case where Herdr has not
  // listed the tab yet, and the editor matches the request to its space.
  else if (target) requestEditorJump({ space: targetSpace.id, path, on, line: target.line, column: target.column });
  return { tab: created?.id ?? null, created: true, space: targetSpace.id };
}

// Opens a file in a pane split off the focused one, instead of in a tab: the
// agent keeps its terminal and the file sits beside it.
export function openInSplit({ space = null, path, on = null, root = null, line = null, column = null, direction = "right" }) {
  if (typeof path !== "string" || !path) return null;
  const target = jumpPosition(line, column);
  const props = { part: "editor", path, on, root, split: true, ...(space ? { space } : {}), ...(target ?? {}) };
  run("pane.split", { direction, mod: "herdr-ade", props });
  return { split: true, space };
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

// Asks the shown editor of a file to save, discard or close (it reads this in render).
export function requestEditor(path, on, action, tab = null) {
  setShared("herdr-ade.editorRequest", { key: fileKey(path, on), action, ...(tab ? { tab } : {}), nonce: Date.now() + Math.random() });
}
