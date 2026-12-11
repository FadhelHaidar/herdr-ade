// The hover card beside a worktree row: its live ports and its note, drawn like Herdr's
// menus. Opened by spaces.js as a window overlay with props
// { view: "card", space, folder, machine }.
import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { props, theme, shared, setShared, closeOverlay, settings, spaces } from "herdr";
import { TEXT, SIZE, RADIUS } from "./ui.js";
import { noteOf, openNote } from "./notes.js";

export const HOVER_KEY = "better-sidebar.hover";

const stop = (_e, cx) => cx.stop_propagation();

export class Card {
  init() {}

  // Leaving the card closes it unless the pointer went back to its row.
  dismissCard() {
    const p = props();
    const h = shared(HOVER_KEY) ?? {};
    setShared(HOVER_KEY, { ...h, card: false, closed: p?.overlay });
    if (p?.overlay) closeOverlay(p.overlay);
  }

  hover(hovered, cx) {
    const p = props();
    setShared(HOVER_KEY, { ...(shared(HOVER_KEY) ?? {}), card: hovered });
    if (!hovered) cx.timer.after(250, () => {
      const h = shared(HOVER_KEY) ?? {};
      if (!h.card && h.row !== p.space) this.dismissCard();
    });
  }

  label(t, text) {
    return div().px(8).pt(6).pb(3).text_size(TEXT.caption).font_medium().text_color(t.dim).child(text);
  }

  divider(t) {
    return div().h(1).mx(3).my(4).flex_none().bg(t.border);
  }

  // The note's lines; a click edits it.
  note(t, space, text) {
    return v_flex().id("card-note").px(8).py(5).gap(1).rounded(RADIUS.row).cursor_pointer().tooltip("Edit note")
      .text_size(TEXT.small).text_color(t.foreground).hover((s) => s.bg(t.selected)).on_mouse_down("left", stop)
      .on_click((_e, cx) => { cx.stop_propagation(); this.dismissCard(); openNote(space); })
      .children(text.split("\n").map((line) => div().child(line || " ")));
  }

  port(t, port, mono) {
    // live-ports marks a port on another machine's localhost reachable: false; this computer can't open it.
    const url = port.reachable === false ? null : `http://${port.address}`;
    const where = port.machine ?? "local";
    return h_flex().id(`card-port-${where}-${port.pid}-${port.port}`).h(SIZE.row).flex_none().px(8).gap(9).items_center()
      .rounded(RADIUS.row).tooltip(url ? `Open ${url} · PID ${port.pid}` : `PID ${port.pid} on ${port.machine}`)
      .when(Boolean(url), (el) => el.cursor_pointer().hover((s) => s.bg(t.selected))
        .on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation(); cx.open_url(url); }))
      .child(div().size(6).flex_none().rounded(4).bg(t.working))
      .child(div().w(44).flex_none().font_family(mono).text_size(TEXT.small).font_medium().text_color(t.foreground).child(String(port.port)))
      .child(div().flex_none().text_size(TEXT.small).text_color(t.muted).child(port.name))
      .child(div().flex_1().min_w(0).truncate().text_size(TEXT.caption).text_color(t.dim).child(url || !port.machine ? port.address : `${port.address} on ${port.machine}`));
  }

  render() {
    const p = props(), t = theme();
    const ports = shared("live-ports")?.bySpace?.[p.space] ?? [];
    const mono = settings().font_family ?? "JetBrains Mono";
    const sections = [];
    const space = spaces().find((s) => s.id === p.space), note = noteOf(space);
    if (note) sections.push([this.label(t, "Note"), this.note(t, space, note)]);
    if (ports.length) sections.push([this.label(t, `Live ports · ${ports.length}`), ...ports.map((port) => this.port(t, port, mono))]);
    return v_flex().id("space-card").w_full().p(5).gap(1).bg(t.popover).text_color(t.foreground)
      .on_hover((hovered, cx) => this.hover(hovered, cx))
      .children(sections.flatMap((rows, n) => (n ? [this.divider(t), ...rows] : rows)));
  }
}
