// Mode switcher at the top of the right drawer: Files, Source Control (index),
// and All Changes (2code's combined view against HEAD). One drawer, one place
// for the checkout and Git, never duplicated beside the left panel.
import { div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { layout, run, shared, theme } from "herdr";
import { t } from "../lib/i18n.js";
import { find, icon } from "../lib/ui.js";

const MODES = [
  ["files", "folder", "files"],
  ["scm", "git-commit", "sourceControl"],
  ["changes", "git-compare", "allChanges"],
];

export class DrawerTabs {
  init() {
    this.fallback = "scm";
  }

  active() {
    return find(layout(), "drawer-stack")?.active ?? this.fallback;
  }

  select(child) {
    this.fallback = child;
    run("layout.show", { id: "drawer" });
    run("layout.select", { stack: "drawer-stack", child });
  }

  render() {
    const th = theme();
    shared("herdr-ade.locale");
    const current = this.active();
    return h_flex().id("drawer-tabs").size_full().px(8).gap(4).items_center().bg(th.chrome).border_b(1).border_color(th.border)
      .child(h_flex().flex_1().min_w(0).p(2).gap(2).rounded(7).bg(th.raised)
        .children(MODES.map(([id, glyph, label]) => {
          const on = current === id;
          return h_flex().id(`drawer-tab-${id}`).flex_1().min_w(0).h(24).px(6).gap(5).items_center().justify_center().rounded(5).cursor_pointer()
            .bg(on ? th.background : th.raised)
            .text_color(on ? th.foreground : th.dim)
            .when(on, (el) => el.shadow_sm())
            .hover((s) => s.text_color(th.foreground))
            .on_click((_e, cx) => { this.select(id); cx.notify(); })
            .child(icon(glyph, 12).flex_none())
            .child(div().truncate().text_size(11.5).child(t(label)));
        })))
      .child(div().id("drawer-close").size(24).flex_none().flex().items_center().justify_center().rounded(5).cursor_pointer()
        .text_color(th.dim).hover((s) => s.bg(th.hover).text_color(th.foreground)).tooltip(t("close"))
        .on_click(() => run("layout.hide", { id: "drawer" }))
        .child(icon("x", 13)));
  }
}
