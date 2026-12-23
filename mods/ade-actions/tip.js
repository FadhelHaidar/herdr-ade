// Adapted from t3-actions in JinJieBeWater/herdr-t3 (https://github.com/JinJieBeWater/herdr-t3), Apache-2.0; modified here.
// A hover label as T3's (its ui/tooltip.tsx): small and dark, the label with its key, and under it a dim hint if there is one.
// `.tooltip()` takes only a string, in the shell's own style, hence a HoverCard.
import { div } from "gpui-kit";
import { v_flex, HoverCard } from "gpui-base";
import { keys, window } from "herdr";

function hasMod(raw, mod) {
  return raw.trim().split(/\s+/).some(stroke => {
    const parts = stroke.split("-");
    parts.pop();
    return parts.some(p => p.toLowerCase() === mod);
  });
}

// An action's key as the new menu writes it: ⇧⌘O. Read from the bindings, so a rebound key says so.
function keyOf(action) {
  const all = keys();
  if (!Array.isArray(all)) return "";
  const mac = window()?.platform === "macos";
  let k = null;
  for (const section of ["layout:herdr-ade", "global"]) {
    const candidates = all.filter(b => b.section === section && b.action === action && b.keys?.trim());
    const usable = mac ? candidates : candidates.filter(b => !hasMod(b.keys, "cmd"));
    k = usable.find(b => hasMod(b.keys, mac ? "cmd" : "ctrl") || hasMod(b.keys, "secondary")) ?? usable[0] ?? null;
    if (k) break;
  }
  if (!k?.keys?.trim()) return "";
  const names = mac ? { ctrl: "⌃", alt: "⌥", shift: "⇧", cmd: "⌘", fn: "fn" } : { ctrl: "Ctrl", alt: "Alt", shift: "Shift", cmd: "Super", fn: "Fn" };
  const alias = { secondary: mac ? "cmd" : "ctrl", super: "cmd", win: "cmd", option: "alt" };
  const pretty = { pageup: "PgUp", pagedown: "PgDn", escape: "Esc", enter: "Enter", return: "Enter", space: "Space" };
  return k.keys.trim().split(/\s+/).map(stroke => {
    const parts = stroke.split("-");
    let key = parts.pop();
    if (key === "") { key = "-"; parts.pop(); }
    const held = new Set(parts.map(m => alias[m.toLowerCase()] ?? m.toLowerCase()));
    if (/^[A-Z]$/.test(key)) held.add("shift");
    const lower = key.toLowerCase();
    const label = pretty[lower] ?? (key.length === 1 ? key.toUpperCase() : key[0].toUpperCase() + lower.slice(1));
    return [...Object.keys(names).filter(m => held.has(m)).map(m => names[m]), label].join(mac ? "" : "+");
  }).join(" ");
}

// Above, as T3's. `below` for what has no room up there: a HoverCard doesn't flip as T3's does, it is pushed back over its trigger and closes.
export function tip(hot, t, id, label, trigger, { action, hint, below, delay = 150 } = {}) {
  const key = action ? keyOf(action) : "";
  return HoverCard.new(`tip-${id}`).anchor(below ? "top_center" : "bottom_center").open_delay(delay).close_delay(0).trigger(trigger)
    // Only while lit: a dialog opened from the button hides the pointer's leaving, and the card would stay up over it.
    .content(hot !== id ? div() : v_flex().when(below, el => el.mt(4)).when(!below, el => el.mb(4)).px(8).py(4).rounded(6).border(1).border_color(t.border).bg(t.chrome).shadow_md().text_size(12).text_color(t.foreground)
      .child(div().child(key ? `${label} (${key})` : label))
      .when(Boolean(hint), el => el.child(div().text_color(t.muted).child(hint))));
}
