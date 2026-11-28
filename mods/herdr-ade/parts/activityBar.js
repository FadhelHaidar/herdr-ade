// The activity rail: 44 pixels down the left edge, one icon per panel, with a
// live count where a count means something (changed files, agents waiting). The
// last group toggles the left panel, opens the diff dialog and the app's
// settings, so the rail is the whole window's control strip, not just a tab bar.
import { div } from "gpui-kit";
import { v_flex } from "gpui-base";
import { theme, shared, run, agents, openOverlay, layout } from "herdr";
import { t } from "../lib/i18n.js";
import { here, repoOf } from "../lib/git.js";
import { readStatus, poll } from "../lib/repoCache.js";
import { find, icon } from "../lib/ui.js";

// Left-side panel tabs only; Files and Source Control live in the right drawer.
const TABS = [
  ["search", "search", "search", "panel"],
  ["agents", "terminal", "agentsTitle", "panel"],
];

export class ActivityBar {
  init(_props, cx) {
    this.selectedPanel = null;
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

  isActive(child, side) {
    const root = layout();
    if (side === "panel") {
      const panel = find(root, "panel");
      return panel ? Boolean(!panel.hidden && panel.active === child) : this.selectedPanel === child;
    }
    return false;
  }

  // Clicking a visible active tab collapses that side; otherwise show and select it.
  show(child, side) {
    const root = layout();
    const node = find(root, side);
    if (node && this.isActive(child, side)) {
      run("layout.hide", { id: side });
      return;
    }
    this.selectedPanel = child;
    run("layout.show", { id: side });
    run("layout.select", { stack: "panel", child });
  }

  button(th, tab, badge, onClick) {
    const [child, glyph, label, side] = tab, on = side ? this.isActive(child, side) : false;
    return div().id(`rail-${child}`).size(36).flex_none().flex().items_center().justify_center().relative().rounded(6).cursor_pointer()
      .when(on, (el) => el.bg(th.raised))
      .hover((s) => s.bg(th.hover)).tooltip(t(label))
      .on_click((_e, cx) => { onClick(cx); cx.notify(); })
      .child(icon(glyph, 17).text_color(on ? th.foreground : th.dim))
      .when(Boolean(badge), (el) => el.child(div().absolute().bottom(1).right(2).h(13).min_w(13).px(3).flex().items_center().justify_center()
        .rounded(7).bg(child === "agents" ? th.blocked : th.raised).text_size(9).text_color(child === "agents" ? th.solid_foreground : th.muted)
        .child(String(badge))));
  }

  render(cx) {
    const th = theme();
    shared("herdr-ade.locale");
    const attention = agents().filter((agent) => agent.status === "blocked").length;
    const badge = (child) => (child === "agents" ? attention : 0);
    return v_flex().id("rail").size_full().items_center().py(8).bg(th.chrome).border_r(1).border_color(th.border)
      .child(v_flex().flex_1().gap(2).items_center()
        .children(TABS.map((tab) => this.button(th, tab, badge(tab[0]), () => this.show(tab[0], tab[3])))))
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
        .child(this.button(th, ["drawer", "git-commit", "toggleDrawer"], this.changed ?? 0, () => run("layout.toggle", { id: "drawer" }))));
  }
}
