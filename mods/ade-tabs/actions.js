// Adapted from t3-actions in JinJieBeWater/herdr-t3 (https://github.com/JinJieBeWater/herdr-t3), Apache-2.0; modified here.
// Renders the compact Run Actions control inside the consolidated top bar and opens the
// standalone ade-actions menu/editor overlays on demand (0 extra idle QuickJS VMs).
import { div, svg } from "gpui-kit";
import { h_flex, v_flex, HoverCard } from "gpui-base";
import { run, openOverlay, shared, setShared, home, focused, panes, spaces, settings, keys, window } from "herdr";

const OVERLAY_MOD = "ade-actions";
const KEY = "ade.actions";
const ICONS = ["play", "test", "lint", "configure", "build", "debug"];
const icon = (name) => svg(`mods/${OVERLAY_MOD}/action-${ICONS.includes(name) ? name : "play"}.svg`);

const glow = (view, id) => (on, cx) => {
  const next = on ? id : view.hot === id ? null : view.hot;
  if (next === view.hot) return;
  view.hot = next;
  cx.notify();
};
const lit = (view, t, id, color = t.dim) => (view.hot === id ? t.foreground : color);

const state = () => shared(KEY) ?? { list: [] };
const primary = ({ list, last }) => list.find((a) => a.id === last) ?? list[0];
const editor = (id) => openOverlay({ mod: OVERLAY_MOD, kind: "dialog", width: 440, height: 410, props: { actions: "edit", id } });
const underBar = (press) => press && { x: press.x - 8, y: 42 * (Number(settings()?.zoom) || 1) };

function hasMod(raw, mod) {
  return raw.trim().split(/\s+/).some((stroke) => {
    const parts = stroke.split("-");
    parts.pop();
    return parts.some((p) => p.toLowerCase() === mod);
  });
}

function keyOf(action) {
  const all = keys();
  if (!Array.isArray(all)) return "";
  const mac = window()?.platform === "macos";
  let k = null;
  for (const section of ["layout:herdr-ade", "global"]) {
    const candidates = all.filter((b) => b.section === section && b.action === action && b.keys?.trim());
    const usable = mac ? candidates : candidates.filter((b) => !hasMod(b.keys, "cmd"));
    k = usable.find((b) => hasMod(b.keys, mac ? "cmd" : "ctrl") || hasMod(b.keys, "secondary")) ?? usable[0] ?? null;
    if (k) break;
  }
  if (!k?.keys?.trim()) return "";
  const names = mac ? { ctrl: "⌃", alt: "⌥", shift: "⇧", cmd: "⌘", fn: "fn" } : { ctrl: "Ctrl", alt: "Alt", shift: "Shift", cmd: "Super", fn: "Fn" };
  const alias = { secondary: mac ? "cmd" : "ctrl", super: "cmd", win: "cmd", option: "alt" };
  const pretty = { pageup: "PgUp", pagedown: "PgDn", escape: "Esc", enter: "Enter", return: "Enter", space: "Space" };
  return k.keys.trim().split(/\s+/).map((stroke) => {
    const parts = stroke.split("-");
    let key = parts.pop();
    if (key === "") { key = "-"; parts.pop(); }
    const held = new Set(parts.map((m) => alias[m.toLowerCase()] ?? m.toLowerCase()));
    if (/^[A-Z]$/.test(key)) held.add("shift");
    const lower = key.toLowerCase();
    const label = pretty[lower] ?? (key.length === 1 ? key.toUpperCase() : key[0].toUpperCase() + lower.slice(1));
    return [...Object.keys(names).filter((m) => held.has(m)).map((m) => names[m]), label].join(mac ? "" : "+");
  }).join(" ");
}

function tip(hot, t, id, label, trigger, { action, hint, below, delay = 150 } = {}) {
  const key = action ? keyOf(action) : "";
  return HoverCard.new(`tip-${id}`).anchor(below ? "top_center" : "bottom_center").open_delay(delay).close_delay(0).trigger(trigger)
    .content(hot !== id ? div() : v_flex().when(below, (el) => el.mt(4)).when(!below, (el) => el.mb(4)).px(8).py(4).rounded(6).border(1).border_color(t.border).bg(t.chrome).shadow_md().text_size(12).text_color(t.foreground)
      .child(div().child(key ? `${label} (${key})` : label))
      .when(Boolean(hint), (el) => el.child(div().text_color(t.muted).child(hint))));
}

// Where the action runs. A copy of open-vscode's `folderOf`, which a mod cannot import:
// a file tab's pane is a mod pane with no folder and `f.cwd` is not a terminal's there.
function folderOf(f, space, all) {
  const pane = f?.pane ? all.find((p) => p.pane === f.pane) : null;
  const tabs = new Set((space?.tabs ?? []).map((t) => t.id));
  return pane?.cwd
    || (f?.terminal ? f.cwd : null)
    || all.find((p) => p.tab === f?.tab && p.cwd)?.cwd
    || all.find((p) => tabs.has(p.tab) && p.cwd)?.cwd
    || space?.folder
    || "";
}

export function runAction(a) {
  const s = state();
  if (s.last !== a.id) setShared(KEY, { ...s, last: a.id });
  const f = focused();
  const sp = spaces().find((x) => x.id === f?.space) ?? spaces().find((x) => x.active);
  const local = !sp?.machine;
  const cwd = a.cwd && local && (a.cwd === "~" || a.cwd.startsWith("~/") || a.cwd.startsWith("~\\"))
    ? home() + a.cwd.slice(1)
    : a.cwd;
  const folder = cwd || folderOf(f, sp, panes());
  const argv = local && window()?.platform === "windows"
    ? ["powershell.exe", "-NoProfile", "-Command", a.command]
    : ["sh", "-c", a.command];
  run("terminal.open", { argv, name: a.name, place: a.place ?? "tab", ...(folder ? { folder } : {}) });
}

export function deleteAction(id) {
  const s = state();
  setShared(KEY, { ...s, list: s.list.filter((x) => x.id !== id) });
}

export function renderActionsControl(view, t, stop) {
  const s = state(), main = primary(s);
  const box = (id) => h_flex().id(id).h(24).flex_none().items_center().rounded(6).border(1).border_color(t.border).text_size(12).on_mouse_down("left", stop);
  if (!main) {
    return tip(view.hot, t, "action-add", "Add action",
      box("action-add").px(8).gap(8).text_color(lit(view, t, "action-add")).cursor_pointer().hover((st) => st.bg(t.hover)).on_hover(glow(view, "action-add"))
        .role("button").accessibility_label("Add action").on_click((_e, cx) => { view.hot = null; editor(null); cx.notify(); })
        .child(icon("play").size(14)).child("Add action"),
      { below: true });
  }
  return box("actions").text_color(t.dim)
    .child(tip(view.hot, t, "action-run", `Run ${main.name}`,
      h_flex().id("action-run").h(22).px(8).gap(8).items_center().rounded_l(6).text_color(lit(view, t, "action-run")).cursor_pointer().hover((st) => st.bg(t.hover)).on_hover(glow(view, "action-run"))
        .role("button").accessibility_label(`Run ${main.name}`).on_click(() => runAction(main))
        .child(icon(main.icon).size(14)).child(div().max_w(140).truncate().child(main.name)),
      { below: true }))
    .child(div().w(1).h(14).flex_none().bg(t.border))
    .child(tip(view.hot, t, "action-more", "Actions",
      div().id("action-more").h(22).px(5).flex().items_center().rounded_r(6).text_color(lit(view, t, "action-more")).cursor_pointer().hover((st) => st.bg(t.hover)).on_hover(glow(view, "action-more"))
        .role("button").accessibility_label("Actions").on_click((_e, cx) => {
          view.hot = null;
          const press = view.actionPress;
          view.actionPress = null;
          openOverlay({ mod: OVERLAY_MOD, kind: "popup", at: underBar(press), width: 280, height: Math.min(420, 61 + s.list.length * 32), props: { actions: "menu" } });
          cx.notify();
        })
        .on_mouse_down("left", (e, cx) => { view.actionPress = e.position; stop(e, cx); })
        .child(svg("mods/herdr-ade/icons/chevron-down.svg").size(14)),
      { below: true }));
}
