// Live ports popup overlay (opened by the status bar button in `ade-status`).
import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex, Scrollbar } from "gpui-base";
import { spaces, theme, run, props, exec, shared, setShared, settings, closeOverlay } from "herdr";

const SHARED_KEY = "ade.ports";
// The open popup's overlay id, so the button closes it instead of opening a second copy.
const OPEN_KEY = "ade.ports.popup";
const SIZE = { head: 40, group: 34, row: 54, empty: 44, max: 440 };
const icon = (name, size = 13) => svg(`mods/ade-ports/${name}.svg`).size(size).flex_none();
const mono = () => settings().font_family ?? "JetBrains Mono";
const data = () => shared(SHARED_KEY) ?? { bySpace: {}, external: [] };
const groupsOf = (d) => spaces().filter((s) => d.bySpace[s.id]?.length).map((s) => ({ space: s, ports: d.bySpace[s.id] }));
// null when the port can't be opened from this computer (a loopback port on another machine).
const portUrl = (p) => (p.reachable === false ? null : `http://${p.address}`);

function popupHeight(d) {
  const groups = groupsOf(d);
  const body = groups.length
    ? groups.reduce((h, g) => h + SIZE.group + g.ports.length * SIZE.row, 0)
    : SIZE.empty;
  // Leave room for expanding external processes so the list isn't 0px tall when workspaces have no ports.
  const extRoom = d.external.length ? SIZE.group + Math.min(3, d.external.length) * SIZE.row : 0;
  return SIZE.head + Math.min(SIZE.max, body + extRoom);
}

export default class LivePorts extends View {
  init() {
    this.showExternal = false;
  }

  // The host closed the popup (Esc, a press beside it, a picked space): the button forgets it.
  close() {
    setShared(OPEN_KEY, { closedAt: Date.now() });
  }

  render() {
    const t = theme();
    const d = data();
    const groups = groupsOf(d);
    const count = groups.reduce((n, g) => n + g.ports.length, 0);
    // A popup overlay sizes to its content (max_h), so give the root an explicit height
    // matching `open()`'s placement instead of size_full(), or the absolute scroll list collapses to 0px.
    const height = props()?.height ?? popupHeight(d);
    return v_flex().w_full().h(height).min_h(0).bg(t.popover).text_color(t.foreground).text_size(13)
      .child(h_flex().h(SIZE.head).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
        .child(icon("plug", 14).text_color(t.muted))
        .child(div().font_medium().child("Ports"))
        .child(div().flex_1())
        .child(div().text_size(12).text_color(t.muted).child(`${count} workspace · ${d.external.length} external`)))
      .child(div().flex_1().min_w(0).min_h(0).relative()
        .child(v_flex().id("ports-list").absolute().inset_0().overflow_y_scroll()
          .when(!groups.length, (el) => el.child(div().h(SIZE.empty).flex_none().px(14).flex().items_center().text_size(12).text_color(t.dim).child("No ports listening in your worktrees.")))
          .children(groups.flatMap((g) => [this.groupHeader(g, t), ...g.ports.map((p) => this.portRow(p, t))]))
          .when(d.external.length > 0, (el) => el
            .child(this.externalHeader(d.external.length, t))
            .when(this.showExternal, (el) => el.children(d.external.map((p) => this.portRow(p, t))))))
        .child(Scrollbar.vertical("ports-list").absolute().inset_0()));
  }

  groupHeader({ space, ports }, t) {
    return h_flex().id(`group-${space.id}`).h(SIZE.group).flex_none().px(14).gap(8).items_center().bg(t.raised)
      .border_b(1).border_color(t.border).cursor_pointer().hover((s) => s.bg(t.selected))
      .tooltip("Go to this space")
      .on_click(() => { run("space.select", { id: space.id }); closeOverlay(props().overlay); })
      .child(div().flex_1().min_w(0).truncate().child(space.name))
      .child(icon("folder").text_color(t.muted))
      .child(div().text_size(12).text_color(t.muted).child(String(ports.length)));
  }

  externalHeader(n, t) {
    return h_flex().id("group-external").h(SIZE.group).flex_none().px(14).gap(8).items_center().bg(t.raised)
      .border_b(1).border_color(t.border).text_color(t.muted).cursor_pointer().hover((s) => s.bg(t.selected))
      .on_click((_e, cx) => { this.showExternal = !this.showExternal; cx.notify(); })
      .child(div().flex_1().child(this.showExternal ? "▾ Other processes" : "▸ Other processes"))
      .child(div().text_size(12).child(String(n)));
  }

  portRow(p, t) {
    const action = (id, name, tip, onClick) => div().id(id).size(22).flex().items_center().justify_center().rounded(6)
      .text_color(t.muted).cursor_pointer().tooltip(tip).hover((s) => s.bg(t.selected).text_color(t.foreground))
      .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); })
      .child(icon(name, 13));
    const where = p.machine ?? "local";
    const url = portUrl(p);
    return h_flex().id(`port-${where}-${p.pid}-${p.port}`).h(SIZE.row).flex_none().px(14).pt(9).gap(14).items_start()
      .border_b(1).border_color(t.border).hover((s) => s.bg(t.selected))
      .child(div().w(56).flex_none().font_family(mono()).font_bold().child(String(p.port)))
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(div().truncate().text_color(t.muted).child(p.name))
        // A port another machine's localhost holds, which this computer can't open, says where it is.
        .child(div().truncate().text_size(12).text_color(t.dim).child(url || !p.machine ? p.address : `${p.address} on ${p.machine}`)))
      .child(h_flex().gap(2).items_center()
        .when(Boolean(url), (el) => el.child(action(`open-${where}-${p.pid}-${p.port}`, "external", "Open in browser", (cx) => cx.open_url(url))))
        .child(action(`stop-${where}-${p.pid}-${p.port}`, "stop", `Stop ${p.name} (PID ${p.pid})`, () => this.stop(p))));
  }

  // Kill (on the machine it runs on), then drop it from the shared list; the next scan confirms.
  stop(p) {
    const on = p.machine ?? null;
    exec("kill", [String(p.pid)], { on }).catch(() => null);
    const d = data();
    const drop = (l) => l.filter((x) => x.pid !== p.pid || (x.machine ?? null) !== on);
    const bySpace = Object.fromEntries(Object.entries(d.bySpace).map(([k, l]) => [k, drop(l)]).filter(([, l]) => l.length));
    setShared(SHARED_KEY, { bySpace, external: drop(d.external) });
  }
}
