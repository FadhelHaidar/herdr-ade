// A file in its own tab: an editor with syntax highlighting and save (cmd-s /
// ctrl-s) on this computer or another machine (lib/remoteFs.js writes both and
// refuses a file that changed underneath), unsaved dot, reload when the file
// changes on disk (or a choice when there are unsaved edits), a recovery copy
// while unsaved (Herdr can close a tab without asking), find in the file (ctrl-f),
// go to a line (ctrl-g), soft wrap, auto-save (off until turned on), markdown
// edit / split / preview, and images.
import { div, image } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, InputState, Input, TextView, Scrollbar, ScrollHandle } from "gpui-base";
import { theme, settings, shared, setShared, focused, spaces, panes, run } from "herdr";
import * as fs from "fs/promises";
import { t } from "../lib/i18n.js";
import { fileIcon } from "../lib/fileIcons.js";
import { fileKey, setDirty, jumpPosition, lineColumnOffset, offsetPosition, findMatches, adoptEditorTab, adoptEditorPane, recordEditorPane, forgetEditorPane, openInSplit, editorTabs, LANG, commentLang, toggleComments } from "../lib/editor.js";
import { IMAGE_CACHE, normalizedAppHome, cacheImage, ensureDrawable, pruneImageCache, isImage, isSvg, imageSize, parseImageSize, formatBytes, fit } from "../lib/images.js";
import { splitMarkdownScrollBlocks, detectDiagramType, renderMermaidSvg, renderWithMmdc, maxCodeColumns, refenceCode } from "../lib/mermaid.js";
import { readText, saveText } from "../lib/remoteFs.js";
import { paused, poll } from "../lib/repoCache.js";
import { button, icon } from "../lib/ui.js";
import { iconSize, radius, space, type } from "../lib/tokens.js";

const MARKDOWN = /\.(md|mdx|markdown)$/i;
const MERMAID_FILE = /\.(mmd|mermaid)$/i;
const isMermaidFile = (path) => MERMAID_FILE.test(path);
const AUTOSAVE_KEY = "herdr-ade.autoSave";
const WRAP_KEY = "herdr-ade.softWrap";
const IMG_BG_KEY = "herdr-ade.imgBg";
const SVG_MODE_KEY = "herdr-ade.svgMode";
const AUTOSAVE_MS = 800;
const RECOVERY_MS = 1500;
export const HIBERNATE_MS = 5 * 60_000;
const ZOOM_STEPS = [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4];
const MD_PAD = 20;
const MD_GAP = 12;

function blockTopIndex(y, heights, count) {
  if (count <= 0) return 0;
  let pos = MD_PAD;
  for (let i = 0; i < count; i++) {
    const h = heights[i] > 0 ? heights[i] : 0;
    const bottom = pos + h;
    if (bottom > y) return i;
    pos = bottom + MD_GAP;
  }
  return count - 1;
}

export function pickScrollRestoreIndex(saved, heights, count, currentViewportH = 0, currentMode = null) {
  if (!saved || !(saved.y > 0) || count <= 1) return null;
  let measured = 0;
  const tops = new Array(count);
  const bottoms = new Array(count);
  let pos = MD_PAD;
  for (let i = 0; i < count; i++) {
    const h = heights?.[i] > 0 ? heights[i] : 0;
    if (h > 0) measured++;
    tops[i] = pos;
    bottoms[i] = pos + h;
    pos = bottoms[i] + MD_GAP;
  }
  if (measured >= Math.min(count, 2)) {
    const vpH = currentViewportH > 0 ? currentViewportH : (saved.viewportH || 0);
    let targetY = saved.y;
    if (saved.mode && currentMode && saved.mode !== currentMode && Number.isInteger(saved.topIdx)) {
      const topIdx = Math.max(0, Math.min(saved.topIdx, count - 1));
      targetY = Math.max(0, tops[topIdx] - MD_PAD);
    }
    if (targetY <= 0) return null;
    const totalH = bottoms[count - 1] + MD_PAD;
    const maxScroll = Math.max(0, totalH - vpH);
    const wanted = Math.min(targetY, maxScroll);
    if (wanted <= 0) return null;
    // ScrollHandle.scroll_to_item(i) from offset 0 lands at min(maxScroll, max(0, bottoms[i] - vpH)).
    let bestIdx = 0;
    let bestErr = wanted;
    for (let i = 0; i < count; i++) {
      const landed = Math.min(maxScroll, Math.max(0, bottoms[i] - vpH));
      const err = Math.abs(landed - wanted);
      if (err < bestErr) {
        bestErr = err;
        bestIdx = i;
      }
    }
    return bestIdx > 0 ? bestIdx : null;
  }
  if (saved.contentH > 0) {
    const frac = Math.min(1, (saved.y + (saved.viewportH || 0)) / saved.contentH);
    const idx = Math.min(count - 1, Math.max(0, Math.round(frac * count) - 1));
    return idx > 0 ? idx : null;
  }
  return null;
}
const hash = (s) => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0; return h.toString(36); };
const mermaidThemeSig = (th) => [th.background, th.raised, th.border, th.foreground, th.muted, th.dim, th.accent, th.ansi1, th.ansi2, th.ansi3, th.ansi4, th.ansi5, th.ansi6].join(",");
const mermaidCacheHash = (source, th) => `${hash(source)}-${hash(mermaidThemeSig(th))}`;
const MERMAID_LRU_MAX = 40;
const MERMAID_TAB_MAX = 64;
const mermaidWritten = new Map(); // `${home}\0${key}` -> { rel, width, height, type }
const activeEditors = new Set();
let mermaidFileSeq = 0;
let editorSeq = 0;

const CODE_CH = 8;

function codeBlockWidth(source) {
  const max = maxCodeColumns(source);
  return max ? Math.round(max * CODE_CH) + 24 : 0;
}

const fileExistsOnDisk = (abs) =>
  typeof fs.exists === "function"
    ? fs.exists(abs).catch(() => false)
    : fs.readFile(abs, "utf8").then(() => true, () => false);

function activeMermaidRels() {
  const keep = new Set();
  for (const ed of activeEditors) {
    for (const entry of ed.mermaidEntries?.values?.() ?? []) {
      if (entry?.rel) keep.add(entry.rel);
    }
  }
  return keep;
}

function evictPrunedMermaid(pruned) {
  if (!pruned?.length) return;
  const dropped = new Set(pruned);
  for (const [diskKey, meta] of mermaidWritten) {
    if (dropped.has(meta.rel)) mermaidWritten.delete(diskKey);
  }
  for (const ed of activeEditors) {
    for (const [k, entry] of ed.mermaidEntries ?? []) {
      if (entry?.rel && dropped.has(entry.rel)) ed.mermaidEntries.delete(k);
    }
  }
}

// A small icon toggle for the editor's own toolbar.
function toggleButton(id, th, name, on, onClick, label) {
  return div().id(id).size(24).flex_none().flex().items_center().justify_center().rounded(radius.tiny).cursor_pointer()
    .bg(on ? th.raised : th.background).hover((s) => s.bg(th.hover)).tooltip(label)
    .on_click(onClick)
    .child(icon(name, iconSize.inline).text_color(on ? th.foreground : th.dim));
}

export class EditorPart {
  static COMMANDS = ["focus", "save", "findInFile", "gotoLine", "toggleComment", "toggleWrap", "toggleAutoSave", "splitRight"];

  editorVisible() {
    return Boolean(this.state && (this.kind === "text" || this.mode !== "preview"));
  }

  command(name, cx) {
    if (name === "focus") {
      if (!this.isShown()) return;
      if (this.find) this.find.input.focus();
      else if (this.editorVisible()) this.state.focus();
      else this.rootFocus?.focus?.();
      return;
    }
    if (name === "findInFile" || name === "gotoLine") {
      // Find is the one command a shown editor answers for without holding the
      // keyboard: the bar takes it. A split copy still waits to be the focused pane.
      if (this.closed || !this.isShown() || (this.isSplit && !this.front())) return;
      // The release of the press that asked for it must not toggle the bar again.
      this.findCmdAt = Date.now();
      return this.toggleFind(name === "findInFile" ? "find" : "line", cx);
    }
    if (!this.front()) return;
    if (name === "save") return this.save(cx);
    if (name === "toggleComment") this.toggleComment(cx);
    else if (name === "toggleWrap") this.toggleWrap(cx);
    else if (name === "toggleAutoSave") this.toggleAutoSave(cx);
    else if (name === "splitRight") this.splitRight();
  }

  // The same file, beside this pane, with the caret where it was: the terminal
  // it came from keeps the left side.
  splitRight() {
    if (!this.state) return;
    const at = offsetPosition(this.state.value(), this.state.selected_range()?.start ?? 0);
    openInSplit({ space: this.space, path: this.path, on: this.on, root: this.root, line: at?.line, column: at?.column });
  }

  // Commands belong strictly to the visible editor instance holding keyboard
  // focus, so split copies never both fire and the right drawer never leaks in.
  front() {
    if (this.closed || !this.isShown()) return false;
    return Boolean(this.editorFocused || this.findFocused || this.rootFocus?.is_focused?.());
  }

  // Ctrl+F / Ctrl+G open their bar; either key closes whichever bar is open.
  toggleFind(mode, cx) {
    if (this.find) return this.closeFind(cx);
    this.openFind(mode, cx);
  }

  // The code editor binds Ctrl+F to its own search, which wins over the mod's
  // key command while it has the keyboard. The release is not bound and still
  // travels the focus path, so the bar answers on that.
  findChord(e) {
    const m = e.modifiers ?? {};
    if (m.alt || m.shift || !(m.control || m.platform)) return null;
    return e.key === "f" ? "find" : e.key === "g" ? "line" : null;
  }

  init(p, cx) {
    this.path = p.path; this.on = p.on ?? null; this.root = p.root ?? null; this.space = p.space ?? null;
    this.isSplit = p.split === true;
    this.paneId = p.pane ?? null;
    this.adoptPaneTask = null;
    this.closed = false;
    this.rootFocus = cx.focus_handle?.() ?? null;
    this.editorFocused = false;
    this.findFocused = false;
    this.initialFocusTask = null;
    this.findFocusTask = null;
    this.findRefocusTask = null;
    this.key = fileKey(this.path, this.on);
    this.recoveryKey = hash(this.key);
    this.id = `${this.recoveryKey}-${++editorSeq}`;
    this.kind = "loading"; // text | markdown | mermaid | svg | image | binary | missing | error
    this.mode = isSvg(this.path) ? (localStorage.getItem(SVG_MODE_KEY) ?? "preview") : (localStorage.getItem("mdMode") ?? "split");
    this.imgBg = localStorage.getItem(IMG_BG_KEY) ?? "canvas"; // canvas | dark | light
    this.zoom = null; // null = Fit, else multiplier
    this.viewSize = null;
    // Scroll positions outlive the drawn element (hidden tabs draw nothing), so
    // each scrollable canvas keeps a handle for the kind this tab can show.
    this.mdScroll = MARKDOWN.test(this.path) ? ScrollHandle.new() : null;
    this.mermaidScroll = isMermaidFile(this.path) ? ScrollHandle.new() : null;
    this.imageScroll = (isImage(this.path) || isSvg(this.path)) ? ScrollHandle.new() : null;
    this.mdBlockHeights = [];
    this.savedMdScroll = null;
    this.mdMounted = false;
    this.restoringMdScroll = false;
    this.mdScrollCaptureTask = null;
    this.mdScrollRestoreTask = null;
    this.mdScrollVerifyTask = null;
    this.imgGen = 0;
    this.svgPreviewTask = null;
    this.mermaidPreviewTask = null;
    this.mermaidEntries = new Map();
    this.mermaidShowCode = new Set();
    this.lastSplitText = null;
    this.lastSplitSegments = null;
    this.recoveryTask = null;
    this.autoSave = localStorage.getItem(AUTOSAVE_KEY) === "on";
    this.wrap = localStorage.getItem(WRAP_KEY) === "on";
    this.state = null; this.saved = null; this.dirty = false; this.banner = null; this.request = null;
    this.find = null; this.inputs = {}; this.autoSaveTask = null;
    this.findCmdAt = 0;
    this.pendingJump = jumpPosition(p.line, p.column); this.jumpNonce = null; this.jumpScheduled = false;
    this.autoFocus = p.autoFocus !== false;
    this.jumpAutoFocus = this.autoFocus;
    this.lastPolledAt = Date.now();
    this.hiddenSince = null;
    this.hibernated = false;
    this.hibernatedCursor = null;
    this.wakeTask = null;
    this.wasShown = this.isShown();
    this.recovery = `${normalizedAppHome()}/${IMAGE_CACHE}/recovery/${this.recoveryKey}.txt`; this.recoveredHash = null;
    activeEditors.add(this);
    cx.spawn(async (cx) => { await this.load(cx); });
    this.pollTask = poll(cx, (cx) => this.poll(cx));
    if (this.isSplit) {
      if (this.paneId) recordEditorPane(this.paneId, { path: this.path, on: this.on, space: this.space, tab: focused()?.tab ?? null });
      else this.adoptPaneTask = adoptEditorPane(cx, { space: this.space, path: this.path, on: this.on }, (paneId) => { this.paneId = paneId; });
    } else if (this.space) {
      adoptEditorTab(cx, { space: this.space, path: this.path, on: this.on });
    }
  }

  async writeSvgCache(text) {
    const home = normalizedAppHome();
    const prevRel = this.image?.rel;
    const rel = `${IMAGE_CACHE}/view/${this.id}-${++this.imgGen}.svg`;
    const abs = `${home}/${rel}`;
    await fs.mkdir(abs.slice(0, abs.lastIndexOf("/")), { recursive: true });
    await fs.writeFile(abs, text);
    const head = text.slice(0, 4096);
    const size = parseImageSize(Array.from(head, (ch) => ch.charCodeAt(0) & 0xff), "svg");
    this.image = { rel, size, bytes: text.length, ext: "SVG" };
    if (prevRel && prevRel !== rel) fs.unlink(`${home}/${prevRel}`).catch(() => {});
    pruneImageCache().catch(() => {});
  }

  // Focus after load/wake/mode-switch once GPUI mounts the newly drawn control.
  scheduleInitialFocus(cx, { force = false } = {}) {
    if (this.closed || this.pendingJump || !this.isShown() || (!force && !this.autoFocus)) return;
    this.initialFocusTask?.cancel?.();
    this.initialFocusTask = cx.timer.after(30, () => {
      this.initialFocusTask = null;
      if (this.closed || !this.isShown() || this.find || this.findFocused || this.editorFocused || this.rootFocus?.is_focused?.()) return;
      if (this.editorVisible()) this.state.focus();
      else this.rootFocus?.focus?.();
    });
  }

  async load(cx) {
    try {
      if (isSvg(this.path)) {
        const text = await readText(this.path, this.on);
        if (text === null) { this.kind = "missing"; return; }
        this.saved = text;
        setDirty(this.path, this.on, false);
        this.makeState(text);
        await this.writeSvgCache(text);
        this.kind = "svg";
        const rec = await fs.readFile(this.recovery, "utf8").catch(() => null);
        if (rec !== null && rec !== text) this.banner = { kind: "recover", text: rec };
        this.scheduleInitialFocus(cx);
        return;
      }
      if (isImage(this.path)) {
        const home = normalizedAppHome();
        const prevRel = this.image?.rel;
        const ext = this.path.split(".").pop().toLowerCase();
        const rawRel = `${IMAGE_CACHE}/view/${this.id}-${++this.imgGen}.${ext}`;
        const bytes = await cacheImage(this.path, rawRel, this.on);
        const size = await imageSize(rawRel);
        const rel = await ensureDrawable(rawRel);
        this.image = { rel, size: size ?? await imageSize(rel), bytes, ext: ext.toUpperCase() };
        if (prevRel && prevRel !== rel) fs.unlink(`${home}/${prevRel}`).catch(() => {});
        pruneImageCache().catch(() => {});
        this.kind = "image";
        this.scheduleInitialFocus(cx);
        return;
      }
      const text = await readText(this.path, this.on);
      if (text === null) { this.kind = "missing"; return; }
      if (text.includes("\0")) { this.kind = "binary"; return; }
      this.saved = text;
      // A tab closed while unsaved leaves its flag behind; a fresh load is clean.
      setDirty(this.path, this.on, false);
      this.makeState(text);
      this.kind = isMermaidFile(this.path) ? "mermaid" : MARKDOWN.test(this.path) ? "markdown" : "text";
      if (this.kind === "mermaid" || this.kind === "markdown") {
        await this.syncMermaid(text, theme(), cx);
      }
      const rec = await fs.readFile(this.recovery, "utf8").catch(() => null);
      if (rec !== null && rec !== text) this.banner = { kind: "recover", text: rec };
      this.scheduleInitialFocus(cx);
    } catch (e) {
      this.kind = "error"; this.error = String(e?.message ?? e);
    } finally { cx.notify(); }
  }

  markdownSegments(text) {
    if (this.lastSplitText === text && this.lastSplitSegments) return this.lastSplitSegments;
    const segs = splitMarkdownScrollBlocks(text);
    this.lastSplitText = text;
    this.lastSplitSegments = segs;
    if (this.mdBlockHeights.length > segs.length) this.mdBlockHeights.length = segs.length;
    return segs;
  }

  cancelMdScrollTimers() {
    this.mdScrollCaptureTask?.cancel?.(); this.mdScrollCaptureTask = null;
    this.mdScrollRestoreTask?.cancel?.(); this.mdScrollRestoreTask = null;
    this.mdScrollVerifyTask?.cancel?.(); this.mdScrollVerifyTask = null;
  }

  captureMdScroll() {
    if (this.closed || !this.mdScroll || this.restoringMdScroll) return;
    const off = this.mdScroll.offset?.();
    const vp = this.mdScroll.viewport_size?.();
    const cs = this.mdScroll.content_size?.();
    if (!off || typeof off.y !== "number" || !vp || !(vp.height > 0) || !cs || !(cs.height > 0)) return;
    const y = Math.max(0, Math.abs(off.y));
    const count = this.lastSplitSegments?.length ?? 0;
    const topIdx = blockTopIndex(y, this.mdBlockHeights, count);
    this.savedMdScroll = { y, viewportH: vp.height, contentH: cs.height, topIdx, mode: this.mode };
  }

  // Captures scrollbar thumb drags on mouse release without putting a JS hook
  // on every wheel/trackpad tick (which would cross QuickJS at 60-120 Hz).
  noteMdScrollRelease(cx) {
    if (this.closed || !this.mdScroll || !this.mdMounted || this.restoringMdScroll || this.mdScrollCaptureTask) return;
    this.mdScrollCaptureTask = cx.timer.after(30, () => {
      this.mdScrollCaptureTask = null;
      this.captureMdScroll();
    });
  }

  scheduleMdScrollRestore(cx) {
    if (this.closed || !this.mdScroll || !this.savedMdScroll || !(this.savedMdScroll.y > 0)) return;
    this.restoringMdScroll = true;
    this.mdScrollRestoreTask?.cancel?.();
    this.mdScrollVerifyTask?.cancel?.();
    const apply = (runCx) => {
      if (this.closed || !this.mdScroll || !this.savedMdScroll || !(this.savedMdScroll.y > 0)) return false;
      const count = this.lastSplitSegments?.length ?? (this.state ? this.markdownSegments(this.state.value()).length : 0);
      const vpH = this.mdScroll.viewport_size?.()?.height ?? 0;
      const idx = pickScrollRestoreIndex(this.savedMdScroll, this.mdBlockHeights, count, vpH, this.mode);
      if (idx === null) return false;
      this.mdScroll.scroll_to_item(idx);
      runCx.notify();
      return true;
    };
    this.mdScrollRestoreTask = cx.timer.after(0, (nextCx) => {
      this.mdScrollRestoreTask = null;
      if (this.closed || !this.isShown() || this.mode === "edit") {
        this.restoringMdScroll = false;
        return;
      }
      if (!apply(nextCx)) {
        this.restoringMdScroll = false;
        return;
      }
      this.mdScrollVerifyTask = nextCx.timer.after(60, (verifyCx) => {
        this.mdScrollVerifyTask = null;
        if (this.closed || !this.mdScroll || !this.isShown() || this.mode === "edit") {
          this.restoringMdScroll = false;
          return;
        }
        const nowY = Math.abs(this.mdScroll.offset?.()?.y ?? 0);
        if (nowY < 1 && this.savedMdScroll?.y > 0 && apply(verifyCx)) {
          this.mdScrollVerifyTask = verifyCx.timer.after(60, () => {
            this.mdScrollVerifyTask = null;
            this.restoringMdScroll = false;
          });
        } else {
          this.restoringMdScroll = false;
        }
      });
    });
  }

  onMdViewportLayout(_size, cx) {
    if (this.closed || !this.mdScroll || this.restoringMdScroll) return;
    const curY = Math.abs(this.mdScroll.offset?.()?.y ?? 0);
    if (this.savedMdScroll && this.savedMdScroll.y > 0 && curY < 1) {
      this.scheduleMdScrollRestore(cx);
    } else if (curY >= 1) {
      this.captureMdScroll();
    }
  }

  rememberMermaidEntry(key, entry) {
    this.mermaidEntries.delete(key);
    this.mermaidEntries.set(key, entry);
    while (this.mermaidEntries.size > MERMAID_TAB_MAX) {
      const oldest = this.mermaidEntries.keys().next().value;
      if (oldest === undefined) break;
      this.mermaidEntries.delete(oldest);
    }
  }

  async renderOneMermaid(source, th, precomputed = null) {
    const key = mermaidCacheHash(source, th);
    const home = normalizedAppHome();
    const diskKey = `${home}\0${key}`;
    const existing = this.mermaidEntries.get(key);
    if (existing?.status === "unsupported") return existing;
    if (existing?.status === "ready") {
      if (await fileExistsOnDisk(`${home}/${existing.rel}`)) return existing;
      this.mermaidEntries.delete(key);
      mermaidWritten.delete(diskKey);
    }
    const cached = mermaidWritten.get(diskKey);
    if (cached && (await fileExistsOnDisk(`${home}/${cached.rel}`))) {
      mermaidWritten.delete(diskKey);
      mermaidWritten.set(diskKey, cached);
      const entry = { status: "ready", ...cached };
      this.rememberMermaidEntry(key, entry);
      return entry;
    }
    if (cached) mermaidWritten.delete(diskKey);

    const native = precomputed ?? renderMermaidSvg(source, th);
    let svgText = null, width = 640, height = 360, type = native.type ?? detectDiagramType(source);
    if (!native.unsupported) {
      svgText = native.svg; width = native.width; height = native.height;
    } else {
      const mmdc = await renderWithMmdc(source, Boolean(settings().dark)).catch(() => null);
      if (mmdc) {
        svgText = mmdc.svg; width = mmdc.width; height = mmdc.height;
      } else {
        const entry = { status: "unsupported", type };
        this.rememberMermaidEntry(key, entry);
        return entry;
      }
    }
    const stamp = `${Date.now().toString(36).padStart(9, "0")}-${(++mermaidFileSeq).toString(36).padStart(4, "0")}`;
    const rel = `${IMAGE_CACHE}/mermaid/${stamp}-${key}.svg`;
    const abs = `${home}/${rel}`;
    await fs.mkdir(abs.slice(0, abs.lastIndexOf("/")), { recursive: true });
    await fs.writeFile(abs, svgText);
    const meta = { rel, width, height, type };
    mermaidWritten.delete(diskKey);
    mermaidWritten.set(diskKey, meta);
    while (mermaidWritten.size > MERMAID_LRU_MAX) {
      const oldest = mermaidWritten.keys().next().value;
      if (oldest === undefined) break;
      mermaidWritten.delete(oldest);
    }
    const entry = { status: "ready", ...meta };
    this.rememberMermaidEntry(key, entry);
    pruneImageCache(MERMAID_LRU_MAX, { keep: activeMermaidRels }).then(evictPrunedMermaid).catch(() => {});
    return entry;
  }

  async syncMermaid(text, th, _cx) {
    const sources = this.kind === "mermaid"
      ? [text]
      : this.markdownSegments(text).filter((s) => s.kind === "mermaid").map((s) => s.source);
    if (!sources.length) return;
    await Promise.all(sources.map((src) => this.renderOneMermaid(src, th).catch(() => {})));
  }

  mermaidEntry(source, th, cx) {
    const key = mermaidCacheHash(source, th);
    const hit = this.mermaidEntries.get(key);
    if (hit) return hit;
    const diskKey = `${normalizedAppHome()}\0${key}`;
    const cached = mermaidWritten.get(diskKey);
    if (cached) {
      mermaidWritten.delete(diskKey);
      mermaidWritten.set(diskKey, cached);
      const entry = { status: "ready", ...cached };
      this.rememberMermaidEntry(key, entry);
      return entry;
    }
    // While the 250ms edit debounce is pending, don't parse or spawn mmdc on half-typed text.
    if (this.mermaidPreviewTask) return { status: "pending", type: detectDiagramType(source) };
    const native = renderMermaidSvg(source, th);
    const pending = { status: "pending", type: native.type ?? detectDiagramType(source) };
    this.rememberMermaidEntry(key, pending);
    cx.spawn(async (cx) => {
      try {
        await this.renderOneMermaid(source, th, native);
      } catch {
        if (this.mermaidEntries.get(key) === pending) this.mermaidEntries.delete(key);
      } finally {
        if (!this.closed) cx.notify();
      }
    });
    return pending;
  }

  makeState(text) {
    const th = theme(), ext = this.path.includes(".") ? this.path.split(".").pop().toLowerCase() : "txt";
    this.state = EditorState.new({
      language: LANG[ext] ?? ext, value: text, soft_wrap: this.wrap,
      font_family: settings().font_family, font_size: 13,
      syntax: { keyword: th.ansi5, string: th.ansi2, comment: th.dim, function: th.ansi4, type: th.ansi3, number: th.ansi1, constant: th.ansi6 },
    });
    this.state.on("change", (_e, cx) => this.changed(cx));
    this.state.on("focus", () => { this.editorFocused = true; });
    this.state.on("blur", () => { this.editorFocused = false; });
  }

  changed(cx) {
    const text = this.state.value();
    const dirty = text !== this.saved;
    const hasMermaid = this.kind === "mermaid" || (this.kind === "markdown" && (this.markdownSegments(text).some((s) => s.kind === "mermaid") || this.lastSplitSegments?.some((s) => s.kind === "mermaid")));
    if (hasMermaid && this.mode !== "edit") {
      this.mermaidPreviewTask?.cancel();
      this.mermaidPreviewTask = cx.timer.after(250, (cx) => {
        this.mermaidPreviewTask = null;
        if (this.closed || !this.state) return;
        cx.spawn(async (cx) => {
          if (this.closed || !this.state) return;
          await this.syncMermaid(this.state.value(), theme(), cx);
          if (!this.closed) cx.notify();
        });
      });
    }
    if (dirty !== this.dirty) { this.dirty = dirty; setDirty(this.path, this.on, dirty); cx.notify(); }
    else if (this.kind === "markdown" && !hasMermaid && this.mode !== "edit") cx.notify();
    if (this.kind === "svg" && this.mode !== "edit") {
      this.svgPreviewTask?.cancel();
      this.svgPreviewTask = cx.timer.after(250, (cx) => {
        this.svgPreviewTask = null;
        if (this.closed || !this.state) return;
        cx.spawn(async (cx) => {
          if (this.closed || !this.state) return;
          try { await this.writeSvgCache(this.state.value()); if (!this.closed) cx.notify(); } catch {}
        });
      });
    }
    this.queueRecovery(cx);
    this.queueAutoSave(cx);
  }

  queueRecovery(cx) {
    if (!this.state) return;
    this.recoveryTask?.cancel();
    if (!this.dirty) { this.keepRecovery(); return; }
    this.recoveryTask = cx.timer.after(RECOVERY_MS, () => { this.recoveryTask = null; this.keepRecovery(); });
  }

  // Auto-save is off until the person turns it on in the toolbar: it writes
  // after a pause in typing, and a failed save stops it until the next change.
  queueAutoSave(cx) {
    if (!this.autoSave || !this.dirty || this.saving || this.banner) return;
    this.autoSaveTask?.cancel();
    this.autoSaveTask = cx.timer.after(AUTOSAVE_MS, (cx) => { this.autoSaveTask = null; this.save(cx); });
  }

  // While unsaved, a copy lives in the mod's cache; it goes once saved or discarded.
  keepRecovery() {
    if (!this.state) return;
    const text = this.dirty ? this.state.value() : null;
    const sig = text === null ? null : `${text.length}:${hash(text)}`;
    if (sig === this.recoveredHash) return;
    this.recoveredHash = sig;
    if (text === null) fs.unlink(this.recovery).catch(() => {});
    else fs.mkdir(`${normalizedAppHome()}/${IMAGE_CACHE}/recovery`, { recursive: true }).then(() => fs.writeFile(this.recovery, text)).catch(() => {});
  }

  markSaved(text) {
    const stillDirty = Boolean(this.state && this.state.value() !== text);
    this.saved = text; this.dirty = stillDirty; this.banner = null;
    setDirty(this.path, this.on, stillDirty);
    this.recoveredHash = null;
    if (!stillDirty) fs.unlink(this.recovery).catch(() => {});
    return stillDirty;
  }

  save(cx, then) {
    if (!this.state || this.saving) return;
    if (!this.dirty) { then?.(); return; }
    const text = this.state.value();
    this.saving = true; cx.notify();
    cx.spawn(async (cx) => {
      try {
        await saveText(this.path, text, this.saved, this.on);
        const stillDirty = this.markSaved(text);
        if (stillDirty) { this.queueRecovery(cx); this.queueAutoSave(cx); }
        else then?.();
      }
      catch (e) { this.banner = this.saveBanner(e); }
      finally { this.saving = false; cx.notify(); }
    });
  }

  // A save that did not happen says which kind of no it was, because the way
  // out differs: reload for a conflict, a smaller file for a size limit.
  saveBanner(e) {
    if (e?.kind === "conflict") return { kind: "conflict" };
    if (e?.kind === "tooLarge") return { kind: "save", text: t("saveTooLarge") };
    if (e?.kind === "unavailable") return { kind: "save", text: t("saveUnavailable") };
    return { kind: "save", text: String(e?.message ?? e) };
  }

  isShown() {
    const allSpaces = spaces();
    if (!allSpaces.length) return true;
    const sp = this.space != null ? allSpaces.find((s) => s.id === this.space) : allSpaces.find((s) => s.active);
    if (sp && !sp.active) return false;
    if (this.isSplit) {
      const activeTab = (sp?.tabs ?? []).find((t) => t.active);
      const allPanes = panes();
      if (activeTab && allPanes.length) {
        return allPanes.some((p) => p.tab === activeTab.id && p.mod === "herdr-ade");
      }
      return true;
    }
    const mine = this.ownTab();
    if (!mine) return true;
    const tab = (sp?.tabs ?? []).find((t) => t.id === mine) ?? allSpaces.flatMap((s) => s.tabs ?? []).find((t) => t.id === mine);
    return tab ? Boolean(tab.active) : true;
  }

  hibernate() {
    if (this.hibernated || this.dirty || this.saving || this.banner) return;
    this.hibernatedCursor = this.state?.selected_range?.() ?? null;
    this.state?.release?.();
    this.state = null;
    this.editorFocused = false;
    this.findFocused = false;
    this.initialFocusTask?.cancel?.(); this.initialFocusTask = null;
    this.findFocusTask?.cancel?.(); this.findFocusTask = null;
    this.findRefocusTask?.cancel?.(); this.findRefocusTask = null;
    for (const k of Object.keys(this.inputs ?? {})) {
      this.inputs[k]?.release?.();
      delete this.inputs[k];
    }
    this.find = null;
    this.saved = null;
    this.recoveredHash = null;
    this.lastSplitText = null;
    this.lastSplitSegments = null;
    this.mermaidEntries?.clear?.();
    this.svgPreviewTask?.cancel?.(); this.svgPreviewTask = null;
    this.mermaidPreviewTask?.cancel?.(); this.mermaidPreviewTask = null;
    this.recoveryTask?.cancel?.(); this.recoveryTask = null;
    this.autoSaveTask?.cancel?.(); this.autoSaveTask = null;
    this.cancelMdScrollTimers();
    this.mdMounted = false;
    this.restoringMdScroll = false;
    if (this.image?.rel) {
      fs.unlink(`${normalizedAppHome()}/${this.image.rel}`).catch(() => {});
      this.image = null;
    }
    this.hibernated = true;
    this.kind = "loading";
  }

  wake(cx) {
    this.wakeTask = null;
    if (this.closed || !this.hibernated) return;
    this.hibernated = false;
    this.autoFocus = true;
    cx.spawn(async (cx) => {
      await this.load(cx);
      if (!this.closed && this.state && this.hibernatedCursor) {
        const len = this.state.value().length;
        const start = Math.min(this.hibernatedCursor.start ?? 0, len);
        const end = Math.min(this.hibernatedCursor.end ?? start, len);
        this.state.set_selected_range({ start, end });
        this.hibernatedCursor = null;
        cx.notify();
      }
    });
  }

  // Changed on disk: take it when nothing's unsaved, else ask. Nothing to check
  // while the window is away or the tab is in the background.
  poll(cx) {
    if (this.closed || this.polling || this.saving || paused()) return;
    const shown = this.isShown();
    this.wasShown = shown;
    if (!shown) {
      if (this.mdMounted) {
        this.mdMounted = false;
        this.captureMdScroll();
      }
      this.hiddenSince ??= Date.now();
      if (!this.dirty && !this.banner && !this.hibernated && (this.state || this.image) && Date.now() - this.hiddenSince >= HIBERNATE_MS) {
        this.hibernate();
      }
      return;
    }
    this.hiddenSince = null;
    if (this.kind === "markdown" && this.mode !== "edit" && this.mdMounted) {
      this.captureMdScroll();
    }
    if (!this.state) return;
    this.polling = true;
    this.lastPolledAt = Date.now();
    cx.spawn(async (cx) => {
      try {
        const disk = await readText(this.path, this.on).catch(() => undefined);
        if (this.closed || !this.state) return;
        if (disk === undefined || disk === null || disk === this.saved || this.banner?.kind === "changed") return;
        if (!this.dirty) {
          this.saved = disk;
          this.state.set_value(disk);
          if (this.kind === "mermaid" || this.kind === "markdown") await this.syncMermaid(disk, theme(), cx);
        } else this.banner = { kind: "changed", disk };
        if (!this.closed) cx.notify();
      } finally { this.polling = false; }
    });
  }

  reload(cx) {
    cx.spawn(async (cx) => {
      const disk = await readText(this.path, this.on).catch(() => null);
      if (disk === null) return;
      this.state.set_value(disk); this.markSaved(disk);
      if (this.kind === "mermaid" || this.kind === "markdown") await this.syncMermaid(disk, theme(), cx);
      cx.notify();
    });
  }

  ownTab() {
    const hit = Object.entries(editorTabs()).find(([, e]) =>
      e.path === this.path && (e.on ?? null) === (this.on ?? null) && (this.space == null || (e.space ?? null) === this.space));
    return hit?.[0] ?? null;
  }

  myTab() {
    return this.ownTab() ?? focused()?.tab ?? null;
  }

  // Find in the file and go to a line share one bar: Enter/Shift+Enter briefly
  // reveal the match in the editor, then return focus to the Find input so
  // repeated steps keep navigating instead of typing a newline over the match.
  inputFor(mode) {
    if (this.inputs[mode]) return this.inputs[mode];
    const input = InputState.new({ placeholder: mode === "line" ? t("goToLine") : t("findInFile") });
    input.on("change", (_e, cx) => { if (this.find) { this.find.at = -1; cx.notify(); } });
    input.on("submit", (_e, cx) => this.step(1, cx));
    input.on("focus", () => { if (this.find?.input === input) this.findFocused = true; });
    input.on("blur", () => { if (this.find?.input === input) this.findFocused = false; });
    this.inputs[mode] = input;
    return input;
  }

  openFind(mode, cx) {
    if (!this.editorVisible()) return;
    this.initialFocusTask?.cancel?.();
    this.initialFocusTask = null;
    this.findFocusTask?.cancel?.();
    this.findFocusTask = null;
    this.findRefocusTask?.cancel?.();
    this.findRefocusTask = null;
    this.find = { mode, at: -1, input: this.inputFor(mode) };
    this.findFocused = true;
    cx.notify();
    this.findFocusTask = cx.timer.after(30, (cx) => {
      this.findFocusTask = null;
      if (this.closed || !this.isShown() || !this.find) return;
      this.find.input.focus();
      cx.notify();
    });
  }

  closeFind(cx) {
    this.findFocusTask?.cancel?.();
    this.findFocusTask = null;
    this.findRefocusTask?.cancel?.();
    this.findRefocusTask = null;
    this.findFocused = false;
    this.find = null;
    for (const k of Object.keys(this.inputs ?? {})) {
      this.inputs[k]?.release?.();
      delete this.inputs[k];
    }
    if (this.editorVisible()) this.state.focus();
    else this.rootFocus?.focus?.();
    cx.notify();
  }

  matches() {
    if (!this.find || this.find.mode !== "find" || !this.state) return [];
    const text = this.state.value(), query = this.find.input.value();
    if (this.find.cachedText === text && this.find.cachedQuery === query) return this.find.cached;
    this.find.cachedText = text;
    this.find.cachedQuery = query;
    this.find.cached = findMatches(text, query);
    return this.find.cached;
  }

  step(dir, cx) {
    const f = this.find;
    if (!f || !this.state) return;
    if (f.mode === "line") return this.goToLine(cx);
    const found = this.matches();
    if (!found.length) { cx.notify(); return; }
    f.at = f.at < 0
      ? (dir < 0 ? found.length - 1 : 0)
      : ((f.at + dir) % found.length + found.length) % found.length;
    this.state.set_selected_range({ start: found[f.at].start, end: found[f.at].end });
    // Briefly focus the editor to reveal the match, then return focus to the
    // Find input so repeated Enter / Shift+Enter keep stepping instead of typing.
    this.state.focus();
    this.findRefocusTask?.cancel?.();
    this.findRefocusTask = cx.timer.after(0, (nextCx) => {
      this.findRefocusTask = null;
      if (this.closed || this.find !== f) return;
      f.input.focus();
      nextCx.notify();
    });
    cx.notify();
  }

  goToLine(cx) {
    const m = /^\s*(\d+)(?::(\d+))?\s*$/.exec(this.find?.input.value() ?? "");
    if (!m || !this.state) return;
    const offset = lineColumnOffset(this.state.value(), Number(m[1]), m[2] ? Number(m[2]) : 1);
    if (offset === null) return;
    this.state.set_selected_range({ start: offset, end: offset });
    this.closeFind(cx);
  }

  toggleComment(cx) {
    if (!this.editorVisible()) return;
    const text = this.state.value(), sel = this.state.selected_range() ?? { start: 0, end: 0 };
    const out = toggleComments(text, sel.start ?? 0, sel.end ?? sel.start ?? 0, commentLang(this.path));
    if (!out) return;
    this.state.set_selected_range({ start: out.start, end: out.end }); // replace() rewrites the selection
    this.state.replace(out.text);
    this.state.set_selected_range(out.select);
    this.changed(cx); // in case replace() did not report the change; dirty/auto-save/recovery need it
    this.state.focus();
    cx.notify();
  }

  toggleWrap(cx) {
    if (!this.editorVisible()) return;
    this.wrap = !this.wrap;
    this.state.set_soft_wrap(this.wrap);
    localStorage.setItem(WRAP_KEY, this.wrap ? "on" : "off");
    cx.notify();
  }

  toggleAutoSave(cx) {
    this.autoSave = !this.autoSave;
    localStorage.setItem(AUTOSAVE_KEY, this.autoSave ? "on" : "off");
    if (this.autoSave) this.queueAutoSave(cx);
    cx.notify();
  }

  // A terminal link or a panel asks for a 1-based line/column. The editor has
  // no scroll-to-line call, so the caret moves there and takes the keyboard;
  // the caret's own reveal is what brings a long line into view.
  takeJump(cx) {
    const jumps = shared("herdr-ade.editorJump");
    const req = jumps?.[this.key];
    if (req && req.key === this.key && req.nonce !== this.jumpNonce
      && (req.space == null || this.space == null || req.space === this.space)) {
      this.jumpNonce = req.nonce;
      this.pendingJump = jumpPosition(req.line, req.column) ?? this.pendingJump;
      this.jumpAutoFocus = req.autoFocus !== false;
    }
    this.queueJump(cx);
  }

  queueJump(cx) {
    if (!this.pendingJump || this.jumpScheduled) return;
    this.jumpScheduled = true;
    cx.timer.after(30, (cx) => {
      this.jumpScheduled = false;
      const target = this.pendingJump;
      if (!target || !this.state) return; // the load's notify renders again
      this.pendingJump = null;
      if (this.kind === "text" || this.kind === "markdown" || this.kind === "svg" || this.kind === "mermaid") {
        const offset = lineColumnOffset(this.state.value(), target.line, target.column);
        if (offset !== null) {
          this.state.set_selected_range({ start: offset, end: offset });
          if (this.jumpAutoFocus) {
            if (this.editorVisible()) this.state.focus();
            else this.rootFocus?.focus?.();
          }
        }
      }
      this.jumpAutoFocus = this.autoFocus;
      const current = shared("herdr-ade.editorJump");
      if (current?.[this.key]?.nonce === this.jumpNonce) {
        const next = { ...current };
        delete next[this.key];
        setShared("herdr-ade.editorJump", Object.keys(next).length ? next : null);
      }
      cx.notify();
    });
  }

  // Close buttons on the tab strip ask the shown editor through shared state.
  // Defer action out of render() because save() calls cx.notify().
  handleRequest(cx) {
    if (!this.isShown()) return;
    const req = shared("herdr-ade.editorRequest");
    if (!req || req.key !== this.key || req.nonce === this.request) return;
    if (req.pane && this.paneId !== req.pane) {
      if (this.paneId || [...activeEditors].some((ed) => ed.paneId === req.pane)) return;
    }
    const own = this.ownTab();
    if (req.tab && own && req.tab !== own) return;
    this.request = req.nonce;
    const action = req.action;
    const targetTab = req.tab ?? this.myTab();
    const targetPane = req.pane ?? null;
    cx.timer.after(0, (cx) => {
      const close = () => {
        if (targetPane) { run("pane.close", { pane: targetPane }); return; }
        const id = targetTab ?? this.myTab();
        if (id) run("tab.close", { id, confirmed: true });
      };
      if (action === "save-close") this.save(cx, close);
      else if (action === "discard-close") { if (this.state) this.state.set_value(this.saved ?? ""); this.markSaved(this.saved ?? ""); close(); }
    });
  }

  async close() {
    this.closed = true;
    activeEditors.delete(this);
    this.adoptPaneTask?.cancel?.();
    this.adoptPaneTask = null;
    if (this.paneId) {
      forgetEditorPane(this.paneId);
      this.paneId = null;
    }
    this.pollTask?.cancel();
    this.autoSaveTask?.cancel();
    this.svgPreviewTask?.cancel();
    this.mermaidPreviewTask?.cancel();
    this.recoveryTask?.cancel();
    this.wakeTask?.cancel?.();
    this.wakeTask = null;
    this.initialFocusTask?.cancel?.();
    this.initialFocusTask = null;
    this.findFocusTask?.cancel?.();
    this.findFocusTask = null;
    this.findRefocusTask?.cancel?.();
    this.findRefocusTask = null;
    this.editorFocused = false;
    this.findFocused = false;
    this.cancelMdScrollTimers();
    this.mdMounted = false;
    this.restoringMdScroll = false;
    this.savedMdScroll = null;
    this.mdBlockHeights = [];
    if (this.dirty && this.state) {
      await fs.mkdir(`${normalizedAppHome()}/${IMAGE_CACHE}/recovery`, { recursive: true }).catch(() => {});
      await fs.writeFile(this.recovery, this.state.value()).catch(() => {});
    }
    if (this.dirty) {
      this.dirty = false;
      if (![...activeEditors].some((ed) => ed.key === this.key && ed.dirty)) setDirty(this.path, this.on, false);
    }
    if (this.image?.rel) await fs.unlink(`${normalizedAppHome()}/${this.image.rel}`).catch(() => {});
    this.state?.release?.();
    this.state = null;
    this.rootFocus?.release?.();
    this.rootFocus = null;
    this.saved = null;
    this.recoveredHash = null;
    this.lastSplitText = null;
    this.lastSplitSegments = null;
    this.mermaidEntries?.clear?.();
    this.mermaidShowCode?.clear?.();
    this.mdScroll?.release?.();
    this.mdScroll = null;
    this.mermaidScroll?.release?.();
    this.mermaidScroll = null;
    this.imageScroll?.release?.();
    this.imageScroll = null;
    this.find = null;
    for (const input of Object.values(this.inputs ?? {})) input?.release?.();
    this.inputs = {};
  }

  bannerRow(th) {
    const b = this.banner;
    if (!b) return null;
    const row = (text, actions) => h_flex().px(space.xl).py(space.lg).gap(space.lg).items_center().bg(th.blocked + "22").border_b(1).border_color(th.border).text_size(type.body)
      .child(div().flex_1().min_w(0).child(text)).children(actions);
    if (b.kind === "recover") return row(t("recoverBanner"), [
      button("recover-no", th, t("discard"), (_e, cx) => { this.banner = null; fs.unlink(this.recovery).catch(() => {}); cx.notify(); }),
      button("recover-yes", th, t("restore"), (_e, cx) => { this.state.set_value(b.text); this.banner = null; cx.notify(); }, { primary: true })]);
    if (b.kind === "changed") return row(t("changedOnDisk"), [
      button("keep-mine", th, t("keepMine"), (_e, cx) => { this.saved = b.disk; this.banner = null; cx.notify(); }),
      button("reload", th, t("reload"), (_e, cx) => this.reload(cx), { primary: true })]);
    if (b.kind === "conflict") return row(t("saveConflict"), [
      button("reload", th, t("reload"), (_e, cx) => this.reload(cx)),
      button("overwrite", th, t("overwrite"), (_e, cx) => cx.spawn(async (cx) => {
        this.saved = await readText(this.path, this.on).catch(() => null); this.banner = null; this.save(cx);
      }), { primary: true })]);
    const detail = b.text ?? "";
    const msg = detail ? t("saveFailed", { error: detail }) : t("saveFailed", { error: "" }).replace(/[:：]\s*$/, "");
    return row(msg, [
      button("save-dismiss", th, t("close"), (_e, cx) => { this.banner = null; cx.notify(); })]);
  }

  findRow(th) {
    const f = this.find, found = this.matches(), count = found.length ? `${f.at >= 0 ? f.at + 1 : 0}/${found.length}` : "0/0";
    return h_flex().id("find-bar").h(36).flex_none().px(space.md).gap(space.md).items_center().bg(th.raised).border_b(1).border_color(th.border)
      .on_key_down((e, cx) => {
        const m = e.modifiers ?? {};
        if (e.key === "escape" && !m.control && !m.platform && !m.alt && !m.shift) { cx.stop_propagation(); this.closeFind(cx); }
        else if ((e.key === "enter" || e.key === "return") && m.shift && !m.control && !m.platform && !m.alt) { cx.stop_propagation(); this.step(-1, cx); }
      })
      .child(icon(f.mode === "line" ? "arrow-up" : "search", iconSize.inline).text_color(th.dim))
      .child(div().w(240).flex_none().child(Input.new(f.input).h(24).text_size(type.body).text_color(th.foreground)))
      .when(f.mode === "find", (el) => el
        .child(div().flex_none().text_size(type.meta).text_color(th.dim).child(count))
        .child(button("find-prev", th, "↑", (_e, cx) => this.step(-1, cx), { disabled: !found.length }))
        .child(button("find-next", th, "↓", (_e, cx) => this.step(1, cx), { disabled: !found.length })))
      .child(div().flex_1())
      .child(button("find-close", th, t("close"), (_e, cx) => this.closeFind(cx)));
  }

  stepZoom(dir, cx) {
    const cur = this.zoom ?? 1;
    const next = dir > 0
      ? (ZOOM_STEPS.find((z) => z > cur + 0.001) ?? ZOOM_STEPS.at(-1))
      : ([...ZOOM_STEPS].reverse().find((z) => z < cur - 0.001) ?? ZOOM_STEPS[0]);
    this.zoom = next;
    cx.notify();
  }

  toggleZoom(cx) {
    this.zoom = this.zoom === null ? 1 : null;
    cx.notify();
  }

  setImgBg(bg, cx) {
    this.imgBg = bg;
    localStorage.setItem(IMG_BG_KEY, bg);
    cx.notify();
  }

  imageCanvas(th) {
    const img = this.image;
    const bg = this.imgBg === "light" ? "#f5f5f7" : this.imgBg === "dark" ? "#141416" : th.canvas;
    const base = img?.size;
    const pad = 24;
    const fitMaxW = Math.max(120, Math.floor((this.viewSize?.w ?? 900) - pad * 2));
    const fitMaxH = Math.max(120, Math.floor((this.viewSize?.h ?? 640) - pad * 2));
    let dims;
    if (this.zoom !== null) {
      const ref = base ?? { w: 480, h: 320 };
      dims = { w: Math.max(16, Math.round(ref.w * this.zoom)), h: Math.max(16, Math.round(ref.h * this.zoom)) };
    } else if (base && isSvg(this.path) && base.w < 192 && base.h < 192) {
      // Scale tiny vector icons up cleanly while preserving their aspect ratio.
      const k = Math.min(192 / Math.max(base.w, base.h), fitMaxW / base.w, fitMaxH / base.h);
      dims = { w: Math.max(16, Math.round(base.w * k)), h: Math.max(16, Math.round(base.h * k)) };
    } else {
      dims = fit(base, fitMaxW, fitMaxH);
    }
    const stageW = Math.max(dims.w + pad * 2, this.viewSize?.w ?? 0);
    const stageH = Math.max(dims.h + pad * 2, this.viewSize?.h ?? 0);
    const meta = [img?.ext, base ? `${base.w} × ${base.h}` : null, img?.bytes != null ? formatBytes(img.bytes) : null].filter(Boolean).join(" · ");
    return v_flex().flex_1().min_w(0).min_h(0).bg(th.background)
      .child(div().flex_1().min_w(0).min_h(0).relative().bg(bg)
        .on_size_change((size, cx) => {
          const w = Math.round(size.width), h = Math.round(size.height);
          if (w > 0 && h > 0 && (this.viewSize?.w !== w || this.viewSize?.h !== h)) {
            this.viewSize = { w, h };
            cx.notify();
          }
        })
        .child(v_flex().id(`img-scroll-${this.id}`).absolute().inset_0().overflow_scroll()
          .when(Boolean(this.imageScroll), (el) => el.track_scroll(this.imageScroll))
          .child(div().w(stageW).h(stageH).flex_none().p(pad).flex().items_center().justify_center()
            .when(Boolean(img?.rel), (el) => el.child(image(img.rel).w(dims.w).h(dims.h).flex_none()))))
        .child(Scrollbar.new(`img-scroll-${this.id}`).absolute().inset_0()))
      .when(Boolean(meta), (el) => el.child(h_flex().h(26).flex_none().px(space.xl).items_center().justify_center().border_t(1).border_color(th.border).bg(th.chrome)
        .child(div().text_size(type.meta).text_color(th.dim).child(meta))));
  }

  mermaidDiagramSize(entry) {
    // Drawn at its natural size: a wide diagram scrolls sideways in its card
    // instead of shrinking to unreadable labels.
    return { w: Math.max(1, Math.round(entry?.width || 480)), h: Math.max(1, Math.round(entry?.height || 320)) };
  }

  // A fenced block whose longest line outgrows the panel scrolls sideways; min_w
  // only bites then, so short blocks stay flush with the prose around them.
  codeBody(id, lang, source) {
    return div().relative().w_full().min_w(0)
      .child(div().id(id).overflow_x_scroll().p(12)
        .child(TextView.markdown(`${id}-src`, refenceCode(source, lang ?? "")).w_full().min_w(codeBlockWidth(source)).selectable()))
      .child(Scrollbar.horizontal(id).mode("always").absolute().inset_0());
  }

  mermaidCard(seg, index, toggleKey, th, cx) {
    const entry = this.mermaidEntry(seg.source, th, cx);
    const canDraw = entry.status === "ready";
    const showCode = this.mermaidShowCode.has(toggleKey) || !canDraw;
    const dims = canDraw ? this.mermaidDiagramSize(entry) : null;
    const imgId = `mmd-img-${this.id}-${index}`;
    const typeLabel = entry.type && entry.type !== "unknown" ? `Mermaid · ${entry.type}` : "Mermaid";
    return v_flex().id(`mmd-card-${this.id}-${index}`).w_full().min_w(0).rounded(radius.control).border_1().border_color(th.border).bg(th.background)
      .child(h_flex().h(28).px(space.md).gap(space.lg).items_center().bg(th.raised).border_b(1).border_color(th.border)
        .child(div().flex_1().min_w(0).truncate().text_size(type.meta).font_semibold().text_color(th.muted).child(typeLabel))
        .when(entry.status === "unsupported", (el) => el.child(div().text_size(type.meta).text_color(th.dim).child(t("mermaidUnsupported"))))
        .when(canDraw, (el) => el.child(div().id(`mmd-toggle-${this.id}-${index}`).h(20).px(space.lg).flex().items_center().rounded(radius.tiny).cursor_pointer()
          .text_size(type.meta).bg(th.background).border_1().border_color(th.border).text_color(th.foreground).hover((s) => s.bg(th.hover))
          .on_click((_e, cx) => {
            if (this.mermaidShowCode.has(toggleKey)) this.mermaidShowCode.delete(toggleKey);
            else this.mermaidShowCode.add(toggleKey);
            cx.notify();
          })
          .child(showCode ? t("mermaidDiagram") : t("mermaidSource")))))
      .when(!showCode && Boolean(dims), (el) => el.child(div().relative().w_full().min_w(0)
        .child(div().id(imgId).overflow_x_scroll().p(12)
          .child(image(entry.rel).w(dims.w).h(dims.h).flex_none()))
        .child(Scrollbar.horizontal(imgId).mode("always").absolute().inset_0())))
      .when(showCode, (el) => el.child(this.codeBody(`mmd-src-${this.id}-${index}`, "mermaid", seg.source)));
  }

  mermaidCanvas(th, cx) {
    const source = this.state?.value() ?? "";
    const entry = this.mermaidEntry(source, th, cx);
    const dims = entry.status === "ready" ? this.mermaidDiagramSize(entry) : null;
    return div().flex_1().min_w(0).min_h(0).relative().bg(th.background)
      .child(v_flex().id(`mmd-${this.id}`).absolute().inset_0().overflow_scroll().p(space.xxl)
        .when(Boolean(this.mermaidScroll), (el) => el.track_scroll(this.mermaidScroll))
        .when(entry.status === "ready" && Boolean(dims), (el) => el.child(div().flex()
          .child(image(entry.rel).w(dims.w).h(dims.h).flex_none())))
        .when(entry.status !== "ready", (el) => el.child(v_flex().gap(space.lg)
          .when(entry.status === "unsupported", (x) => x.child(div().text_size(type.body).text_color(th.dim).child(t("mermaidUnsupported"))))
          .child(TextView.markdown(`mmd-raw-${this.id}`, refenceCode(source, "mermaid")).w_full().selectable()))))
      .child(Scrollbar.new(`mmd-${this.id}`).absolute().inset_0());
  }

  body(th, cx) {
    const code = () => Editor.new(this.state).id(`ed-${this.id}`).absolute().inset_0();
    // overflow_y_scrollbar() wraps its child in a Scrollable container, which breaks
    // absolute().inset_0() sizing inside a flex_1().min_h(0).relative() box.
    const preview = () => {
      const value = this.state.value();
      const segs = this.markdownSegments(value);
      const seenHashes = new Map();
      const wasMounted = this.mdMounted;
      this.mdMounted = true;
      if (!wasMounted && this.savedMdScroll?.y > 0 && !this.restoringMdScroll) {
        this.scheduleMdScrollRestore(cx);
      }
      const blockWrap = (i, child) => div().id(`md-blk-${this.id}-${i}`).w_full().min_w(0).flex_none()
        .on_size_change((size) => {
          const zoom = Number(settings()?.zoom) || 1;
          const h = size.height / zoom;
          if (h > 0) this.mdBlockHeights[i] = h;
        })
        .child(child);
      return div().flex_1().min_w(0).min_h(0).relative()
        .on_window_mouse_up("left", (_e, cx) => this.noteMdScrollRelease(cx))
        .child(v_flex().id(`md-${this.id}`).absolute().inset_0().overflow_y_scroll().p(MD_PAD).gap(MD_GAP)
          .when(Boolean(this.mdScroll), (el) => el.track_scroll(this.mdScroll))
          .on_size_change((size, cx) => this.onMdViewportLayout(size, cx))
          .children(segs.map((seg, i) => {
            if (seg.kind === "code") return blockWrap(i, this.codeBody(`md-code-${this.id}-${i}`, seg.lang, seg.source));
            if (seg.kind === "mermaid") {
              const h = hash(seg.source);
              const occ = seenHashes.get(h) ?? 0;
              seenHashes.set(h, occ + 1);
              return blockWrap(i, this.mermaidCard(seg, i, `${occ}:${h}`, th, cx));
            }
            return blockWrap(i,
              TextView.markdown(`mdv-${this.id}-${i}`, seg.text).w_full().selectable().on_link_click((url, cx) => cx.open_url(url)));
          })))
        .child(Scrollbar.vertical(`md-${this.id}`).absolute().inset_0());
    };
    const box = (child) => div().flex_1().min_w(0).min_h(0).relative().child(child);
    if (this.kind === "text") return box(code());
    if (this.kind === "markdown") {
      if (this.mode === "edit") {
        this.mdMounted = false;
        return box(code());
      }
      if (this.mode === "preview") return preview();
      // h_flex centers its children; the halves hold only absolute children, so give them the height.
      return h_flex().flex_1().min_w(0).min_h(0).child(box(code()).h_full()).child(div().w(1).h_full().bg(th.border)).child(preview().h_full());
    }
    if (this.kind === "mermaid") {
      if (this.mode === "edit") return box(code());
      if (this.mode === "preview") return this.mermaidCanvas(th, cx);
      return h_flex().flex_1().min_w(0).min_h(0).child(box(code()).h_full()).child(div().w(1).h_full().bg(th.border)).child(this.mermaidCanvas(th, cx).h_full());
    }
    if (this.kind === "svg") {
      if (this.mode === "edit") return box(code());
      if (this.mode === "preview") return this.imageCanvas(th);
      return h_flex().flex_1().min_w(0).min_h(0).child(box(code()).h_full()).child(div().w(1).h_full().bg(th.border)).child(this.imageCanvas(th).h_full());
    }
    if (this.kind === "image") return this.imageCanvas(th);
    const note = { loading: t("fileLoading"), binary: t("fileBinary"), missing: t("fileGone"), error: `${t("fileUnreadable")} ${this.error ?? ""}` }[this.kind];
    return div().flex_1().p(space.xxl).text_size(type.body).text_color(th.dim).child(note ?? "");
  }

  render(cx) {
    const th = theme();
    shared("herdr-ade.locale");
    this.handleRequest(cx);
    this.takeJump(cx);
    const shown = this.isShown();
    if (!shown) {
      if (this.mdMounted) {
        this.mdMounted = false;
        this.mdScrollCaptureTask?.cancel?.();
        this.mdScrollCaptureTask = cx.timer.after(0, () => {
          this.mdScrollCaptureTask = null;
          this.captureMdScroll();
        });
      }
      this.hiddenSince ??= Date.now();
      this.wasShown = false;
      this.editorFocused = false;
      this.findFocused = false;
      this.initialFocusTask?.cancel?.(); this.initialFocusTask = null;
      this.findFocusTask?.cancel?.(); this.findFocusTask = null;
      this.findRefocusTask?.cancel?.(); this.findRefocusTask = null;
      return div();
    }
    this.hiddenSince = null;
    if (this.hibernated) {
      this.wasShown = true;
      this.wakeTask ??= cx.timer.after(0, (nextCx) => this.wake(nextCx));
      return div().id(`editor-${this.id}`).size_full().bg(th.background);
    }
    if (!this.wasShown && this.state && !this.polling && !this.closed && !paused() && Date.now() - this.lastPolledAt >= 2000) {
      this.poll(cx);
    }
    this.wasShown = shown;
    const rel = this.root && this.path.startsWith(this.root + "/") ? this.path.slice(this.root.length + 1) : this.path;
    const isRich = this.kind === "markdown" || this.kind === "svg" || this.kind === "mermaid";
    const showVisualControls = this.kind === "image" || (this.kind === "svg" && this.mode !== "edit");
    const seg = (mode, label) => div().id(`m-${mode}`).h(24).px(space.lg).flex().items_center().rounded(radius.tiny).cursor_pointer().text_size(type.meta)
      .bg(this.mode === mode ? th.background : th.raised).text_color(this.mode === mode ? th.foreground : th.dim)
      .on_click((_e, cx) => {
        const wasPreview = this.mode === "preview";
        if (this.kind === "markdown" && this.mode !== "edit") this.captureMdScroll();
        if (mode !== this.mode) this.mdMounted = false;
        this.mode = mode;
        localStorage.setItem(this.kind === "svg" ? SVG_MODE_KEY : "mdMode", mode);
        if (mode === "edit") {
          this.lastSplitText = null;
          this.lastSplitSegments = null;
        }
        if (mode === "preview") {
          this.editorFocused = false;
          if (this.find) this.closeFind(cx);
          else this.rootFocus?.focus?.();
        } else if (wasPreview && this.state && !this.find) {
          this.scheduleInitialFocus(cx, { force: true });
        }
        if (this.kind === "svg" && mode !== "edit" && this.state) {
          cx.spawn(async (cx) => { try { await this.writeSvgCache(this.state.value()); cx.notify(); } catch {} });
        } else if ((this.kind === "mermaid" || this.kind === "markdown") && mode !== "edit" && this.state) {
          cx.spawn(async (cx) => { await this.syncMermaid(this.state.value(), th, cx); cx.notify(); });
        }
        cx.notify();
      }).child(label);
    const bgChip = (id, label) => div().id(`img-bg-${id}`).h(22).px(space.md).flex().items_center().rounded(radius.tiny).cursor_pointer().text_size(type.meta)
      .bg(this.imgBg === id ? th.background : th.raised).text_color(this.imgBg === id ? th.foreground : th.dim)
      .on_click((_e, cx) => this.setImgBg(id, cx)).child(label);
    const zoomBtn = (id, label, tip, onClick) => div().id(id).h(22).px(space.md).flex().items_center().justify_center().rounded(radius.tiny).cursor_pointer().text_size(type.meta)
      .bg(th.raised).text_color(th.muted).hover((s) => s.bg(th.hover).text_color(th.foreground)).tooltip(tip)
      .on_click(onClick).child(label);
    return v_flex().id(`editor-${this.id}`).size_full().min_h(0).bg(th.background).text_color(th.foreground).text_size(type.body)
      .when(Boolean(this.rootFocus), (el) => el.track_focus(this.rootFocus))
      .on_mouse_down("left", () => {
        if (!this.find && (this.kind === "image" || (this.kind !== "text" && this.mode === "preview"))) {
          this.rootFocus?.focus?.();
        }
      })
      .on_key_down((e, cx) => {
        const m = e.modifiers ?? {};
        if (this.find && e.key === "escape" && !m.control && !m.platform && !m.alt && !m.shift) {
          cx.stop_propagation();
          this.closeFind(cx);
        }
      })
      .on_key_up((e, cx) => {
        const mode = this.findChord(e);
        if (!mode) return;
        // A command answered the press this release belongs to; anything older is a press the code editor took.
        if (Date.now() - this.findCmdAt < 2000) { this.findCmdAt = 0; return; }
        cx.stop_propagation();
        this.toggleFind(mode, cx);
      })
      .child(h_flex().h(36).flex_none().px(space.xl).gap(space.lg).items_center().border_b(1).border_color(th.border)
        .child(image(fileIcon(this.path, false, false, settings().dark)).size(16).flex_none())
        .child(div().flex_1().min_w(0).truncate().text_size(type.body).text_color(th.muted).child(rel))
        .when(this.dirty, (el) => el.child(div().size(7).rounded(4).bg(th.foreground).flex_none()))
        .when(showVisualControls, (el) => el
          .child(h_flex().p(space.xs).gap(space.xs).rounded(radius.control).bg(th.raised)
            .child(bgChip("canvas", t("bgCanvas")))
            .child(bgChip("dark", t("bgDark")))
            .child(bgChip("light", t("bgLight"))))
          .child(h_flex().gap(2).items_center()
            .child(zoomBtn("img-zoom-out", "−", t("zoomOut"), (_e, cx) => this.stepZoom(-1, cx)))
            .child(zoomBtn("img-zoom-fit", this.zoom === null ? t("zoomFit") : `${Math.round(this.zoom * 100)}%`, t("zoomFit"), (_e, cx) => this.toggleZoom(cx)))
            .child(zoomBtn("img-zoom-in", "+", t("zoomIn"), (_e, cx) => this.stepZoom(1, cx)))))
        .when(this.kind === "image", (el) => el
          .child(toggleButton("img-reload", th, "undo", false, (_e, cx) => { cx.spawn(async (cx) => { await this.load(cx); }); }, t("refresh"))))
        .when(isRich, (el) => el.child(h_flex().p(space.xs).gap(space.xs).rounded(radius.control).bg(th.raised)
          .child(seg("edit", t("mdEdit"))).child(seg("split", t("mdSplit"))).child(seg("preview", t("mdPreview")))))
        .when(Boolean(this.state) && !(this.kind === "svg" && this.mode === "preview"), (el) => el
          .child(toggleButton("ed-find", th, "search", Boolean(this.find), (_e, cx) => (this.find ? this.closeFind(cx) : this.openFind("find", cx)), t("findInFile")))
          .child(toggleButton("ed-wrap", th, "rows", this.wrap, (_e, cx) => this.toggleWrap(cx), t("softWrap")))
          .child(toggleButton("ed-autosave", th, "clock", this.autoSave, (_e, cx) => this.toggleAutoSave(cx), t("autoSave")))
          .child(button("save", th, this.saving ? t("saving") : t("save"), (_e, cx) => this.save(cx), { disabled: !this.dirty || this.saving }))))
      .when(Boolean(this.find), (el) => el.child(this.findRow(th)))
      .when(Boolean(this.banner), (el) => el.child(this.bannerRow(th)))
      .child(this.body(th, cx));
  }
}
