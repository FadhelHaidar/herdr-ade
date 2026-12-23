// Find a file (cmd-k / ctrl-shift-k), like herdr-ade's command palette: the
// checkout's files (tracked and untracked, not ignored), fuzzy-ranked; Enter
// opens one in its own tab.
import { div, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Scrollbar, v_virtual_list, VirtualListScrollHandle } from "gpui-base";
import { props, theme, settings, exec, closeOverlay, checking, shared, setShared } from "herdr";
import { t } from "../lib/i18n.js";
import { READ, repoOf } from "../lib/git.js";
import { fileIcon } from "../lib/fileIcons.js";
import { openFile, recentFiles } from "../lib/editor.js";
import { readText } from "../lib/remoteFs.js";
import { isImage } from "../lib/images.js";
import { localWindows, powershell } from "../lib/powershell.js";
import { icon } from "../lib/ui.js";
import { iconSize, radius, space, type } from "../lib/tokens.js";

const LIMIT = 200;
const FILE_CACHE_MAX = 2;
const FILE_CACHE_TTL_MS = 30_000;
const PREVIEW_DEBOUNCE_MS = 80;
const PREVIEW_CACHE_MAX = 24;
const PREVIEW_MAX_LINES = 180;
const PREVIEW_MAX_CHARS = 400_000;
const fileCache = new Map();

const listsEqual = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i]);
const untab = (text) => text.replace(/[^\t]*\t/g, (s) => s.slice(0, -1).padEnd((s.length - 1) - (s.length - 1) % 4 + 4));

/**
 * Slices a file's text into a bounded display window for Finder's preview pane.
 * When `targetLine` (1-based) is given, the window starts ~12 lines above it so
 * the jump target is immediately visible and highlighted.
 */
export function previewWindow(text, targetLine = null, maxLines = PREVIEW_MAX_LINES) {
  const src = String(text ?? "");
  if (!src) return { lines: [], totalLines: 0, truncated: false };
  const clipped = src.length > PREVIEW_MAX_CHARS ? src.slice(0, PREVIEW_MAX_CHARS) : src;
  const all = clipped.replace(/\r?\n$/, "").split(/\r?\n/);
  const totalLines = all.length;
  const hitLine = Number.isInteger(targetLine) && targetLine >= 1 ? Math.min(targetLine, totalLines) : null;
  const startIdx = hitLine && hitLine > 15 ? Math.max(0, hitLine - 13) : 0;
  const endIdx = Math.min(totalLines, startIdx + maxLines);
  const lines = [];
  for (let i = startIdx; i < endIdx; i++) {
    const raw = untab(all[i]);
    lines.push({
      num: i + 1,
      text: raw.length > 300 ? raw.slice(0, 300) + "…" : (raw || " "),
      hit: hitLine === i + 1,
    });
  }
  return { lines, totalLines, truncated: src.length > PREVIEW_MAX_CHARS || endIdx < totalLines };
}

async function nonRepoFiles(root, on) {
  if (localWindows(on)) return powershell(String.raw`param($root)
    $root = [IO.Path]::GetFullPath($root).TrimEnd([char]'\') + '\'
    $dirs = [Collections.Generic.Stack[string]]::new()
    $dirs.Push($root)
    $count = 0
    while ($dirs.Count -and $count -lt 20000) {
      foreach ($item in (Get-ChildItem -LiteralPath ($dirs.Pop()) -Force -ErrorAction SilentlyContinue)) {
        if ($item.PSIsContainer) {
          if ($item.Name -notin '.git', 'node_modules' -and -not ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { $dirs.Push($item.FullName) }
        } else {
          [Console]::Write($item.FullName.Substring($root.Length).Replace('\', '/'))
          [Console]::Write([char]0)
          if ((++$count) -ge 20000) { break }
        }
      }
    }`, [root]);
  const r = await exec("sh", ["-c", 'cd "$1" && find . -type f -not -path "*/.git/*" -not -path "*/node_modules/*" | head -20000 | sed "s|^\\./||" | tr "\\n" "\\0"', "x", root], { on });
  if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
  return r.stdout;
}

/**
 * Strips an optional trailing `:line` or `:line:col` suffix from a Finder query
 * while keeping path colons (e.g. Windows drive letters) intact.
 */
export function parseFinderQuery(raw) {
  const trimmed = String(raw ?? "").trim();
  const m = /^(.*?):(\d+)(?::(\d+))?$/.exec(trimmed);
  if (!m) return { query: trimmed.replace(/\s+/g, ""), line: null, column: null };
  const line = Number(m[2]), col = m[3] ? Number(m[3]) : null;
  if (!Number.isInteger(line) || line < 1) return { query: trimmed.replace(/\s+/g, ""), line: null, column: null };
  return {
    query: m[1].replace(/\s+/g, ""),
    line,
    column: Number.isInteger(col) && col >= 1 ? col : null,
  };
}

// Subsequence match: consecutive letters, word starts and the file name score
// higher; shorter paths win ties. Null when the query isn't in the path.
function score(query, path) {
  if (!query) return 0;
  const q = query.toLowerCase(), p = path.toLowerCase(), base = p.lastIndexOf("/") + 1;
  let s = 0, at = -1, run = 0;
  for (const ch of q) {
    const i = p.indexOf(ch, at + 1);
    if (i < 0) return null;
    run = i === at + 1 ? run + 1 : 0;
    s += 1 + run * 2 + (i >= base ? 2 : 0) + (i === 0 || "/._-".includes(p[i - 1]) ? 3 : 0);
    at = i;
  }
  if (p.slice(base).startsWith(q)) s += 10;
  return s - p.length * 0.01;
}

export class Finder {
  init(p, cx) {
    this.p = p;
    this.files = null; this.at = 0; this.closed = false;
    this.cachedFiles = null; this.cachedQuery = null; this.cachedRecent = null; this.cachedShown = []; this.recentSet = new Set();
    this.previewPath = null; this.previewText = null; this.previewNote = null; this.previewLoading = false;
    this.previewGen = 0; this.previewTask = null; this.previewCache = new Map();
    const cacheKey = `${p.on ?? ""}\u0000${p.cwd ?? ""}`;
    const hit = p.cwd ? fileCache.get(cacheKey) : null;
    if (hit && Date.now() - hit.at < FILE_CACHE_TTL_MS) {
      fileCache.delete(cacheKey);
      fileCache.set(cacheKey, hit);
      this.root = hit.root;
      this.files = hit.files;
    }
    this.scroll = VirtualListScrollHandle.new();
    this.input = InputState.new({ placeholder: t("findPlaceholder") });
    this.input.on("change", (_e, cx) => { this.at = 0; this.schedulePreview(cx); cx.notify(); });
    this.input.on("submit", (_e, cx) => this.pick(this.shown()[this.at], cx));
    this.input.focus();
    this.focusTask = cx.timer.after(200, () => { this.focusTask = null; this.input?.focus(); });
    if (this.files?.length) this.schedulePreview(cx, 0);
    if (checking()) return;
    cx.spawn(async (cx) => {
      try {
        const repo = await repoOf(p.cwd, p.on).catch(() => null);
        this.root = repo?.top ?? p.cwd;
        let names;
        if (repo?.top) {
          const r = await exec("git", [...READ, "ls-files", "--cached", "--others", "--exclude-standard", "-z"], { cwd: this.root, on: p.on });
          if (r.code !== 0) throw new Error(r.stderr || "Cannot list this repo");
          names = r.stdout;
        } else names = await nonRepoFiles(this.root, p.on);
        const nextFiles = [...new Set(names.split("\0").filter(Boolean))];
        if (p.cwd) {
          fileCache.delete(cacheKey);
          fileCache.set(cacheKey, { files: nextFiles, root: this.root, at: Date.now() });
          if (fileCache.size > FILE_CACHE_MAX) fileCache.delete(fileCache.keys().next().value);
        }
        if (this.closed) return;
        if (!listsEqual(this.files, nextFiles)) {
          this.files = nextFiles;
          this.at = Math.min(this.at, Math.max(0, this.shown().length - 1));
          this.schedulePreview(cx, 0);
          cx.notify();
        }
      } catch (e) {
        if (!this.closed && !this.files) {
          this.files = [];
          this.error = String(e?.message ?? e);
          cx.notify();
        }
      }
    });
  }

  close() {
    this.closed = true;
    const ov = props()?.overlay;
    if (ov && shared("herdr-ade.finderOpen") === ov) setShared("herdr-ade.finderOpen", null);
    this.focusTask?.cancel();
    this.previewTask?.cancel();
    this.previewTask = null;
    this.previewCache?.clear();
    this.input?.release?.();
    this.scroll?.release?.();
  }

  schedulePreview(cx, delay = PREVIEW_DEBOUNCE_MS) {
    this.previewTask?.cancel();
    this.previewTask = null;
    const rows = this.shown();
    const file = rows[this.at] ?? null;
    if (!file || !this.root) {
      this.previewPath = null; this.previewText = null; this.previewNote = null; this.previewLoading = false;
      return;
    }
    if (file === this.previewPath && (this.previewText !== null || this.previewNote !== null)) return;
    if (isImage(file)) {
      this.previewPath = file; this.previewText = null; this.previewNote = t("fileBinary"); this.previewLoading = false;
      return;
    }
    const cached = this.previewCache.get(file);
    if (cached) {
      this.previewCache.delete(file);
      this.previewCache.set(file, cached);
      this.previewPath = file; this.previewText = cached.text; this.previewNote = cached.note; this.previewLoading = false;
      return;
    }
    this.previewPath = file;
    this.previewText = null;
    this.previewNote = null;
    this.previewLoading = true;
    if (checking()) return;
    const gen = ++this.previewGen;
    const abs = `${String(this.root).replace(/[\\/]+$/, "")}/${file}`;
    const load = (nextCx) => {
      this.previewTask = null;
      nextCx.spawn(async (spawnCx) => {
        const text = await readText(abs, this.p.on ?? null).catch(() => null);
        if (this.closed || this.previewGen !== gen) return;
        const entry = text === null || text === undefined
          ? { text: null, note: t("fileUnreadable") }
          : text.includes("\0")
            ? { text: null, note: t("fileBinary") }
            : { text, note: null };
        this.previewCache.set(file, entry);
        if (this.previewCache.size > PREVIEW_CACHE_MAX) this.previewCache.delete(this.previewCache.keys().next().value);
        this.previewPath = file;
        this.previewText = entry.text;
        this.previewNote = entry.note;
        this.previewLoading = false;
        spawnCx.notify();
      });
    };
    if (delay <= 0) load(cx);
    else this.previewTask = cx.timer.after(delay, load);
  }

  parsedQuery() {
    return parseFinderQuery(this.input.value());
  }

  shown() {
    const { query: q } = this.parsedQuery();
    if (!this.files) return [];
    const recent = !q && this.root ? recentFiles(this.root, this.p.on) : [];
    const recentKey = recent.join("\0");
    if (this.cachedFiles === this.files && this.cachedQuery === q && this.cachedRecent === recentKey) return this.cachedShown;
    let result;
    if (!q) {
      if (recent.length) {
        const live = new Set(this.files);
        const top = recent.filter((f) => live.has(f));
        const topSet = new Set(top);
        this.recentSet = topSet;
        result = [...top, ...this.files.filter((f) => !topSet.has(f))].slice(0, LIMIT);
      } else {
        this.recentSet = new Set();
        result = this.files.slice(0, LIMIT);
      }
    } else {
      this.recentSet = new Set();
      const out = [];
      for (const f of this.files) { const s = score(q, f); if (s !== null) out.push([s, f]); }
      result = out.sort((a, b) => b[0] - a[0]).slice(0, LIMIT).map(([, f]) => f);
    }
    this.cachedFiles = this.files;
    this.cachedQuery = q;
    this.cachedRecent = recentKey;
    this.cachedShown = result;
    return result;
  }

  pick(file, cx) {
    if (!file || this.busy) return;
    const { line, column } = this.parsedQuery();
    this.busy = true; cx.notify();
    cx.spawn(async (cx) => {
      try { await openFile(cx, { space: this.p.space, path: `${this.root}/${file}`, on: this.p.on, root: this.root, line, column }); }
      finally { closeOverlay(props().overlay); }
    });
  }

  key(e, cx) {
    const m = e.modifiers ?? {};
    if (e.key === "escape" && !m.control && !m.platform && !m.alt && !m.shift) {
      cx.stop_propagation();
      return closeOverlay(props().overlay);
    }
    if (m.control || m.platform || m.alt || m.shift) return;
    const n = this.shown().length;
    if ((e.key === "down" || e.key === "up") && n) {
      this.at = (this.at + (e.key === "down" ? 1 : n - 1)) % n;
      this.scroll?.scroll_to_item?.(this.at);
      this.schedulePreview(cx);
      cx.stop_propagation(); cx.notify();
    }
  }

  previewPane(activeFile, line, th, dark) {
    const font = settings().font_family ?? "JetBrains Mono";
    if (!activeFile) {
      return v_flex().id("finder-preview-empty").flex_1().min_w(0).h_full().items_center().justify_center()
        .text_size(type.meta).text_color(th.dim).child(this.files === null ? "…" : t("noMatches"));
    }
    const win = this.previewText !== null ? previewWindow(this.previewText, line) : null;
    const body = this.previewLoading
      ? div().p(space.xl).text_size(type.meta).text_color(th.dim).child(t("fileLoading"))
      : this.previewNote
        ? div().p(space.xl).text_size(type.meta).text_color(th.dim).child(this.previewNote)
        : !win || !win.lines.length
          ? div().p(space.xl).text_size(type.meta).text_color(th.dim).child(" ")
          : v_flex().w_full().py(space.sm).font_family(font).text_size(type.body)
            .children(win.lines.map((row) => h_flex().w_full().h(19).px(space.md).gap(space.lg).items_center()
              .when(row.hit, (el) => el.bg(th.accent + "22"))
              .child(div().w(36).flex_none().text_right().text_size(type.meta).text_color(row.hit ? th.accent : th.dim).child(String(row.num)))
              .child(div().flex_1().min_w(0).whitespace_nowrap().text_color(th.foreground).child(row.text))));
    return v_flex().flex_1().min_w(0).h_full().bg(th.background)
      .child(h_flex().h(30).flex_none().px(space.lg).gap(space.md).items_center().border_b(1).border_color(th.border).bg(th.raised + "80")
        .child(image(fileIcon(activeFile, false, false, dark)).size(14).flex_none())
        .child(div().flex_1().min_w(0).truncate().text_size(type.meta).text_color(th.muted).child(activeFile))
        .when(Boolean(win && win.totalLines), (el) => el.child(div().flex_none().text_size(type.meta).text_color(th.dim).child(`${win.totalLines}L`))))
      .child(div().flex_1().min_w(0).min_h(0).relative()
        .child(div().id("finder-preview").absolute().inset_0().overflow_scroll().child(body))
        .child(Scrollbar.vertical("finder-preview").absolute().inset_0()));
  }

  render() {
    const th = theme(), dark = Boolean(settings().dark);
    if (this.busy) return div();
    const rows = this.shown();
    const activeFile = rows[this.at] ?? null;
    const { line, column } = this.parsedQuery();
    const jumpLabel = line ? (column ? `:${line}:${column}` : `:${line}`) : "";
    const list = rows.length
      ? v_virtual_list(
          "finder-list",
          rows.length,
          30,
          (i) => rows[i],
          (range) => rows.slice(range.start, range.end).map((f, offset) => {
            const i = range.start + offset;
            const at = f.lastIndexOf("/"), name = f.slice(at + 1), dir = at > 0 ? f.slice(0, at) : "";
            const isRecent = this.recentSet.has(f);
            return h_flex().id(`fd-${i}`).h(30).flex_none().px(space.lg).gap(space.lg).items_center().rounded(radius.control).cursor_pointer()
              .bg(i === this.at ? th.selected : th.popover)
              .hover((s) => s.bg(i === this.at ? th.selected : th.hover))
              .child(image(fileIcon(f, false, false, dark)).size(16).flex_none())
              .child(div().flex_none().max_w(200).truncate().child(name))
              .child(div().flex_1().min_w(0).truncate().text_size(type.meta).text_color(th.dim).child(dir))
              .when(isRecent, (el) => el.child(div().flex_none().text_size(type.meta).text_color(th.dim).child(t("recent"))));
          }),
        ).track_scroll(this.scroll).on_item_click((file, cx) => this.pick(file, cx)).absolute().inset_0()
      : div().id("finder-list").absolute().inset_0().overflow_y_scroll().p(space.md)
          .when(this.files === null, (el) => el.child(div().p(space.xl).text_color(th.dim).child("…")))
          .when(this.files !== null && !rows.length, (el) => el.child(div().p(space.xl).text_color(th.dim).child(this.error ?? t("noMatches"))));
    return v_flex().id("finder").size_full().min_h(0).bg(th.popover).text_color(th.foreground).text_size(type.body)
      .on_key_down((e, cx) => this.key(e, cx))
      .child(h_flex().h(44).flex_none().px(space.xl).gap(space.lg).items_center().border_b(1).border_color(th.border)
        .child(icon("search", iconSize.header).text_color(th.dim))
        .child(div().flex_1().child(Input.new(this.input).h(32).text_size(type.primary).text_color(th.foreground)))
        .when(Boolean(jumpLabel), (el) => el.child(div().id("finder-jump-badge").flex_none().px(space.md).py(space.xs).rounded(radius.tiny).bg(th.raised).text_size(type.meta).text_color(th.accent).child(jumpLabel))))
      .child(h_flex().flex_1().min_w(0).min_h(0)
        .child(div().w(360).flex_none().h_full().min_h(0).relative().border_r(1).border_color(th.border)
          .child(list)
          .child(Scrollbar.vertical("finder-list").viewport_from_layout().absolute().inset_0()))
        .child(this.previewPane(activeFile, line, th, dark)));
  }
}
