// Project search: type, and the checkout is searched with rg (git grep where rg
// is missing). Hits are grouped by file; clicking one opens that file at that
// line, the same entry point the Files tree and terminal links use.
import { div, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Scrollbar, v_virtual_list } from "gpui-base";
import { theme, settings, shared, run, layout } from "herdr";
import { t, locale } from "../lib/i18n.js";
import { search, groupByFile, previewSegments, replaceInFiles } from "../lib/search.js";
import { invalidate } from "../lib/repoCache.js";
import { here, repoOf } from "../lib/git.js";
import { openFile } from "../lib/editor.js";
import { fileIcon } from "../lib/fileIcons.js";
import { icon, find } from "../lib/ui.js";
import { iconSize, radius, space, type } from "../lib/tokens.js";

const DEBOUNCE_MS = 250;

export class Search {
  static COMMANDS = ["search"];

  // The key also brings the panel forward: searching a panel nobody can see is
  // nothing, and the input only takes the keyboard once the tab is shown.
  command(name, cx) {
    if (name !== "search") return;
    run("layout.show", { id: "panel" });
    if (find(layout(), "panel-body")?.children?.some((c) => c.id === "search")) {
      run("layout.select", { stack: "panel-body", child: "search" });
    }
    this.input.focus();
    this.focusTask?.cancel();
    this.focusTask = cx.timer.after(60, (cx) => { this.focusTask = null; this.input.focus(); cx.notify(); });
  }

  init(p, cx) {
    this.visibilityCheck = p?.isVisible ?? null;
    this.makeInput();
    this.root = null; this.on = null; this.context = null;
    this.query = ""; this.groups = []; this.hits = 0; this.tool = null;
    this.caseSensitive = false; this.replaceOpen = false; this.replaceValue = "";
    this.replaceInput = null; this.replacing = false; this.replaceNote = null; this.confirmReplaceAll = false;
    this.limited = false; this.busy = false; this.error = null; this.task = null;
    this.lastCommandNonce = null; this.rebuildingInput = false; this.focusTask = null;
    this.clearedWhileHidden = false; this.wakeTask = null;
    this.flatGroups = null; this.flatItems = []; this.flatSizes = []; this.flatByKey = new Map();
  }

  isVisible() {
    if (this.visibilityCheck) return Boolean(this.visibilityCheck());
    const root = layout();
    const panel = find(root, "panel");
    if (!panel) return true;
    if (panel.hidden) return false;
    const stack = find(panel, "panel-body");
    return !stack?.active || stack.active === "search";
  }

  clearResults() {
    this.groups = []; this.hits = 0; this.limited = false; this.error = null;
    this.flatGroups = null; this.flatItems = []; this.flatSizes = []; this.flatByKey = new Map();
    this.clearedWhileHidden = Boolean(this.query.trim());
  }

  close() {
    this.task?.cancel();
    this.focusTask?.cancel();
    this.wakeTask?.cancel();
    this.input?.release();
    this.replaceInput?.release();
    this.replaceInput = null;
  }

  makeInput() {
    const value = this.input?.value() ?? "";
    this.input?.release();
    this.inputLocale = locale();
    this.input = InputState.new({ placeholder: t("searchPlaceholder"), value });
    this.input.on("change", (_e, cx) => {
      this.query = this.input.value();
      this.clearedWhileHidden = false;
      this.replaceNote = null;
      this.confirmReplaceAll = false;
      this.schedule(cx);
    });
    this.input.on("submit", (_e, cx) => { this.clearedWhileHidden = false; this.schedule(cx, 0); });
    if (this.replaceOpen) this.makeReplaceInput();
  }

  makeReplaceInput() {
    const value = this.replaceInput?.value() ?? this.replaceValue ?? "";
    this.replaceInput?.release();
    this.replaceInput = InputState.new({ placeholder: t("replacePlaceholder"), value });
    this.replaceInput.on("change", (_e, cx) => {
      this.replaceValue = this.replaceInput.value();
      this.confirmReplaceAll = false;
      cx.notify();
    });
    this.replaceInput.on("submit", (_e, cx) => this.doReplaceAll(cx));
  }

  toggleReplace(cx) {
    this.replaceOpen = !this.replaceOpen;
    this.confirmReplaceAll = false;
    this.replaceNote = null;
    if (this.replaceOpen && !this.replaceInput) this.makeReplaceInput();
    if (this.query.trim()) this.schedule(cx, 0);
    else cx.notify();
  }

  toggleCase(cx) {
    this.caseSensitive = !this.caseSensitive;
    this.confirmReplaceAll = false;
    this.replaceNote = null;
    if (this.query.trim()) this.schedule(cx, 0);
    else cx.notify();
  }

  // Typing is noisy; one search per pause, and only the last answer counts.
  schedule(cx, delay = DEBOUNCE_MS) {
    this.task?.cancel();
    const token = (this.token = (this.token ?? 0) + 1);
    if (!this.query.trim()) {
      this.groups = []; this.hits = 0; this.tool = null; this.error = null; this.busy = false; this.clearedWhileHidden = false;
      cx.notify();
      return;
    }
    this.busy = true; cx.notify();
    this.task = cx.timer.after(delay, (cx) => this.run(cx, token));
  }

  run(cx, token) {
    const { cwd, on } = here();
    if (!cwd) { this.busy = false; this.error = t("noFolder"); cx.notify(); return; }
    const query = this.query, caseSensitive = this.caseSensitive, literal = this.replaceOpen;
    cx.spawn(async (cx) => {
      try {
        const repo = await repoOf(cwd, on).catch(() => null);
        const root = repo?.top ?? cwd;
        const result = await search(root, on, query, { caseSensitive, literal });
        if (token !== this.token) return;
        this.root = root; this.on = on;
        this.groups = groupByFile(result.hits);
        this.hits = result.hits.length;
        this.tool = result.tool; this.limited = result.limited; this.error = null;
      } catch (e) {
        if (token === this.token) {
          this.groups = []; this.hits = 0;
          this.error = t("searchFailed", { error: String(e?.message ?? e) });
        }
      } finally {
        if (token === this.token) { this.busy = false; cx.notify(); }
      }
    });
  }

  doReplaceAll(cx) {
    const paths = this.groups.map((g) => g.path);
    if (!paths.length || !this.query || !this.root || this.replacing || this.busy) return;
    if (paths.length > 1 && !this.confirmReplaceAll) {
      this.confirmReplaceAll = true;
      cx.notify();
      return;
    }
    this.confirmReplaceAll = false;
    this.doReplace(paths, cx);
  }

  doReplace(relPaths, cx) {
    if (!relPaths?.length || !this.query || !this.root || this.replacing) return;
    const root = this.root, on = this.on, query = this.query, replacement = this.replaceValue;
    const caseSensitive = this.caseSensitive;
    this.replacing = true;
    this.confirmReplaceAll = false;
    this.replaceNote = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const res = await replaceInFiles(root, on, relPaths, query, replacement, {
          caseSensitive,
          dirtyKeys: shared("herdr-ade.dirty") ?? {},
        });
        if (res.filesChanged > 0) invalidate(root, on, { stat: true });
        const parts = [t("replaceSummary", { count: res.replacements, files: res.filesChanged })];
        if (res.skippedDirty.length) parts.push(t("replaceSkippedDirty", { count: res.skippedDirty.length }));
        if (res.conflicts.length) parts.push(t("replaceConflicts", { count: res.conflicts.length }));
        if (res.errors.length) parts.push(t("replaceErrors", { count: res.errors.length }));
        this.replaceNote = parts.join(" · ");
      } catch (e) {
        this.replaceNote = t("replaceFailed", { error: String(e?.message ?? e) });
      } finally {
        this.replacing = false;
        this.schedule(cx, 0);
      }
    });
  }

  pick(hit, cx) {
    if (!this.root) return;
    openFile(cx, {
      space: here().space?.id, path: `${this.root}/${hit.path}`, on: this.on, root: this.root,
      line: hit.line, column: hit.column ?? null,
    });
  }

  fileRow(row, th, dark) {
    const canReplace = Boolean(this.replaceOpen && this.root && this.query && !this.replacing && !this.busy);
    return h_flex().id(row.key).h(26).flex_none().px(space.md).gap(space.sm).items_center().bg(th.raised + "66")
      .when(canReplace, (el) => el.cursor_pointer().hover((s) => s.bg(th.hover)).tooltip(t("clickToReplaceFile")))
      .child(image(fileIcon(row.path, false, false, dark)).size(16).flex_none())
      .child(div().flex_none().max_w(160).truncate().text_size(type.body).child(row.name))
      .child(div().flex_1().min_w(0).truncate().text_size(type.meta).text_color(th.dim).child(row.dir))
      .when(canReplace, (el) => el.child(div().id(`sr-file-${row.path}`).h(18).px(space.sm).flex_none().flex().items_center().rounded(radius.tiny)
        .border_1().border_color(th.border).bg(th.background)
        .text_size(type.meta).text_color(th.muted)
        .child(t("replace"))))
      .child(div().flex_none().text_size(type.meta).text_color(th.dim).child(String(row.count)));
  }

  hitRow(hit, index, th, mono = settings().font_family ?? "JetBrains Mono") {
    const trimmed = hit.text.trim() || " ";
    const preview = this.replaceOpen && this.query
      ? h_flex().flex_1().min_w(0).overflow_hidden().items_center().font_family(mono).text_size(type.body)
        .children(previewSegments(trimmed, this.query, this.replaceValue, { caseSensitive: this.caseSensitive }).flatMap((seg) => {
          if (seg.kind === "text") return [div().flex_none().whitespace_nowrap().child(seg.text)];
          const nodes = [div().flex_none().px(2).rounded(radius.tiny).bg(th.ansi1 + "28").text_color(th.ansi1).whitespace_nowrap().child(seg.text)];
          if (seg.replacement) nodes.push(div().flex_none().px(2).rounded(radius.tiny).bg(th.ansi2 + "28").text_color(th.ansi2).whitespace_nowrap().child(seg.replacement));
          return nodes;
        }))
      : div().flex_1().min_w(0).truncate().font_family(mono).text_size(type.body).child(trimmed);
    return h_flex().id(`sh-${index}`).h(24).flex_none().mx(space.sm).px(space.md).gap(space.lg).items_center().rounded(radius.control).cursor_pointer()
      .hover((s) => s.bg(th.hover))
      .child(div().flex_none().w(38).text_right().text_size(type.meta).text_color(th.dim).child(String(hit.line)))
      .child(preview);
  }

  flatRows() {
    if (this.flatGroups === this.groups) return { items: this.flatItems, sizes: this.flatSizes, byKey: this.flatByKey };
    const items = [], sizes = [], byKey = new Map();
    for (const group of this.groups) {
      const parts = group.path.split("/"), name = parts.pop() || group.path, dir = parts.join("/");
      const fKey = `sf-${group.path}`;
      const fRow = { kind: "file", key: fKey, path: group.path, name, dir, count: group.hits.length };
      items.push(fRow); sizes.push(26); byKey.set(fKey, fRow);
      for (let i = 0; i < group.hits.length; i++) {
        const hit = group.hits[i];
        const index = `${group.path}:${i}`;
        const hKey = `sh-${index}`;
        const hRow = { kind: "hit", key: hKey, index, hit };
        items.push(hRow); sizes.push(24); byKey.set(hKey, hRow);
      }
    }
    this.flatGroups = this.groups;
    this.flatItems = items;
    this.flatSizes = sizes;
    this.flatByKey = byKey;
    return { items, sizes, byKey };
  }

  // A key or palette entry that named this panel selected its tab; its command
  // arrives here, after the tab is shown, because a hidden part hears nothing.
  takeCommand(cx) {
    const pending = shared("herdr-ade.command");
    if (!pending || pending.name !== "search" || pending.nonce === this.lastCommandNonce) return;
    this.lastCommandNonce = pending.nonce;
    this.focusTask?.cancel();
    this.focusTask = cx.timer.after(40, (cx) => { this.focusTask = null; this.input?.focus(); cx.notify(); });
  }

  render(cx) {
    if (!this.isVisible()) return div();
    if (this.clearedWhileHidden && !this.wakeTask) {
      this.clearedWhileHidden = false;
      if (this.query.trim()) {
        this.busy = true;
        this.wakeTask = cx.timer.after(0, (cx) => { this.wakeTask = null; this.schedule(cx, 0); });
      }
    }
    const th = theme(), dark = Boolean(settings().dark), mono = settings().font_family ?? "JetBrains Mono";
    shared("herdr-ade.locale");
    this.takeCommand(cx);
    if (locale() !== this.inputLocale && !this.rebuildingInput) {
      this.rebuildingInput = true;
      cx.timer.after(0, (cx) => { this.rebuildingInput = false; this.makeInput(); cx.notify(); });
    }
    const files = this.groups.length, query = this.query.trim();
    const { items, sizes, byKey } = this.flatRows();
    const list = items.length
      ? v_virtual_list(
          "search-list",
          items.length,
          sizes,
          (i) => items[i].key,
          (range) => items.slice(range.start, range.end).map((row) =>
            row.kind === "file" ? this.fileRow(row, th, dark) : this.hitRow(row.hit, row.index, th, mono)),
        ).on_item_click((key, cx) => {
          const row = byKey.get(key);
          if (row?.kind === "hit") this.pick(row.hit, cx);
          else if (row?.kind === "file" && this.replaceOpen && this.root && this.query && !this.replacing && !this.busy) {
            this.doReplace([row.path], cx);
          }
        }).absolute().inset_0()
      : div().id("search-list").absolute().inset_0();
    const summary = !query
      ? (this.replaceNote ?? "")
      : this.replacing ? t("replacing")
        : this.busy ? t("searching")
          : this.error ? this.error
            : this.replaceNote ? this.replaceNote
              : this.hits ? t("searchResults", { files, count: this.hits })
                : t("noMatches");
    const canReplaceAll = Boolean(this.replaceOpen && this.root && query && files > 0 && !this.replacing && !this.busy);
    return v_flex().id("search").size_full().min_h(0).bg(th.background).text_color(th.foreground).text_size(type.body)
      .child(h_flex().h(36).flex_none().px(space.md).gap(space.sm).items_center().border_b(1).border_color(th.border)
        .child(div().id("search-toggle-replace").size(20).flex_none().flex().items_center().justify_center().rounded(radius.tiny).cursor_pointer()
          .text_color(this.replaceOpen ? th.foreground : th.dim).hover((s) => s.bg(th.hover).text_color(th.foreground))
          .tooltip(t("toggleReplace")).on_click((_e, cx) => this.toggleReplace(cx))
          .child(icon(this.replaceOpen ? "chevron-down" : "chevron-right", iconSize.inline)))
        .child(icon("search", iconSize.inline).text_color(th.dim))
        .child(div().flex_1().min_w(0).child(Input.new(this.input).h(26).text_size(type.body).text_color(th.foreground)))
        .child(div().id("search-match-case").h(20).px(space.sm).flex_none().flex().items_center().rounded(radius.tiny).cursor_pointer()
          .border_1().border_color(this.caseSensitive ? th.accent : th.border)
          .bg(this.caseSensitive ? th.accent + "18" : th.background)
          .text_size(type.meta).text_color(this.caseSensitive ? th.accent : th.dim)
          .hover((s) => s.bg(th.hover)).tooltip(t("matchCase"))
          .on_click((_e, cx) => this.toggleCase(cx))
          .child("Aa"))
        .when(Boolean(this.tool), (el) => el.child(div().flex_none().text_size(type.meta).text_color(th.dim).child(this.tool))))
      .when(this.replaceOpen && Boolean(this.replaceInput), (el) => el.child(h_flex().id("search-replace-row").h(34).flex_none().px(space.md).gap(space.sm).items_center().border_b(1).border_color(th.border)
        .child(div().w(20).flex_none())
        .child(div().flex_1().min_w(0).child(Input.new(this.replaceInput).h(24).text_size(type.body).text_color(th.foreground)))
        .child(div().id("search-replace-all").h(22).px(space.md).flex_none().flex().items_center().rounded(radius.tiny)
          .border_1().border_color(this.confirmReplaceAll ? th.ansi1 : th.input)
          .bg(this.confirmReplaceAll ? th.ansi1 + "18" : canReplaceAll ? th.raised : th.background)
          .text_size(type.meta).text_color(this.confirmReplaceAll ? th.ansi1 : canReplaceAll ? th.foreground : th.dim)
          .when(canReplaceAll, (b) => b.cursor_pointer().hover((s) => s.bg(th.hover)).on_click((_e, cx) => this.doReplaceAll(cx)))
          .child(this.confirmReplaceAll ? t("replaceAllConfirm", { files }) : t("replaceAll")))))
      .child(h_flex().h(24).flex_none().px(space.md).items_center()
        .child(div().flex_1().min_w(0).truncate().text_size(type.meta).text_color(this.error ? th.ansi1 : th.dim).child(summary))
        .when(this.limited, (el) => el.child(div().flex_none().text_size(type.meta).text_color(th.dim).child(t("searchLimited", { count: this.hits })))))
      .child(div().flex_1().min_h(0).relative()
        .child(list)
        .when(items.length > 0, (el) => el.child(Scrollbar.vertical("search-list").viewport_from_layout().absolute().inset_0())));
  }
}
