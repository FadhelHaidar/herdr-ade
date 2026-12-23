import { View, div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { spaces, theme, run, window, keys } from "herdr";
import { PortsController } from "./ports.js";

export default class WorkspaceStatus extends View {
  init(_props, cx) {
    this.ports = new PortsController();
    this.ports.init(cx);
  }

  close() {
    this.ports?.close?.();
  }

  // The palette key as actually bound, not a hardcoded one; without a
  // binding the hint stays useful ("commands") instead of lying.
  hint() {
    const mac = window()?.platform === "macos";
    const all = keys();
    if (all === this.hintKeysRef && mac === this.hintMac && this.cachedHint !== undefined) return this.cachedHint;
    const hasMod = (raw, mod) => raw.trim().split(/\s+/).some((stroke) => {
      const parts = stroke.split("-");
      parts.pop();
      return parts.some((p) => p.toLowerCase() === mod);
    });
    const list = Array.isArray(all) ? all : [];
    let b = null;
    for (const section of ["layout:herdr-ade", "global"]) {
      const candidates = list.filter((k) => k.section === section && k.action === "app.palette" && k.keys?.trim());
      const usable = mac ? candidates : candidates.filter((k) => !hasMod(k.keys, "cmd"));
      b = usable.find((k) => hasMod(k.keys, mac ? "cmd" : "ctrl") || hasMod(k.keys, "secondary")) ?? usable[0] ?? null;
      if (b) break;
    }
    const raw = b?.keys?.trim() ?? "";
    if (raw === this.hintRaw && mac === this.hintMac && this.cachedHint !== undefined) {
      this.hintKeysRef = all;
      return this.cachedHint;
    }
    const names = mac ? { ctrl: "⌃", alt: "⌥", shift: "⇧", cmd: "⌘", fn: "fn" } : { ctrl: "Ctrl", alt: "Alt", shift: "Shift", cmd: "Super", fn: "Fn" };
    const alias = { secondary: mac ? "cmd" : "ctrl", super: "cmd", win: "cmd", option: "alt" };
    const pretty = { pageup: "PgUp", pagedown: "PgDn", escape: "Esc", enter: "Enter", return: "Enter", space: "Space" };
    const key = raw
      ? raw.split(/\s+/).map((stroke) => {
          const parts = stroke.split("-");
          let k = parts.pop();
          if (k === "") { k = "-"; parts.pop(); }
          const held = new Set(parts.map((m) => alias[m.toLowerCase()] ?? m.toLowerCase()));
          if (/^[A-Z]$/.test(k)) held.add("shift");
          const lower = k.toLowerCase();
          const label = pretty[lower] ?? (k.length === 1 ? k.toUpperCase() : k[0].toUpperCase() + lower.slice(1));
          return [...Object.keys(names).filter((m) => held.has(m)).map((m) => names[m]), label].join(mac ? "" : "+");
        }).join(" ")
      : "";
    this.hintKeysRef = all;
    this.hintMac = mac;
    this.hintRaw = raw;
    this.cachedHint = key ? `${key}  commands` : "commands";
    return this.cachedHint;
  }

  render(cx) {
    const t = theme();
    const space = spaces().find(s => s.active);
    const label = (icon, text) => h_flex().min_w(0).gap(6).items_center()
      .child(svg(`mods/herdr-ade/icons/${icon}.svg`).size(13).flex_none())
      .child(div().min_w(0).truncate().child(text));
    this.ports.syncPrograms(cx);
    return h_flex().size_full().min_w(0).items_center().bg(t.chrome).border_t(1).border_color(t.border).text_size(12).text_color(t.muted)
      .child(h_flex().flex_1().min_w(0).h_full().px(14).gap(16).items_center()
        .child(div().flex_1())
        .when(Boolean(space?.branch), el => el.child(label("branch", space.branch)))
        .child(div().id("palette").flex_none().cursor_pointer().text_color(t.dim).on_click(() => run("app.palette")).child(this.hint())))
      .child(this.ports.renderButton(t))
      .child(h_flex().w(120).flex_none().h_full().px(14).gap(16).items_center()
        .child(label(space?.machine ? "server" : "monitor", space?.machine ?? "This computer")));
  }
}
