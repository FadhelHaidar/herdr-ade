// Right-panel toggle button and OS window controls inside the consolidated top bar.
import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { run } from "herdr";

export function findNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

export function togglePanel(root) {
  const panel = findNode(root, "panel");
  if (panel) run("layout.toggle", { id: panel.id });
}

// One icon button for both panel toggles: same hit box, icon size, radius,
// hover and accessibility, so the two sides cannot drift apart.
export function panelToggleButton(id, t, iconPath, label, onClick, active = false) {
  return div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6)
    .text_color(active ? t.foreground : t.dim).cursor_pointer()
    .accessibility_label(label).tooltip(label)
    .hover((s) => s.bg(t.hover).text_color(t.foreground))
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); })
    .child(svg(iconPath).size(16).flex_none());
}

export function renderPanelToggle(root, t, w, stop) {
  const panel = findNode(root, "panel");
  const isWin = w?.platform === "windows";
  const showWinButtons = Boolean(w?.buttons);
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

  const toggleBtn = panel
    ? panelToggleButton("panel-toggle", t, "mods/herdr-ade/icons/panel-right.svg",
        panel.hidden ? "Show panel" : "Hide panel", () => togglePanel(root), !panel.hidden)
    : null;

  return h_flex()
    .id("panel-toggle-bar")
    .h_full()
    .flex_none()
    .when(!showWinButtons, (el) => el.pr(10))
    .when(showWinButtons && !isWin, (el) => el.pr(8))
    .items_center()
    .justify_end()
    .when(Boolean(toggleBtn), (el) => el.child(toggleBtn))
    .when(showWinButtons, (el) =>
      el
        .child(div().w(1).h(14).mx(isWin ? 6 : 5).flex_none().bg(t.border))
        .child(
          h_flex()
            .h_full()
            .items_center()
            .when(!isWin, (g) => g.gap(2))
            .child(winButton("minimize", isWin ? svg("mods/ade-tabs/win-min.svg").size(16) : "−", "Minimize", () => run("window.minimize")))
            .child(winButton("maximize", isWin ? svg(`mods/ade-tabs/${w.maximized ? "win-restore" : "win-max"}.svg`).size(16) : "□", w.maximized ? "Restore" : "Maximize", () => run("window.maximize")))
            .child(winButton("close-window", isWin ? svg("mods/ade-tabs/win-close.svg").size(16) : svg("mods/herdr-ade/icons/x.svg").size(13), "Close", () => run("window.close"), true)),
        ),
    );
}
