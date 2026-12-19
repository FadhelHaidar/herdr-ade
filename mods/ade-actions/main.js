// Adapted from t3-actions in JinJieBeWater/herdr-t3 (https://github.com/JinJieBeWater/herdr-t3), Apache-2.0; modified here.
// Actions popup menu and editor dialog (the bar button lives in `ade-tabs/actions.js`).
import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex, InputState, Input, Scrollbar } from "gpui-base";
import { theme, run, openOverlay, closeOverlay, props, shared, setShared, home, focused, panes, spaces, window } from "herdr";
import { tip } from "./tip.js";

const MOD = "ade-actions";
const KEY = "ade.actions";
const ICONS = ["play", "test", "lint", "configure", "build", "debug"];
const PLACES = [["tab", "Tab"], ["right", "Right"], ["down", "Down"]];
const icon = (name) => svg(`mods/${MOD}/action-${ICONS.includes(name) ? name : "play"}.svg`);

// A button's icon and text brighten together: a hover style reaches the text but not the svg, so it's state, as in the inbox.
const glow = (view, id) => (on, cx) => {
  const next = on ? id : view.hot === id ? null : view.hot;
  if (next === view.hot) return;
  view.hot = next;
  cx.notify();
};
const lit = (view, t, id, color = t.dim) => (view.hot === id ? t.foreground : color);

// { list: [{ id, name, command, icon, place, cwd }], last: id }
const state = () => shared(KEY) ?? { list: [] };
const editor = (id) => openOverlay({ mod: MOD, kind: "dialog", width: 440, height: 410, props: { actions: "edit", id } });

// Where the action runs. A copy of open-vscode's `folderOf`, which a mod cannot import:
// a file tab's pane is a mod pane with no folder and `f.cwd` is not a terminal's there.
function folderOf(f, space, all) {
  const pane = f?.pane ? all.find(p => p.pane === f.pane) : null;
  const tabs = new Set((space?.tabs ?? []).map(t => t.id));
  return pane?.cwd
    || (f?.terminal ? f.cwd : null)
    || all.find(p => p.tab === f?.tab && p.cwd)?.cwd
    || all.find(p => tabs.has(p.tab) && p.cwd)?.cwd
    || space?.folder
    || "";
}

function runAction(a) {
  const s = state();
  if (s.last !== a.id) setShared(KEY, { ...s, last: a.id });
  // A mod pane (a review beside its agent) has no folder: use a terminal's in the same tab, else the space's.
  const f = focused();
  const sp = spaces().find(x => x.id === f?.space) ?? spaces().find(x => x.active);
  const local = !sp?.machine;
  const cwd = a.cwd && local && (a.cwd === "~" || a.cwd.startsWith("~/") || a.cwd.startsWith("~\\"))
    ? home() + a.cwd.slice(1)
    : a.cwd;
  const folder = cwd || folderOf(f, sp, panes());
  // On local Windows, use PowerShell instead of sh -c; on Unix / WSL / SSH, use sh -c.
  const argv = local && window()?.platform === "windows"
    ? ["powershell.exe", "-NoProfile", "-Command", a.command]
    : ["sh", "-c", a.command];
  run("terminal.open", { argv, name: a.name, place: a.place ?? "tab", ...(folder ? { folder } : {}) });
}

// The menu takes the keyboard, as the shipped menu does.
function initMenu(view, cx) {
  view.at = 0;
  view.keys = cx.focus_handle();
  view.keys.focus();
}

function menu(view) {
  const t = theme(), { list } = state(), done = () => { const id = props()?.overlay; if (id) closeOverlay(id); };
  const picks = [...list.map(a => () => runAction(a)), () => editor(null)];
  if (view.at >= picks.length) view.at = Math.max(0, picks.length - 1);
  const row = (id, at, i, label) => h_flex().id(id).h(32).px(8).gap(8).rounded(6).items_center().flex_none().cursor_pointer()
    .text_color(t.foreground).when(view.at === at, el => el.bg(t.selected))
    .role("button").accessibility_label(label)
    .on_hover((on, cx) => { if (on && view.at !== at) { view.at = at; cx.notify(); } })
    .on_click(() => { done(); picks[at](); })
    .child(i).child(div().flex_1().min_w(0).truncate().child(label));
  const listH = Math.min(352, list.length * 32);
  return v_flex().id("actions-menu").w_full().min_h(0).p(6).bg(t.popover).text_size(12)
    .track_focus(view.keys).on_key_down((e, cx) => {
      if (e.key === "down") view.at = (view.at + 1) % picks.length;
      else if (e.key === "up") view.at = (view.at + picks.length - 1) % picks.length;
      else if (e.key === "enter") { const idx = Math.min(view.at, picks.length - 1); done(); picks[idx]?.(); }
      else if (e.key === "escape") done();
      else return;
      cx.stop_propagation();
      cx.notify();
    })
    .when(listH > 0, el => el.child(div().h(listH).flex_none().min_w(0).relative()
      .child(v_flex().id("actions-list").absolute().inset_0().overflow_y_scroll().children(list.map((a, at) =>
        row(`action-${a.id}`, at, icon(a.icon).size(14).text_color(t.muted), a.name)
          .child(tip(view.hot, t, `edit-${a.id}`, `Edit ${a.name}`, div().id(`edit-${a.id}`).size(20).flex_none().flex().items_center().justify_center().rounded(4).text_color(lit(view, t, `edit-${a.id}`)).cursor_pointer()
            .hover(s => s.bg(t.selected)).on_hover(glow(view, `edit-${a.id}`)).role("button").accessibility_label(`Edit ${a.name}`)
            .on_click((_e, cx) => { cx.stop_propagation(); done(); editor(a.id); })
            .child(svg("mods/herdr-ade/icons/settings.svg").size(14)), { below: true })))))
      .child(Scrollbar.vertical("actions-list").absolute().inset_0())))
    .child(div().h(1).mx(6).my(4).flex_none().bg(t.border))
    .child(row("action-new", list.length, svg("mods/herdr-ade/icons/plus.svg").size(14).text_color(t.muted), "Add action"));
}

// The editor dialog: this copy's own inputs, made once in init.
function initEditor(view) {
  const a = state().list.find(x => x.id === props()?.id);
  view.action = a;
  view.icon = a?.icon ?? "play";
  view.place = a?.place ?? "tab";
  view.inputs = [["name", "Dev"], ["command", "bun run dev"], ["cwd", "Focused terminal's folder"]].map(([k, placeholder]) => {
    const input = InputState.new({ placeholder, value: a?.[k] ?? "" });
    input.on("change", (_e, cx) => cx.notify());
    input.on("submit", () => saveEditor(view));
    return [k, input];
  });
  view.inputs[0][1].focus();
}

function saveEditor(view) {
  const v = Object.fromEntries(view.inputs.map(([k, input]) => [k, input.value().trim()]));
  if (!v.name || !v.command) return;
  const s = state(), id = view.action?.id ?? Date.now().toString(36);
  const next = { id, name: v.name, command: v.command, icon: view.icon, place: view.place, ...(v.cwd ? { cwd: v.cwd } : {}) };
  setShared(KEY, { ...s, list: view.action ? s.list.map(x => x.id === id ? next : x) : [...s.list, next] });
  const overlay = props()?.overlay;
  if (overlay) closeOverlay(overlay);
}

function editorView(view) {
  const t = theme(), done = () => { const id = props()?.overlay; if (id) closeOverlay(id); };
  const [name, command] = view.inputs.map(([, input]) => input.value().trim());
  const ok = Boolean(name && command);
  const label = (text) => div().text_size(12).text_color(t.muted).child(text);
  const field = ([k, input]) => v_flex().gap(6).child(label({ name: "Name", command: "Command", cwd: "Folder (optional)" }[k]))
    .child(h_flex().h(32).px(10).rounded(6).border(1).border_color(t.border).bg(t.input).items_center()
      .child(Input.new(input).flex_1().h_full().text_size(13).text_color(t.foreground)));
  const choice = (id, on, pick, name, child) => h_flex().id(id).h(28).px(8).gap(6).rounded(6).items_center().justify_center().cursor_pointer()
    .bg(on ? t.selected : t.input).text_color(lit(view, t, id, on ? t.foreground : t.dim)).on_hover(glow(view, id))
    .role("button").accessibility_label(name)
    .on_click((_e, cx) => { pick(); cx.notify(); }).child(child);
  // Buttons, title and padding as the shipped confirm dialog's, which Delete opens.
  const button = (id, text, primary, act) => {
    const on = primary && ok;
    return h_flex().id(id).h(32).px(14).items_center().rounded(8).border_1().border_color(on ? t.solid : t.input).text_size(12)
      .bg(on ? t.solid : t.raised).text_color(on ? t.solid_foreground : primary ? t.dim : t.foreground)
      .cursor_pointer().hover(s => s.opacity(0.88)).role("button").accessibility_label(text).on_click(act).child(text);
  };
  return v_flex().id("action-editor").size_full().p(18).gap(14).bg(t.popover).text_size(13)
    .child(h_flex().items_center()
      .child(div().flex_1().text_size(15).font_semibold().text_color(t.foreground).child(view.action ? "Edit action" : "Add action"))
      .child(div().text_size(11).text_color(t.dim).child("Esc")))
    .children(view.inputs.map(field))
    .child(h_flex().gap(16)
      .child(v_flex().gap(6).child(label("Icon")).child(h_flex().gap(4).children(ICONS.map(i =>
        choice(`icon-${i}`, view.icon === i, () => { view.icon = i; }, `Icon: ${i}`, icon(i).size(14)).w(28).px(0)))))
      .child(v_flex().gap(6).child(label("Run in")).child(h_flex().gap(4).children(PLACES.map(([p, text]) =>
        choice(`place-${p}`, view.place === p, () => { view.place = p; }, `Run in: ${text}`, text).text_size(12))))))
    .child(h_flex().mt_auto().gap(8).items_center()
      .when(Boolean(view.action), el => el.child(h_flex().id("action-delete").h(32).px(8).items_center().rounded(8).text_size(12).text_color(t.blocked)
        .cursor_pointer().hover(s => s.bg(t.selected)).role("button").accessibility_label("Delete action").on_click(() => {
          done();
          openOverlay({ mod: "confirm", kind: "dialog", width: 400, height: 170, props: {
            title: `Delete ${view.action.name}?`,
            detail: "This removes the action and can't be undone.",
            command: { name: `ade-tabs.delete-action:${view.action.id}` },
          } });
        }).child("Delete")))
      .child(div().flex_1())
      .child(button("action-cancel", "Cancel", false, done))
      .child(button("action-save", "Save", true, () => saveEditor(view))));
}

export default class Actions extends View {
  init(_props, cx) {
    const overlay = props()?.actions;
    if (overlay === "edit") initEditor(this);
    if (overlay === "menu") initMenu(this, cx);
  }

  close() {
    this.keys?.release?.();
    this.keys = null;
    for (const [, input] of this.inputs ?? []) input?.release?.();
    this.inputs = null;
  }

  render() {
    return props()?.actions === "edit" ? editorView(this) : menu(this);
  }
}
