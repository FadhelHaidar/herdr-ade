// The button that hides and shows the right panel, in its own small block at the
// far right of the tab bar, plus OS window controls when the runtime requests them
// (Windows / Linux CSD; macOS uses system traffic lights on the top-left).
import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { theme, run, props, layout, window, nextCommand, checking } from "herdr";
import { findNode } from "./find-node.js";
import { IconButton } from "./ui.js";
import { stepSpace, stepAgent } from "./space-nav.js";

export class PanelToggle {
  init(_props, cx) {
    this.fitted = null;
    if (cx.spawn && !checking()) cx.spawn(async () => {
      // This copy beside the tab bar stays shown, so it takes the space keys even with the sidebar hidden.
      for (;;) {
        const c = await nextCommand();
        if (c === "toggle-panel") this.toggle();
        else if (c === "next-space") stepSpace(1);
        else if (c === "prev-space") stepSpace(-1);
        else if (c === "next-agent") stepAgent(1);
        else if (c === "prev-agent") stepAgent(-1);
      }
    });
  }

  panel() {
    return findNode(layout(), props()?.target ?? "panel");
  }

  // Hide the container, not its active child, so reopening keeps the selection.
  toggle() {
    const panel = this.panel();
    if (panel) run("layout.toggle", { id: panel.id });
  }

  fit(px) {
    const id = props()?.block ?? "panel-toggle";
    if (!id || this.fitted === px) return;
    this.fitted = px;
    const node = findNode(layout(), id);
    if (node && node.size?.px !== px) run("layout.resize", { id, px });
  }

  render() {
    const t = theme();
    const w = window();
    const panel = this.panel();
    const isWin = w?.platform === "windows";
    const showWinButtons = Boolean(w?.buttons);
    this.fit(showWinButtons ? (isWin ? 182 : 132) : 36);

    const stop = (_e, cx) => cx.stop_propagation();
    const winButton = (id, label, tip, action, danger = false) =>
      div()
        .id(id)
        .when(isWin, (el) => el.w(46).h_full())
        .when(!isWin, (el) => el.size(26).rounded(6))
        .flex_none()
        .flex()
        .items_center()
        .justify_center()
        .text_color(t.dim)
        .hover((s) => (danger ? s.bg("#c42b1c").text_color("#ffffff") : s.bg(t.hover).text_color(t.foreground)))
        .tooltip(tip)
        .on_mouse_down("left", stop)
        .on_click((_e, cx) => { cx.stop_propagation(); action(); })
        .child(label);

    return h_flex()
      .id("panel-toggle-bar")
      .size_full()
      .when(!showWinButtons, (el) => el.pr(10))
      .when(showWinButtons && !isWin, (el) => el.pr(8))
      .items_center()
      .justify_end()
      .bg(t.chrome)
      .border_b(1)
      .border_color(t.border)
      .when(Boolean(panel), (el) =>
        el.child(
          IconButton({
            id: "panel-toggle",
            icon: "panel-right",
            label: panel.hidden ? "Show panel" : "Hide panel",
            iconSize: 16,
            muted: panel.hidden,
            onClick: () => this.toggle(),
          }).on_mouse_down("left", stop),
        ),
      )
      .when(showWinButtons, (el) =>
        el
          .child(div().w(1).h(14).mx(isWin ? 6 : 5).flex_none().bg(t.border))
          .child(
            h_flex()
              .h_full()
              .items_center()
              .when(!isWin, (g) => g.gap(2))
              .child(winButton("minimize", isWin ? svg("mods/my-tabs/win-min.svg").size(16) : "−", "Minimize", () => run("window.minimize")))
              .child(winButton("maximize", isWin ? svg(`mods/my-tabs/${w.maximized ? "win-restore" : "win-max"}.svg`).size(16) : "□", w.maximized ? "Restore" : "Maximize", () => run("window.maximize")))
              .child(winButton("close-window", isWin ? svg("mods/my-tabs/win-close.svg").size(16) : svg("mods/pane/close.svg").size(13), "Close", () => run("window.close"), true)),
          ),
      );
  }
}
