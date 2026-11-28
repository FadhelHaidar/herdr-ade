// The activity rail: 44 pixels down the left edge, one icon per panel, with a
// live count where a count means something (changed files, agents waiting). The
// last group toggles the left panel, opens the diff dialog and the app's
// settings, so the rail is the whole window's control strip, not just a tab bar.
import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { theme, shared, run, agents, openOverlay } from "herdr";
import { t } from "../lib/i18n.js";
import { here, repoOf } from "../lib/git.js";
import { readStatus, poll } from "../lib/repoCache.js";
import { icon } from "../lib/ui.js";

// id of the panel stack's child, its icon, and the label key.
const TABS = [
  ["files", "folder", "files"],
  ["search", "search", "search"],
  ["agents", "terminal", "agentsTitle"],
  ["changes", "git-compare", "changes"],
];

export class ActivityBar {
  init(_props, cx) {
    this.selected = "files";
    this.changed = null;
    this.refresh(cx);
    poll(cx, (cx) => this.refresh(cx));
  }

  // The rail's count: everything Git reports changed in the focused checkout.
  refresh(cx) {
    const { cwd, on } = here();
    if (!cwd) return;
    cx.spawn(async (cx) => {
      const repo = await repoOf(cwd, on).catch(() => null);
      if (!repo) { this.changed = 0; cx.notify(); return; }
      const status = await readStatus(repo.top, on).catch(() => null);
      if (!status) return;
      this.changed = status.staged.length + status.unstaged.length + status.untracked.length + status.conflicts.length;
      cx.notify();
    });
  }

  // Showing a tab also brings the panel back if it was toggled away.
  show(child) {
    this.selected = child;
    run("layout.show", { id: "panel" });
    run("layout.select", { stack: "panel", child });
  }

  button(th, tab, badge, onClick) {
    const [child, glyph, label] = tab, on = this.selected === child;
    return div().id(`rail-${child}`).size(36).flex_none().flex().items_center().justify_center().relative().rounded(6).cursor_pointer()
      .when(on, (el) => el.bg(th.raised))
      .hover((s) => s.bg(th.hover)).tooltip(t(label))
      .on_click((_e, cx) => { onClick(cx); cx.notify(); })
      .child(icon(glyph, 17).text_color(on ? th.foreground : th.dim))
      .when(Boolean(badge), (el) => el.child(div().absolute().bottom(1).right(2).h(13).min_w(13).px(3).flex().items_center().justify_center()
        .rounded(7).bg(tab === "agents" ? th.blocked : th.raised).text_size(9).text_color(tab === "agents" ? th.solid_foreground : th.muted)
        .child(String(badge))));
  }

  render(cx) {
    const th = theme();
    shared("herdr-ade.locale");
    const attention = agents().filter((agent) => agent.status === "blocked").length;
    const badge = (child) => (child === "agents" ? attention : child === "changes" ? this.changed ?? 0 : 0);
    return v_flex().id("rail").size_full().items_center().py(8).bg(th.chrome).border_r(1).border_color(th.border)
      .child(v_flex().flex_1().gap(2).items_center()
        .children(TABS.map((tab) => this.button(th, tab, badge(tab[0]), () => this.show(tab[0])))))
      .child(v_flex().gap(2).items_center()
        .child(this.button(th, ["panel", "sidebar", "toggleSidebar"], 0, () => run("layout.toggle", { id: "panel" })))
        .child(div().id("rail-diff").size(36).flex_none().flex().items_center().justify_center().rounded(6).cursor_pointer()
          .hover((s) => s.bg(th.hover)).tooltip(t("viewDiffRow"))
          .on_click(() => openOverlay({ mod: "herdr-ade", kind: "dialog", width: 0.92, height: 0.88, props: { part: "diff", tab: "changes" } }))
          .child(icon("maximize", 16).text_color(th.dim)))
        .child(div().id("rail-settings").size(36).flex_none().flex().items_center().justify_center().rounded(6).cursor_pointer()
          .hover((s) => s.bg(th.hover)).tooltip(t("settings"))
          .on_click(() => run("app.settings"))
          .child(icon("settings", 16).text_color(th.dim)))
        .child(div().id("rail-drawer").size(36).flex_none().flex().items_center().justify_center().rounded(6).cursor_pointer()
          .hover((s) => s.bg(th.hover)).tooltip(t("toggleDrawer"))
          .on_click(() => run("layout.toggle", { id: "drawer" }))
          .child(icon("git-commit", 16).text_color(th.dim))));
  }
}
