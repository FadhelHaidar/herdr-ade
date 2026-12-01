import { View, div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { spaces, theme, run, window, keys, props } from "herdr";

export default class WorkspaceStatus extends View {
  init() {}

  // The palette key as actually bound, not a hardcoded one; without a
  // binding the hint stays useful ("commands") instead of lying.
  hint(t) {
    const mac = window()?.platform === "macos";
    const mod = { cmd: mac ? "⌘" : "Ctrl+", secondary: mac ? "⌘" : "Ctrl+", super: mac ? "⌘" : "Win+", win: "Win+", ctrl: mac ? "⌃" : "Ctrl+", shift: mac ? "⇧" : "Shift+", alt: mac ? "⌥" : "Alt+", option: mac ? "⌥" : "Alt+" };
    const b = keys().find((k) => k.section === "global" && k.action === "app.palette");
    const parts = b && b.keys.endsWith("--") ? [...b.keys.slice(0, -2).split("-"), "-"] : b?.keys.split("-");
    const key = parts && parts.map((p) => mod[p.toLowerCase()] ?? p.toUpperCase()).join("");
    return key ? `${key}  commands` : "commands";
  }

  render() {
    const t = theme();
    const space = spaces().find(s => s.active);
    const label = (icon, text) => h_flex().min_w(0).gap(6).items_center()
      .child(svg(`mods/workspace-chrome/${icon}.svg`).size(13).flex_none())
      .child(div().min_w(0).truncate().child(text));
    // part "machine": the machine only (right end); "commands": branch and palette hint
    const part = props()?.part;
    return h_flex().size_full().min_w(0).px(14).gap(16).items_center().bg(t.chrome).border_t(1).border_color(t.border).text_size(11.8).text_color(t.muted)
      .when(part !== "commands", el => el.child(label(space?.machine ? "server" : "monitor", space?.machine ?? "This computer")))
      .when(part !== "machine", el => el
        .child(div().flex_1())
        .when(Boolean(space?.branch), el => el.child(label("branch", space.branch)))
        .child(div().id("palette").flex_none().cursor_pointer().text_color(t.dim).on_click(() => run("app.palette")).child(this.hint(t))));
  }
}
