// A file in its own tab: an editor with syntax highlighting and save (cmd-s /
// ctrl-s) on this computer or another machine (lib/remoteFs.js writes both and
// refuses a file that changed underneath), unsaved dot, reload when the file
// changes on disk (or a choice when there are unsaved edits), a recovery copy
// while unsaved (Herdr can close a tab without asking), find in the file (ctrl-f),
// go to a line (ctrl-g), soft wrap, auto-save (off until turned on), markdown
// edit / split / preview, and images.
import { div, image } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, InputState, Input, TextView, Scrollbar } from "gpui-base";
import { theme, settings, shared, setShared, focused, panes, run, checking } from "herdr";
import * as fs from "fs/promises";
import { t } from "../lib/i18n.js";
import { fileIcon } from "../lib/fileIcons.js";
import { fileKey, setDirty, jumpPosition, lineColumnOffset, offsetPosition, findMatches, adoptEditorTab, openInSplit, editorTabs } from "../lib/editor.js";
import { IMAGE_CACHE, normalizedAppHome, cacheImage, ensureDrawable, pruneImageCache, isImage, isSvg, imageSize, parseImageSize, formatBytes, fit } from "../lib/images.js";
import { readText, saveText } from "../lib/remoteFs.js";
import { paused } from "../lib/repoCache.js";
import { button, icon } from "../lib/ui.js";

const LANG = { ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", cjs: "js", toml: "yaml", jsonc: "json", json5: "json", svelte: "html", vue: "html", htm: "html", svg: "html", xml: "html", zsh: "bash", sh: "bash", yml: "yaml", py: "python", rb: "ruby", rs: "rust", md: "markdown", mdx: "markdown" };
const MARKDOWN = /\.(md|mdx|markdown)$/i;
const AUTOSAVE_KEY = "herdr-ade.autoSave";
const WRAP_KEY = "herdr-ade.softWrap";
const IMG_BG_KEY = "herdr-ade.imgBg";
const SVG_MODE_KEY = "herdr-ade.svgMode";
const AUTOSAVE_MS = 800;
const RECOVERY_MS = 1500;
const ZOOM_STEPS = [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4];
const hash = (s) => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0; return h.toString(36); };
let editorSeq = 0;

// A small icon toggle for the editor's own toolbar.
function toggleButton(id, th, name, on, onClick, label) {
  return div().id(id).size(24).flex_none().flex().items_center().justify_center().rounded(5).cursor_pointer()
    .bg(on ? th.raised : th.background).hover((s) => s.bg(th.hover)).tooltip(label)
    .on_click(onClick)
    .child(icon(name, 14).text_color(on ? th.foreground : th.dim));
}

export class EditorPart {
  static COMMANDS = ["save", "findInFile", "gotoLine", "toggleWrap", "toggleAutoSave", "splitRight"];

  command(name, cx) {
    if (!this.front()) return;
    if (name === "save") return this.save(cx);
    if (name === "findInFile") this.openFind("find", cx);
    else if (name === "gotoLine") this.openFind("line", cx);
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

  // Commands belong to the editor in front. A terminal pane's keys are not ours
  // (its own scope takes them), and background tabs ignore commands for another tab.
  front() {
    const f = focused();
    if (!f) return true;
    if (this.space && f.space && f.space !== this.space) return false;
    const mine = this.ownTab();
    if (mine && f.tab && f.tab !== mine) return false;
    const pane = f.pane ? panes().find((p) => p.pane === f.pane) : null;
    return !pane || pane.mod === "herdr-ade";
  }

  init(p, cx) {
    this.path = p.path; this.on = p.on ?? null; this.root = p.root ?? null; this.space = p.space ?? null;
    this.key = fileKey(this.path, this.on);
    this.recoveryKey = hash(this.key);
    this.id = `${this.recoveryKey}-${++editorSeq}`;
    this.kind = "loading"; // text | markdown | svg | image | binary | missing | error
    this.mode = isSvg(this.path) ? (localStorage.getItem(SVG_MODE_KEY) ?? "preview") : (localStorage.getItem("mdMode") ?? "split");
    this.imgBg = localStorage.getItem(IMG_BG_KEY) ?? "canvas"; // canvas | dark | light
    this.zoom = null; // null = Fit, else multiplier
    this.viewSize = null;
    this.imgGen = 0;
    this.svgPreviewTask = null;
    this.recoveryTask = null;
    this.readonly = p.readonly === true;
    this.autoSave = localStorage.getItem(AUTOSAVE_KEY) === "on";
    this.wrap = localStorage.getItem(WRAP_KEY) === "on";
    this.state = null; this.saved = null; this.dirty = false; this.banner = null; this.request = null;
    this.find = null; this.inputs = {}; this.autoSaveTask = null;
    this.pendingJump = jumpPosition(p.line, p.column); this.jumpNonce = null; this.jumpScheduled = false;
    this.recovery = `${normalizedAppHome()}/${IMAGE_CACHE}/recovery/${this.recoveryKey}.txt`; this.recovered = null;
    cx.spawn(async (cx) => { await this.load(cx); });
    if (!checking()) cx.timer.every(3000, (cx) => this.poll(cx));
    if (this.space) adoptEditorTab(cx, { space: this.space, path: this.path, on: this.on });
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
        if (!this.readonly) {
          const rec = await fs.readFile(this.recovery, "utf8").catch(() => null);
          if (rec !== null && rec !== text) this.banner = { kind: "recover", text: rec };
        }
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
        return;
      }
      const text = await readText(this.path, this.on);
      if (text === null) { this.kind = "missing"; return; }
      if (text.includes("\0")) { this.kind = "binary"; return; }
      this.saved = text;
      // A tab closed while unsaved leaves its flag behind; a fresh load is clean.
      setDirty(this.path, this.on, false);
      this.makeState(text);
      this.kind = MARKDOWN.test(this.path) ? "markdown" : "text";
      if (!this.readonly) {
        const rec = await fs.readFile(this.recovery, "utf8").catch(() => null);
        if (rec !== null && rec !== text) this.banner = { kind: "recover", text: rec };
      }
    } catch (e) {
      this.kind = "error"; this.error = String(e?.message ?? e);
    } finally { cx.notify(); }
  }

  makeState(text) {
    const th = theme(), ext = this.path.includes(".") ? this.path.split(".").pop().toLowerCase() : "txt";
    this.state = EditorState.new({
      language: LANG[ext] ?? ext, value: text, readonly: this.readonly, soft_wrap: this.wrap,
      font_family: settings().font_family, font_size: 13,
      syntax: { keyword: th.ansi5, string: th.ansi2, comment: th.dim, function: th.ansi4, type: th.ansi3, number: th.ansi1, constant: th.ansi6 },
    });
    this.state.on("change", (_e, cx) => this.changed(cx));
  }

  changed(cx) {
    const dirty = this.state.value() !== this.saved;
    if (dirty !== this.dirty) { this.dirty = dirty; setDirty(this.path, this.on, dirty); cx.notify(); }
    else if (this.kind === "markdown" && this.mode !== "edit") cx.notify();
    if (this.kind === "svg" && this.mode !== "edit") {
      this.svgPreviewTask?.cancel();
      this.svgPreviewTask = cx.timer.after(250, (cx) => {
        this.svgPreviewTask = null;
        cx.spawn(async (cx) => {
          try { await this.writeSvgCache(this.state.value()); cx.notify(); } catch {}
        });
      });
    }
    this.queueRecovery(cx);
    this.queueAutoSave(cx);
  }

  queueRecovery(cx) {
    if (this.readonly || !this.state) return;
    this.recoveryTask?.cancel();
    if (!this.dirty) { this.keepRecovery(); return; }
    this.recoveryTask = cx.timer.after(RECOVERY_MS, () => { this.recoveryTask = null; this.keepRecovery(); });
  }

  // Auto-save is off until the person turns it on in the toolbar: it writes
  // after a pause in typing, and a failed save stops it until the next change.
  queueAutoSave(cx) {
    if (!this.autoSave || !this.dirty || this.readonly || this.saving || this.banner) return;
    this.autoSaveTask?.cancel();
    this.autoSaveTask = cx.timer.after(AUTOSAVE_MS, (cx) => { this.autoSaveTask = null; this.save(cx); });
  }

  // While unsaved, a copy lives in the mod's cache; it goes once saved or discarded.
  keepRecovery() {
    if (this.readonly || !this.state) return;
    const text = this.dirty ? this.state.value() : null;
    if (text === this.recovered) return;
    this.recovered = text;
    if (text === null) fs.unlink(this.recovery).catch(() => {});
    else fs.mkdir(`${normalizedAppHome()}/${IMAGE_CACHE}/recovery`, { recursive: true }).then(() => fs.writeFile(this.recovery, text)).catch(() => {});
  }

  markSaved(text) {
    this.saved = text; this.dirty = false; this.banner = null;
    setDirty(this.path, this.on, false);
    this.recovered = null; fs.unlink(this.recovery).catch(() => {});
  }

  save(cx, then) {
    if (this.readonly || !this.state || this.saving) return;
    if (!this.dirty) { then?.(); return; }
    const text = this.state.value();
    this.saving = true; cx.notify();
    cx.spawn(async (cx) => {
      try { await saveText(this.path, text, this.saved, this.on); this.markSaved(text); then?.(); }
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

  // Changed on disk: take it when nothing's unsaved, else ask. Nothing to check
  // while the window is away, and on another machine each check is a round trip.
  poll(cx) {
    if (!this.state || this.polling || this.saving || paused()) return;
    this.polling = true;
    cx.spawn(async (cx) => {
      try {
        const disk = await readText(this.path, this.on).catch(() => undefined);
        if (disk === undefined || disk === null || disk === this.saved || this.banner?.kind === "changed") return;
        if (!this.dirty) { this.saved = disk; this.state.set_value(disk); }
        else this.banner = { kind: "changed", disk };
        cx.notify();
      } finally { this.polling = false; }
    });
  }

  reload(cx) {
    cx.spawn(async (cx) => {
      const disk = await readText(this.path, this.on).catch(() => null);
      if (disk === null) return;
      this.state.set_value(disk); this.markSaved(disk);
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

  // Find in the file and go to a line share one bar: the query goes in, and
  // Enter moves the caret to the next match (the caret's own reveal is what
  // scrolls it into view, so the keyboard hands itself to the editor).
  inputFor(mode) {
    if (this.inputs[mode]) return this.inputs[mode];
    const input = InputState.new({ placeholder: mode === "line" ? t("goToLine") : t("findInFile") });
    input.on("change", (_e, cx) => { if (this.find) { this.find.at = -1; cx.notify(); } });
    input.on("submit", (_e, cx) => this.step(1, cx));
    this.inputs[mode] = input;
    return input;
  }

  openFind(mode, cx) {
    if (!this.state) return;
    this.find = { mode, at: -1, input: this.inputFor(mode) };
    cx.notify();
    cx.timer.after(30, (cx) => { this.find?.input.focus(); cx.notify(); });
  }

  closeFind(cx) {
    this.find = null;
    this.state?.focus();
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
    f.at = ((f.at + dir) % found.length + found.length) % found.length;
    this.state.set_selected_range({ start: found[f.at].start, end: found[f.at].end });
    this.state.focus();
    cx.notify();
  }

  goToLine(cx) {
    const m = /^\s*(\d+)(?::(\d+))?\s*$/.exec(this.find?.input.value() ?? "");
    if (!m || !this.state) return;
    const offset = lineColumnOffset(this.state.value(), Number(m[1]), m[2] ? Number(m[2]) : 1);
    if (offset === null) return;
    this.state.set_selected_range({ start: offset, end: offset });
    this.state.focus();
    this.find = null;
    cx.notify();
  }

  toggleWrap(cx) {
    if (!this.state) return;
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
    const req = jumps?.[this.key] ?? (jumps?.key === this.key ? jumps : null);
    if (req && req.key === this.key && req.nonce !== this.jumpNonce
      && (req.space == null || this.space == null || req.space === this.space)) {
      this.jumpNonce = req.nonce;
      this.pendingJump = jumpPosition(req.line, req.column) ?? this.pendingJump;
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
      if (this.kind === "text" || this.kind === "markdown" || this.kind === "svg") {
        const offset = lineColumnOffset(this.state.value(), target.line, target.column);
        if (offset !== null) {
          this.state.set_selected_range({ start: offset, end: offset });
          this.state.focus();
        }
      }
      const current = shared("herdr-ade.editorJump");
      if (current?.[this.key]?.nonce === this.jumpNonce) {
        const next = { ...current };
        delete next[this.key];
        setShared("herdr-ade.editorJump", Object.keys(next).length ? next : null);
      } else if (current?.nonce === this.jumpNonce) {
        setShared("herdr-ade.editorJump", null);
      }
      cx.notify();
    });
  }

  // Close buttons on the tab strip ask the shown editor through shared state.
  // Defer action out of render() because save() calls cx.notify().
  handleRequest(cx) {
    const req = shared("herdr-ade.editorRequest");
    if (!req || req.key !== this.key || req.nonce === this.request) return;
    this.request = req.nonce;
    const action = req.action;
    const targetTab = req.tab ?? this.myTab();
    cx.timer.after(0, (cx) => {
      const close = () => { const id = targetTab ?? this.myTab(); if (id) run("tab.close", { id, confirmed: true }); };
      if (action === "save-close") this.save(cx, close);
      else if (action === "discard-close") { if (this.state) this.state.set_value(this.saved ?? ""); this.markSaved(this.saved ?? ""); close(); }
    });
  }

  async close() {
    this.autoSaveTask?.cancel();
    this.svgPreviewTask?.cancel();
    this.recoveryTask?.cancel();
    if (this.dirty && this.state && !this.readonly) {
      await fs.mkdir(`${normalizedAppHome()}/${IMAGE_CACHE}/recovery`, { recursive: true }).catch(() => {});
      await fs.writeFile(this.recovery, this.state.value()).catch(() => {});
    }
    if (this.image?.rel) await fs.unlink(`${normalizedAppHome()}/${this.image.rel}`).catch(() => {});
    this.state?.release?.();
    for (const input of Object.values(this.inputs ?? {})) input?.release?.();
    this.inputs = {};
  }

  bannerRow(th) {
    const b = this.banner;
    if (!b) return null;
    const row = (text, actions) => h_flex().px(12).py(8).gap(8).items_center().bg(th.blocked + "22").border_b(1).border_color(th.border).text_size(12.5)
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
    const f = this.find, found = this.matches(), count = found.length ? `${f.at >= 0 ? f.at + 1 : 1}/${found.length}` : "0/0";
    return h_flex().id("find-bar").h(36).flex_none().px(10).gap(6).items_center().bg(th.raised).border_b(1).border_color(th.border)
      .on_key_down((e, cx) => {
        if (e.key === "escape") { cx.stop_propagation(); this.closeFind(cx); }
        else if (e.key === "enter" && e.modifiers?.shift) { cx.stop_propagation(); this.step(-1, cx); }
      })
      .child(icon(f.mode === "line" ? "arrow-up" : "search", 13).text_color(th.dim))
      .child(div().w(240).flex_none().child(Input.new(f.input).h(24).text_size(12.5).text_color(th.foreground)))
      .when(f.mode === "find", (el) => el
        .child(div().flex_none().text_size(11.5).text_color(th.dim).child(count))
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
          .child(div().w(stageW).h(stageH).flex_none().p(pad).flex().items_center().justify_center()
            .when(Boolean(img?.rel), (el) => el.child(image(img.rel).w(dims.w).h(dims.h).flex_none()))))
        .child(Scrollbar.new(`img-scroll-${this.id}`).absolute().inset_0()))
      .when(Boolean(meta), (el) => el.child(h_flex().h(26).flex_none().px(12).items_center().justify_center().border_t(1).border_color(th.border).bg(th.chrome)
        .child(div().text_size(11).text_color(th.dim).child(meta))));
  }

  body(th) {
    const code = () => Editor.new(this.state).id(`ed-${this.id}`).absolute().inset_0();
    // overflow_y_scrollbar() wraps its child in a Scrollable container, which breaks
    // absolute().inset_0() sizing inside a flex_1().min_h(0).relative() box.
    const preview = () => div().flex_1().min_w(0).min_h(0).relative()
      .child(v_flex().id(`md-${this.id}`).absolute().inset_0().overflow_y_scroll()
        .child(div().w_full().min_w(0).overflow_x_hidden().flex_none().p(20)
          .child(TextView.markdown(`mdv-${this.id}`, this.state.value()).w_full().selectable().on_link_click((url, cx) => cx.open_url(url)))))
      .child(Scrollbar.vertical(`md-${this.id}`).absolute().inset_0());
    const box = (child) => div().flex_1().min_w(0).min_h(0).relative().child(child);
    if (this.kind === "text") return box(code());
    if (this.kind === "markdown") {
      if (this.mode === "edit") return box(code());
      if (this.mode === "preview") return preview();
      // h_flex centers its children; the halves hold only absolute children, so give them the height.
      return h_flex().flex_1().min_w(0).min_h(0).child(box(code()).h_full()).child(div().w(1).h_full().bg(th.border)).child(preview().h_full());
    }
    if (this.kind === "svg") {
      if (this.mode === "edit") return box(code());
      if (this.mode === "preview") return this.imageCanvas(th);
      return h_flex().flex_1().min_w(0).min_h(0).child(box(code()).h_full()).child(div().w(1).h_full().bg(th.border)).child(this.imageCanvas(th).h_full());
    }
    if (this.kind === "image") return this.imageCanvas(th);
    const note = { loading: t("fileLoading"), binary: t("fileBinary"), missing: t("fileGone"), error: `${t("fileUnreadable")} ${this.error ?? ""}` }[this.kind];
    return div().flex_1().p(20).text_color(th.dim).child(note ?? "");
  }

  render(cx) {
    const th = theme();
    shared("herdr-ade.locale");
    this.handleRequest(cx);
    this.takeJump(cx);
    const rel = this.root && this.path.startsWith(this.root + "/") ? this.path.slice(this.root.length + 1) : this.path;
    const isRich = this.kind === "markdown" || this.kind === "svg";
    const showVisualControls = this.kind === "image" || (this.kind === "svg" && this.mode !== "edit");
    const seg = (mode, label) => div().id(`m-${mode}`).h(24).px(9).flex().items_center().rounded(5).cursor_pointer().text_size(12)
      .bg(this.mode === mode ? th.background : th.raised).text_color(this.mode === mode ? th.foreground : th.dim)
      .on_click((_e, cx) => {
        this.mode = mode;
        localStorage.setItem(this.kind === "svg" ? SVG_MODE_KEY : "mdMode", mode);
        if (this.kind === "svg" && mode !== "edit" && this.state) {
          cx.spawn(async (cx) => { try { await this.writeSvgCache(this.state.value()); cx.notify(); } catch {} });
        }
        cx.notify();
      }).child(label);
    const bgChip = (id, label) => div().id(`img-bg-${id}`).h(22).px(7).flex().items_center().rounded(4).cursor_pointer().text_size(11)
      .bg(this.imgBg === id ? th.background : th.raised).text_color(this.imgBg === id ? th.foreground : th.dim)
      .on_click((_e, cx) => this.setImgBg(id, cx)).child(label);
    const zoomBtn = (id, label, tip, onClick) => div().id(id).h(22).px(7).flex().items_center().justify_center().rounded(4).cursor_pointer().text_size(11.5)
      .bg(th.raised).text_color(th.muted).hover((s) => s.bg(th.hover).text_color(th.foreground)).tooltip(tip)
      .on_click(onClick).child(label);
    return v_flex().id(`editor-${this.id}`).size_full().min_h(0).bg(th.background).text_color(th.foreground).text_size(13)
      .child(h_flex().h(36).flex_none().px(12).gap(8).items_center().border_b(1).border_color(th.border)
        .child(image(fileIcon(this.path, false, false, settings().dark)).size(15).flex_none())
        .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(th.muted).child(rel))
        .when(this.dirty, (el) => el.child(div().size(7).rounded(4).bg(th.foreground).flex_none()))
        .when(this.readonly && Boolean(this.state), (el) => el.child(div().text_size(11).text_color(th.dim).child(t("readOnly"))))
        .when(showVisualControls, (el) => el
          .child(h_flex().p(2).gap(2).rounded(6).bg(th.raised)
            .child(bgChip("canvas", t("bgCanvas")))
            .child(bgChip("dark", t("bgDark")))
            .child(bgChip("light", t("bgLight"))))
          .child(h_flex().gap(2).items_center()
            .child(zoomBtn("img-zoom-out", "−", t("zoomOut"), (_e, cx) => this.stepZoom(-1, cx)))
            .child(zoomBtn("img-zoom-fit", this.zoom === null ? t("zoomFit") : `${Math.round(this.zoom * 100)}%`, t("zoomFit"), (_e, cx) => this.toggleZoom(cx)))
            .child(zoomBtn("img-zoom-in", "+", t("zoomIn"), (_e, cx) => this.stepZoom(1, cx)))))
        .when(this.kind === "image", (el) => el
          .child(toggleButton("img-reload", th, "undo", false, (_e, cx) => { cx.spawn(async (cx) => { await this.load(cx); }); }, t("refresh"))))
        .when(isRich, (el) => el.child(h_flex().p(2).gap(2).rounded(6).bg(th.raised)
          .child(seg("edit", t("mdEdit"))).child(seg("split", t("mdSplit"))).child(seg("preview", t("mdPreview")))))
        .when(Boolean(this.state) && !this.readonly && !(this.kind === "svg" && this.mode === "preview"), (el) => el
          .child(toggleButton("ed-find", th, "search", Boolean(this.find), (_e, cx) => (this.find ? this.closeFind(cx) : this.openFind("find", cx)), t("findInFile")))
          .child(toggleButton("ed-wrap", th, "rows", this.wrap, (_e, cx) => this.toggleWrap(cx), t("softWrap")))
          .child(toggleButton("ed-autosave", th, "clock", this.autoSave, (_e, cx) => this.toggleAutoSave(cx), t("autoSave")))
          .child(button("save", th, this.saving ? t("saving") : t("save"), (_e, cx) => this.save(cx), { disabled: !this.dirty || this.saving }))))
      .when(Boolean(this.find), (el) => el.child(this.findRow(th)))
      .when(Boolean(this.banner), (el) => el.child(this.bannerRow(th)))
      .child(this.body(th));
  }
}
