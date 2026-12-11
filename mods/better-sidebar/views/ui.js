// The design kit: Herdr's own conventions, measured from its shipped mods, as
// tokens and small components. UI only: values in, callbacks out, no Git or
// Herdr commands. Components return ordinary elements, so callers can chain.
import { div, svg } from "gpui-kit";
import { theme } from "herdr";

// Plain px: Herdr scales a mod's sizes by zoom itself. The numbers are
// herdr-ade's type and radius steps (lib/tokens.js), copied by hand because a
// mod may not import from another mod's folder.
export const TEXT = {
  badge: 11,
  avatar: 11,
  caption: 11,
  label: 12,
  small: 12,
  menu: 13,
  body: 13,
};
export const RADIUS = { small: 4, control: 6, row: 6, card: 8 };
export const SIZE = { group: 30, menu: 31, row: 28, icon: 26, iconSmall: 20 };

// Apply a 2-hex-digit alpha channel to any #rgb / #rrggbb / #rrggbbaa color.
export function withAlpha(color, alpha) {
  if (typeof color !== "string" || !color.startsWith("#")) return color;
  if (color.length === 4) {
    const [, r, g, b] = color;
    return `#${r}${r}${g}${g}${b}${b}${alpha}`;
  }
  return `${color.slice(0, 7)}${alpha}`;
}

// Orca-style elevated card surface: unified rounded fill with a crisp subtle 1px outline
// on active and hover states (transparent border when idle so layout never shifts).
export function cardSurface(el, t, active = false) {
  const activeBorder = withAlpha(t.foreground, "24");
  const hoverBorder = withAlpha(t.foreground, "33");
  return el
    .rounded(RADIUS.card)
    .border_1()
    .border_color(active ? activeBorder : "#00000000")
    .when(active, (x) => x.bg(t.selected).hover((s) => s.border_color(hoverBorder)))
    .when(!active, (x) => x.hover((s) => s.bg(t.hover).border_color(hoverBorder)));
}

export const Icon = (name, size = 14) =>
  svg(`mods/better-sidebar/icons/${name}.svg`).size(size).flex_none();

export function Badge(text) {
  const t = theme();
  return div()
    .flex_none()
    .px(5)
    .py(1)
    .rounded(RADIUS.small)
    .border_1()
    .border_color(t.border)
    .text_size(TEXT.badge)
    .text_color(t.muted)
    .child(String(text));
}

export function IconButton({ id, icon, label, onClick, iconSize = 15, muted = false }) {
  const t = theme();
  return div()
    .id(id)
    .size(SIZE.icon)
    .flex_none()
    .flex()
    .items_center()
    .justify_center()
    .rounded(RADIUS.control)
    .text_color(muted ? t.dim : t.foreground)
    .cursor_pointer()
    .accessibility_label(label)
    .tooltip(label)
    .hover((s) => s.bg(t.hover).text_color(t.foreground))
    .when(Boolean(onClick), (el) =>
      el.on_click((_e, cx) => {
        cx.stop_propagation();
        onClick(cx);
      }),
    )
    .child(Icon(icon, iconSize));
}
