// Mode switcher at the top of the right panel: Files, Source Control, and Search.
import { div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { layout, run, shared, theme } from "herdr";
import { t } from "../lib/i18n.js";
import { find, icon } from "../lib/ui.js";
import { iconSize, space, type } from "../lib/tokens.js";

const MODES = [
  ["files", "folder", "files"],
  ["scm", "git-commit", "sourceControl"],
  ["search", "search", "search"],
];

export class DrawerTabs {
  init(p = {}) {
    this.fallback = "scm";
    this.getActive = p?.activeTab ?? null;
    this.onSelect = p?.onSelect ?? null;
    // The mouse-down select below fires first; the click handler replays it
    // for keyboard activation, so a press that already selected skips it.
    this.lastPointerSelect = null;
  }

  // The panel squeezes to 220 px in the layout; below ~250 there is no room for
  // a label beside three icons, so the icons stay and the name moves to a tooltip.
  narrow() {
    const px = find(layout(), "panel")?.size?.px;
    return Number.isFinite(px) && px < 250;
  }

  active() {
    if (this.getActive) return this.getActive();
    return find(layout(), "panel-body")?.active ?? this.fallback;
  }

  select(child, cx) {
    this.fallback = child;
    if (this.onSelect) {
      this.onSelect(child, cx);
      return;
    }
    run("layout.show", { id: "panel" });
    run("layout.select", { stack: "panel-body", child });
  }

  render() {
    const th = theme();
    shared("herdr-ade.locale");
    const current = this.active(), narrow = this.narrow();
    // Cells sit flush: the strip has no padding or gap, so a tab's hover fill
    // reaches the strip edges instead of leaving a frame of chrome around it.
    return h_flex().id("drawer-tabs").size_full().items_stretch().bg(th.chrome)
      .children(MODES.map(([id, glyph, label]) => {
        const on = current === id;
        return h_flex().id(`drawer-tab-${id}`).flex_1().min_w(0).px(space.md).py(space.lg).gap(space.sm).items_center().justify_center().cursor_pointer()
          .border_b(2).border_color(on ? th.accent : "#00000000")
          .text_color(on ? th.foreground : th.dim)
          .hover((s) => s.bg(th.hover).text_color(th.foreground))
          // Switch on press, like keyboard shortcuts do: on_click waits for
          // the release, which adds a whole press duration of lag.
          .on_mouse_down("left", (_e, cx) => {
            this.select(id, cx);
            this.lastPointerSelect = { id, at: Date.now() };
            cx.notify();
          })
          .on_click((_e, cx) => {
            const recent = this.lastPointerSelect;
            // A mouse press already selected above; this replays it for
            // keyboard activation, which counts as a click with no press.
            if (recent && recent.id === id && Date.now() - recent.at < 750) return;
            this.select(id, cx);
            cx.notify();
          })
          .child(icon(glyph, iconSize.inline).flex_none())
          .when(!narrow, (el) => el.child(div().truncate().text_size(type.body).child(t(label))))
          .tooltip(t(label));
      }));
  }
}
