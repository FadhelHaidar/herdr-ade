// Adapted from t3-actions in JinJieBeWater/herdr-t3 (https://github.com/JinJieBeWater/herdr-t3), Apache-2.0; modified here.
// A hover label as T3's (its ui/tooltip.tsx): small and dark.
// `.tooltip()` takes only a string, in the shell's own style, hence a HoverCard.
import { div } from "gpui-kit";
import { v_flex, HoverCard } from "gpui-base";

// Above, as T3's. `below` for what has no room up there: a HoverCard doesn't flip as T3's does, it is pushed back over its trigger and closes.
export function tip(hot, t, id, label, trigger, { below } = {}) {
  return HoverCard.new(`tip-${id}`).anchor(below ? "top_center" : "bottom_center").open_delay(150).close_delay(0).trigger(trigger)
    // Only while lit: a dialog opened from the button hides the pointer's leaving, and the card would stay up over it.
    .content(hot !== id ? div() : v_flex().when(below, el => el.mt(4)).when(!below, el => el.mb(4)).px(8).py(4).rounded(6).border(1).border_color(t.border).bg(t.chrome).shadow_md().text_size(12).text_color(t.foreground)
      .child(div().child(label)));
}
