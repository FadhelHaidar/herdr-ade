// Mode switcher at the top of the right panel: Files, Source Control, and Search.
import { div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { layout, run, shared, theme } from "herdr";
import { t } from "../lib/i18n.js";
import { find, icon } from "../lib/ui.js";

const MODES = [
  ["files", "folder", "files"],
  ["scm", "git-commit", "sourceControl"],
  ["search", "search", "search"],
];

export class DrawerTabs {
  init() {
    this.fallback = "scm";
  }

  active() {
    return find(layout(), "panel-body")?.active ?? this.fallback;
  }

  select(child) {
    this.fallback = child;
    run("layout.show", { id: "panel" });
    run("layout.select", { stack: "panel-body", child });
  }

  render() {
    const th = theme();
    shared("herdr-ade.locale");
    const current = this.active();
    return h_flex().id("drawer-tabs").size_full().px(4).gap(2).items_stretch().bg(th.chrome)
      .children(MODES.map(([id, glyph, label]) => {
        const on = current === id;
        return h_flex().id(`drawer-tab-${id}`).flex_1().min_w(0).px(6).py(10).gap(5).items_center().justify_center().cursor_pointer()
          .border_b(2).border_color(on ? th.foreground : "#00000000")
          .text_color(on ? th.foreground : th.dim)
          .hover((s) => s.text_color(th.foreground))
          .on_click((_e, cx) => { this.select(id); cx.notify(); })
          .child(icon(glyph, 12).flex_none())
          .child(div().truncate().text_size(11.5).child(t(label)));
      }));
  }
}
