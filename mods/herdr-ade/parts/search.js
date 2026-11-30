// Project search: type, and the checkout is searched with rg (git grep where rg
// is missing). Hits are grouped by file; clicking one opens that file at that
// line, the same entry point the Files tree and terminal links use.
import { div, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Scrollbar } from "gpui-base";
import { theme, settings, shared, run } from "herdr";
import { t, locale } from "../lib/i18n.js";
import { search, groupByFile } from "../lib/search.js";
import { here, repoOf } from "../lib/git.js";
import { openFile } from "../lib/editor.js";
import { fileIcon } from "../lib/fileIcons.js";
import { icon } from "../lib/ui.js";

const DEBOUNCE_MS = 250;

export class Search {
  static COMMANDS = ["search"];

  // The key also brings the panel forward: searching a panel nobody can see is
  // nothing, and the input only takes the keyboard once the tab is shown.
  command(name, cx) {
    if (name !== "search") return;
    run("layout.show", { id: "panel" });
    run("layout.select", { stack: "panel-body", child: "search" });
    this.input.focus();
    cx.timer.after(60, (cx) => { this.input.focus(); cx.notify(); });
  }

  init(_props, cx) {
    this.makeInput();
    this.root = null; this.on = null; this.context = null;
    this.query = ""; this.groups = []; this.hits = 0; this.tool = null;
    this.limited = false; this.busy = false; this.error = null; this.task = null;
    this.lastCommandNonce = null; this.rebuildingInput = false; this.focusTask = null;
  }

  close() {
    this.task?.cancel();
    this.focusTask?.cancel();
    this.input?.release();
  }

  makeInput() {
    const value = this.input?.value() ?? "";
    this.input?.release();
    this.inputLocale = locale();
    this.input = InputState.new({ placeholder: t("searchPlaceholder"), value });
    this.input.on("change", (_e, cx) => { this.query = this.input.value(); this.schedule(cx); });
    this.input.on("submit", (_e, cx) => this.schedule(cx, 0));
  }

  // Typing is noisy; one search per pause, and only the last answer counts.
  schedule(cx, delay = DEBOUNCE_MS) {
    this.task?.cancel();
    const token = (this.token = (this.token ?? 0) + 1);
    if (!this.query.trim()) {
      this.groups = []; this.hits = 0; this.tool = null; this.error = null; this.busy = false;
      cx.notify();
      return;
    }
    this.busy = true; cx.notify();
    this.task = cx.timer.after(delay, (cx) => this.run(cx, token));
  }

  run(cx, token) {
    const { cwd, on } = here();
    if (!cwd) { this.busy = false; this.error = t("noFolder"); cx.notify(); return; }
    const query = this.query;
    cx.spawn(async (cx) => {
      try {
        const repo = await repoOf(cwd, on).catch(() => null);
        const root = repo?.top ?? cwd;
        const result = await search(root, on, query);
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

  pick(hit, cx) {
    if (!this.root) return;
    openFile(cx, {
      space: here().space?.id, path: `${this.root}/${hit.path}`, on: this.on, root: this.root,
      line: hit.line, column: hit.column ?? null,
    });
  }

  hitRow(hit, index, th) {
    return h_flex().id(`sh-${index}`).h(24).flex_none().mx(4).px(6).gap(8).items_center().rounded(4).cursor_pointer()
      .hover((s) => s.bg(th.hover))
      .on_click((_e, cx) => this.pick(hit, cx))
      .child(div().flex_none().w(38).text_right().text_size(11).text_color(th.dim).child(String(hit.line)))
      .child(div().flex_1().min_w(0).truncate().font_family(settings().font_family ?? "JetBrains Mono").text_size(11.5).child(hit.text.trim() || " "));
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
    const th = theme(), dark = Boolean(settings().dark);
    shared("herdr-ade.locale");
    this.takeCommand(cx);
    if (locale() !== this.inputLocale && !this.rebuildingInput) {
      this.rebuildingInput = true;
      cx.timer.after(0, (cx) => { this.rebuildingInput = false; this.makeInput(); cx.notify(); });
    }
    const files = this.groups.length, query = this.query.trim();
    const rows = this.groups.flatMap((group) => {
      const parts = group.path.split("/"), name = parts.pop() || group.path, dir = parts.join("/");
      return [
        h_flex().id(`sf-${group.path}`).h(26).flex_none().px(10).gap(6).items_center().bg(th.raised + "66")
          .child(image(fileIcon(group.path, false, false, dark)).size(13).flex_none())
          .child(div().flex_none().max_w(160).truncate().text_size(12).child(name))
          .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(th.dim).child(dir))
          .child(div().flex_none().text_size(10.5).text_color(th.dim).child(String(group.hits.length))),
        ...group.hits.map((hit, i) => this.hitRow(hit, `${group.path}:${i}`, th)),
      ];
    });
    const summary = !query
      ? ""
      : this.busy ? t("searching")
        : this.error ? this.error
          : this.hits ? t("searchResults", { files, count: this.hits })
            : t("noMatches");
    return v_flex().id("search").size_full().min_h(0).bg(th.background).text_color(th.foreground).text_size(13)
      .child(h_flex().h(36).flex_none().px(10).gap(8).items_center().border_b(1).border_color(th.border)
        .child(icon("search", 13).text_color(th.dim))
        .child(div().flex_1().min_w(0).child(Input.new(this.input).h(26).text_size(12.5).text_color(th.foreground)))
        .when(Boolean(this.tool), (el) => el.child(div().flex_none().text_size(10.5).text_color(th.dim).child(this.tool))))
      .child(h_flex().h(24).flex_none().px(10).items_center()
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(this.error ? th.ansi1 : th.dim).child(summary))
        .when(this.limited, (el) => el.child(div().flex_none().text_size(10.5).text_color(th.dim).child(t("searchLimited", { count: this.hits })))))
      .child(div().flex_1().min_h(0).relative()
        .child(v_flex().id("search-list").absolute().inset_0().overflow_y_scroll().py(2).children(rows))
        .child(Scrollbar.vertical("search-list").absolute().inset_0()));
  }
}
