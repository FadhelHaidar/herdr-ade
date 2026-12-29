// Right-click menu on the file tree, with herdr-ade's items, and its dialogs:
// new file / folder, rename and delete.
import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { props, theme, setShared, closeOverlay, openOverlay, window, notify, pickFolder } from "herdr";
import { t } from "../lib/i18n.js";
import { reveal } from "../lib/os.js";
import { openFile, requestEditor, baseName } from "../lib/editor.js";
import { createFile, createFolder, rename, duplicatePath, suggestCopyName, distinctParents, removeMany, removeManyPermanently, copyInto, moveInto, openDefault, parentOf } from "../lib/fileops.js";
import { localWindows } from "../lib/powershell.js";
import { icon, button } from "../lib/ui.js";
import { iconSize, radius, space, type } from "../lib/tokens.js";

const refresh = () => setShared("herdr-ade.filesRefresh", Date.now());
let pasteSeq = 0;
const requestPaste = (folder, root, on) => setShared("herdr-ade.filesPaste", { folder, root, on: on ?? null, nonce: `${Date.now()}:${++pasteSeq}:${Math.random().toString(36).slice(2, 6)}` });
let undoSeq = 0;
const postUndo = (record) => setShared("herdr-ade.fileUndo", { nonce: `${Date.now()}:${++undoSeq}:${Math.random().toString(36).slice(2, 6)}`, at: Date.now(), record });
const writeClipboard = (items, on, mode) => {
  const deduped = distinctParents(items, { windows: localWindows(on) });
  if (deduped.length) setShared("herdr-ade.fileClipboard", { items: deduped, on: on ?? null, mode, nonce: `${Date.now()}:${++undoSeq}` });
};

export class FileMenu {
  init(p) {
    this.p = p;
  }

  items() {
    const { path, dir, root, on, space, selected = [], blank } = this.p;
    const dialog = (part, extra = {}) => () => openOverlay({ mod: "herdr-ade", kind: "dialog", width: 440, height: 220, props: { part, root, on, ...extra } });
    // Right-click on the empty space below the tree: create or paste in the root.
    if (blank) return [
      ["plus", t("newFile"), dialog("filePrompt", { mode: "file", folder: root })],
      ["folder", t("newFolder"), dialog("filePrompt", { mode: "folder", folder: root })],
      ["copy", t("paste"), () => requestPaste(root, root, on)],
      ["undo", t("refresh"), () => refresh()],
    ];
    if (selected.length > 1) return this.bulkItems();
    const platform = window()?.platform ?? "linux";
    const canOpenLocal = !on || platform === "windows";
    const revealLabel = platform === "windows"
      ? t(dir ? "openInExplorer" : "revealInExplorer")
      : platform === "macos"
        ? t(dir ? "openInFinder" : "revealInFinder")
        : t("reveal");
    const rel = path.startsWith(root + "/") ? path.slice(root.length + 1) : path;
    const folder = dir ? path : parentOf(path);
    return [
      ...(!dir ? [["file", t("open"), (cx) => openFile(cx, { space, path, on, root, autoFocus: false })]] : []),
      ...(canOpenLocal && !dir ? [["external-link", t("openDefault"), () => openDefault(path, on)]] : []),
      ...(canOpenLocal ? [["folder", revealLabel, () => reveal(path, { dir: Boolean(dir), on })]] : []),
      ["plus", t("newFile"), dialog("filePrompt", { mode: "file", folder })],
      ["folder", t("newFolder"), dialog("filePrompt", { mode: "folder", folder })],
      ["square-pen", t("rename"), dialog("filePrompt", { mode: "rename", path, dir })],
      ["copy-plus", t("duplicate"), dialog("filePrompt", { mode: "duplicate", path, dir })],
      ["copy", t("copy"), () => writeClipboard([{ path, dir: Boolean(dir) }], on, "copy")],
      ["scissors", t("cut"), () => writeClipboard([{ path, dir: Boolean(dir) }], on, "cut")],
      ["copy", t("paste"), () => requestPaste(folder, root, on)],
      ["copy", t("copyRelativePath"), (cx) => cx.write_to_clipboard(rel)],
      ["copy", t("copyAbsolutePath"), (cx) => cx.write_to_clipboard(path)],
      ["undo", t("refresh"), () => refresh()],
      ["x", t("delete"), dialog("fileDelete", { path, dir })],
    ];
  }

  // Two or more rows: the menu acts on the whole selection, not on one row.
  bulkItems() {
    const { path, dir, root, on, selected, selectedItems } = this.p;
    const items = selectedItems?.length ? selectedItems : selected.map((p) => ({ path: p, dir: false }));
    const destFolder = dir ? path : parentOf(path);
    const dialog = (extra) => () => openOverlay({ mod: "herdr-ade", kind: "dialog", width: 440, height: 220, props: { part: "fileDelete", root, on, ...extra } });
    const into = (fn, key, isMove) => async () => {
      const folder = await pickFolder({ prompt: t("chooseFolder") });
      if (!folder) return;
      const windows = localWindows(on);
      const deduped = distinctParents(items, { windows });
      const fold = (p) => {
        const s = String(p ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
        return windows ? s.toLowerCase() : s;
      };
      const targetNorm = fold(folder);
      if (deduped.some((x) => { const n = fold(x.path); return targetNorm === n || targetNorm.startsWith(n + "/"); })) {
        notify({ title: t("pasteIntoItself"), level: "error" });
        return;
      }
      const dirMap = new Map(deduped.map((x) => [x.path, Boolean(x.dir)]));
      const { done, skipped, failed = 0, items: moved = [] } = await fn(deduped.map((x) => x.path), folder, on, { detailed: true });
      if (moved.length) {
        const mapped = moved.map((x) => ({ ...x, dir: dirMap.get(x.from) ?? false }));
        postUndo(isMove
          ? { kind: "move", on: on ?? null, items: mapped }
          : { kind: "copy", srcOn: on ?? null, destOn: on ?? null, dest: folder, items: mapped });
      }
      refresh();
      notify({ title: t(key, { done, skipped }), timeout: 3000 });
      if (failed > 0) notify({ title: t("pasteFailed", { error: `${failed}` }), level: "error" });
    };
    return [
      ["x", t("deleteItems", { count: selected.length }), dialog({ paths: selected })],
      ...(!on ? [["file", t("moveTo"), into(moveInto, "movedMany", true)]] : []),
      ...(!on ? [["copy", t("copyTo"), into(copyInto, "copiedMany", false)]] : []),
      ["copy", t("copy"), () => writeClipboard(items, on, "copy")],
      ["scissors", t("cut"), () => writeClipboard(items, on, "cut")],
      ["copy", t("paste"), () => requestPaste(destFolder, root, on)],
      ["copy", t("copyAbsolutePath"), (cx) => cx.write_to_clipboard(selected.join("\n"))],
      ["undo", t("refresh"), () => refresh()],
    ];
  }

  // A popup's tasks end when it closes: run the action to the end first.
  pick(action, cx) {
    if (this.busy) return;
    this.busy = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try { await action(cx); }
      catch (e) { notify({ title: t("revealFailed", { error: String(e?.message ?? e) }), level: "error" }); }
      finally { closeOverlay(props().overlay); }
    });
  }

  render() {
    const th = theme();
    if (this.busy) return div();
    return v_flex().id("file-menu").size_full().p(space.sm).gap(1).bg(th.popover).text_color(th.foreground).text_size(type.body)
      .children(this.items().map(([glyph, label, action], i) => h_flex().id(`fm-${i}`).h(28).px(space.lg).gap(space.lg).items_center().rounded(radius.control).cursor_pointer()
        .hover((s) => s.bg(th.selected)).on_click((_e, cx) => this.pick(action, cx))
        .child(icon(glyph, iconSize.inline).text_color(th.muted)).child(div().flex_1().truncate().child(label))));
  }
}

// New file, new folder, rename, or duplicate: one name field.
export class FilePrompt {
  init(p, cx) {
    this.p = p;
    const base = p.path ? p.path.split(/[\\/]/).pop() : "";
    const current = p.mode === "rename" ? base : p.mode === "duplicate" ? suggestCopyName(base, Boolean(p.dir)) : "";
    this.input = InputState.new({ value: current, placeholder: t(p.mode === "folder" ? "folderNamePlaceholder" : "fileNamePlaceholder") });
    if (current) {
      const dot = p.dir ? -1 : current.lastIndexOf(".");
      this.input.set_selected_range({ start: 0, end: dot > 0 ? dot : current.length });
    }
    this.input.on("submit", (_e, cx) => this.go(cx));
    this.input.focus();
    this.focusTask = cx.timer.after(300, () => { this.focusTask = null; this.input?.focus(); });
  }

  close() {
    this.focusTask?.cancel();
    this.input?.release?.();
  }

  go(cx) {
    const name = this.input.value().trim();
    if (!name || this.busy) return;
    const { mode, on, root } = this.p;
    this.busy = true; this.error = null; cx.notify();
    cx.spawn(async (cx) => {
      try {
        if (mode === "rename") {
          const to = `${parentOf(this.p.path)}/${name}`;
          if (to === this.p.path) { closeOverlay(props().overlay); return; }
          await rename(this.p.path, to, on);
          postUndo({ kind: "move", on: on ?? null, items: [{ from: this.p.path, to, dir: Boolean(this.p.dir) }] });
        } else if (mode === "duplicate") {
          const dest = `${parentOf(this.p.path)}/${name}`;
          await duplicatePath(this.p.path, dest, on);
          postUndo({ kind: "copy", srcOn: on ?? null, destOn: on ?? null, dest: parentOf(dest), items: [{ from: this.p.path, to: dest, dir: Boolean(this.p.dir) }] });
          if (!this.p.dir) await openFile(cx, { path: dest, on, root, autoFocus: false });
        } else if (mode === "folder") {
          await createFolder(`${this.p.folder}/${name}`, on);
          postUndo({ kind: "barrier", op: "create" });
        } else {
          const path = `${this.p.folder}/${name}`;
          await createFile(path, on);
          postUndo({ kind: "barrier", op: "create" });
          await openFile(cx, { path, on, root });
        }
        refresh();
        closeOverlay(props().overlay);
      } catch (e) { this.error = String(e?.message ?? e); }
      finally { this.busy = false; cx.notify(); }
    });
  }

  render() {
    const th = theme(), mode = this.p.mode;
    return v_flex().size_full().p(space.xxl).gap(space.lg).bg(th.popover).text_color(th.foreground).text_size(type.body)
      .child(div().text_size(type.title).font_semibold().child(t(mode === "rename" ? "rename" : mode === "duplicate" ? "duplicate" : mode === "folder" ? "newFolder" : "newFile")))
      .child(div().text_size(type.meta).text_color(th.dim).truncate().child(mode === "rename" || mode === "duplicate" ? this.p.path : this.p.folder))
      .child(div().px(space.md).rounded(radius.control).border_1().border_color(th.accent).bg(th.background).child(Input.new(this.input).h(32).text_size(type.primary).text_color(th.foreground)))
      .when(Boolean(this.error), (el) => el.child(div().text_size(type.body).text_color(th.ansi1).child(this.error)))
      .child(div().flex_1())
      .child(h_flex().gap(space.lg).justify_end()
        .child(button("cancel", th, t("cancel"), () => closeOverlay(props().overlay)))
        .child(button("ok", th, t(mode === "rename" ? "rename" : mode === "duplicate" ? "duplicate" : "create"), (_e, cx) => this.go(cx), { primary: true, disabled: this.busy })));
  }
}

export class FileDelete {
  init(p, cx) {
    this.p = p;
    // Enter deletes and Escape cancels, so the dialog works without the mouse.
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  close() {
    this.handle?.release?.();
  }

  // Trash first; when the trash refuses (some mounts have none), say so and
  // let the person choose to delete for good. One dialog serves a row or a
  // whole selection.
  paths() {
    const raw = this.p.paths ?? [this.p.path];
    return distinctParents(raw.map((path) => ({ path, dir: false })), { windows: localWindows(this.p.on) }).map((x) => x.path);
  }

  go(cx, permanently = false) {
    if (this.busy) return;
    this.busy = true; this.error = null; cx.notify();
    cx.spawn(async (cx) => {
      try {
        await (permanently ? removeManyPermanently : removeMany)(this.paths(), this.p.on);
        postUndo({ kind: "barrier", op: "delete" });
        refresh(); closeOverlay(props().overlay);
      } catch (e) {
        this.error = String(e?.message ?? e);
        this.trashFailed = !permanently;
        postUndo({ kind: "barrier", op: "delete" });
        refresh();
      }
      finally { this.busy = false; cx.notify(); }
    });
  }

  render() {
    const th = theme(), paths = this.paths(), name = baseName(paths[0]);
    return v_flex().size_full().p(space.xxl).gap(space.lg).bg(th.popover).text_color(th.foreground).text_size(type.body)
      .track_focus(this.handle).on_key_down((e, cx) => {
        const m = e.modifiers ?? {};
        if (m.control || m.platform || m.alt || m.shift) return;
        if (e.key === "enter" || e.key === "return") { cx.stop_propagation(); this.go(cx); }
        else if (e.key === "escape") { cx.stop_propagation(); closeOverlay(props().overlay); }
      })
      .child(div().text_size(type.title).font_semibold().child(paths.length > 1 ? t("deleteItemsTitle", { count: paths.length }) : t("deleteFileTitle", { name })))
      .child(div().text_color(th.muted).child(paths.length > 1 ? t("deleteItemsBody") : t(this.p.dir ? "deleteFolderBody" : "deleteFileBody")))
      .when(Boolean(this.error), (el) => el.child(div().text_size(type.body).text_color(th.ansi1).child(this.error)))
      .child(div().flex_1())
      .child(h_flex().gap(space.lg).justify_end()
        .child(button("cancel", th, t("cancel"), () => closeOverlay(props().overlay)))
        .when(Boolean(this.trashFailed), (el) => el.child(button("delete-forever", th, t("deletePermanently"), (_e, cx) => this.go(cx, true), { disabled: this.busy })))
        .child(button("delete", th, t("delete"), (_e, cx) => this.go(cx), { primary: true, disabled: this.busy })));
  }
}

// Closing a tab with unsaved edits: Save / Don't Save / Cancel. The file's
// editor is shown (its tab was selected first) and acts on the request.
export class Unsaved {
  init(p, cx) {
    this.p = p;
    this.handle = cx.focus_handle?.() ?? null;
    this.handle?.focus?.();
  }

  close() {
    this.handle?.release?.();
    this.handle = null;
  }

  answer(action) {
    requestEditor(this.p.path, this.p.on ?? null, action, this.p.tab ?? null, this.p.pane ?? null);
    closeOverlay(props().overlay);
  }

  render() {
    const th = theme();
    return v_flex().size_full().p(space.xxl).gap(space.lg).bg(th.popover).text_color(th.foreground).text_size(type.body)
      .when(Boolean(this.handle), (el) => el.track_focus(this.handle))
      .on_key_down((e, cx) => {
        const m = e.modifiers ?? {};
        if (m.control || m.platform || m.alt || m.shift) return;
        if (e.key === "enter" || e.key === "return") { cx.stop_propagation(); this.answer("save-close"); }
        else if (e.key === "escape") { cx.stop_propagation(); closeOverlay(props().overlay); }
      })
      .child(div().text_size(type.title).font_semibold().child(t("unsavedTitle", { name: baseName(this.p.path) })))
      .child(div().text_color(th.muted).child(t("unsavedBody")))
      .child(div().flex_1())
      .child(h_flex().gap(space.lg).justify_end()
        .child(button("cancel", th, t("cancel"), () => closeOverlay(props().overlay)))
        .child(button("dont-save", th, t("dontSave"), () => this.answer("discard-close")))
        .child(button("save", th, t("save"), () => this.answer("save-close"), { primary: true })));
  }
}
