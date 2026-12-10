// The sidebar's top strip: the Herdr mark, the picker, and the toggle that
// hides the sidebar. It replaces the stock `workspace-chrome` brand block so
// this toggle is the same control as the right panel's (same glyph size,
// stroke, hover and tooltip), and so hiding the sidebar is one command.
import { div, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { theme, run, window } from "herdr";
import { iconButton } from "../lib/ui.js";
import { radius, space, type } from "../lib/tokens.js";

export class Brand {
  render() {
    const th = theme(), w = window();
    // The macOS traffic lights sit in this strip while the window has no title bar.
    const lights = w?.platform === "macos" && !w?.fullscreen;
    return h_flex().id("brand").size_full().bg(th.chrome).pl(lights ? 76 : 14).pr(space.md).gap(space.sm).items_center().text_size(type.primary)
      .child(h_flex().flex_1().min_w(0).gap(space.lg).items_center()
        .child(image("frame/welcome/herdr.png").size(20).rounded(radius.tiny).flex_none())
        .child(div().font_semibold().text_color(th.foreground).truncate().child("Herdr")))
      .child(iconButton("brand-search", th, "search", "Search", () => run("mod.open", { name: "picker" })))
      // The strip only exists while the sidebar is shown, so its toggle always reads as on.
      .child(iconButton("brand-sidebar-toggle", th, "panel-left", "Hide sidebar", () => run("layout.toggle", { id: "sidebar" }), { active: true }));
  }
}
