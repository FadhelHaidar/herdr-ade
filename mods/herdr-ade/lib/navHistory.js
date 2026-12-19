// Lightweight navigation history ring buffer for Back / Forward stepping
// across tabs, panes, diffs, and editor files (reopening closed files and
// skipping closed terminals).
export const MAX_ENTRIES = 30;

export function navEntryKey(entry) {
  if (!entry) return "";
  if (entry.tab && entry.pane) return `pane:${entry.space ?? ""}\0${entry.tab}\0${entry.pane}`;
  if (entry.tab) return `tab:${entry.space ?? ""}\0${entry.tab}`;
  if (entry.pane) return `onlypane:${entry.space ?? ""}\0${entry.pane}`;
  if (entry.path) return `path:${entry.space ?? ""}\0${entry.path}`;
  return "";
}

export class NavHistory {
  constructor(limit = MAX_ENTRIES) {
    this.limit = Math.max(1, limit);
    this.entries = [];
    this.index = -1;
  }

  current() {
    return this.index >= 0 && this.index < this.entries.length ? this.entries[this.index] : null;
  }

  canBack() {
    return this.index > 0;
  }

  canForward() {
    return this.index >= 0 && this.index < this.entries.length - 1;
  }

  push(entry) {
    if (!entry || (!entry.tab && !entry.pane && !entry.path)) return false;
    const normalized = {
      kind: entry.kind ?? (entry.path ? "editor" : "tab"),
      space: entry.space ?? null,
      tab: entry.tab ?? null,
      pane: entry.pane ?? null,
      path: entry.path ?? null,
      root: entry.root ?? null,
      on: entry.on ?? null,
      line: entry.line ?? null,
      column: entry.column ?? null,
    };
    const cur = this.current();
    if (cur && navEntryKey(cur) === navEntryKey(normalized)) {
      if (normalized.path && !cur.path) cur.path = normalized.path;
      if (normalized.kind !== "tab" && cur.kind === "tab") cur.kind = normalized.kind;
      if (normalized.line != null) cur.line = normalized.line;
      if (normalized.column != null) cur.column = normalized.column;
      if (normalized.root && !cur.root) cur.root = normalized.root;
      if (normalized.on != null && cur.on == null) cur.on = normalized.on;
      return false;
    }
    if (this.index < this.entries.length - 1) {
      this.entries = this.entries.slice(0, this.index + 1);
    }
    this.entries.push(normalized);
    if (this.entries.length > this.limit) {
      this.entries.shift();
    }
    this.index = this.entries.length - 1;
    return true;
  }

  step(dir, isLive = () => true, currentKey = null) {
    if (dir !== -1 && dir !== 1) return null;
    const avoid = currentKey ?? navEntryKey(this.current());
    for (let i = this.index + dir; i >= 0 && i < this.entries.length; i += dir) {
      const candidate = this.entries[i];
      if (!isLive(candidate) && !candidate.path) continue;
      if (avoid && navEntryKey(candidate) === avoid) continue;
      this.index = i;
      return candidate;
    }
    return null;
  }

  back(isLive, currentKey) {
    return this.step(-1, isLive, currentKey);
  }

  forward(isLive, currentKey) {
    return this.step(1, isLive, currentKey);
  }
}
