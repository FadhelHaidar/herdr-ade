// Live ports button and adaptive scanner hosted inside the consolidated status bar;
// opens the standalone `live-ports` popup overlay on click.
import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { spaces, panes, machines, shared, setShared, settings, window, openOverlay, closeOverlay, checking } from "herdr";
import { scanPorts, SHARED_KEY } from "./ports-scan.js";

export const SCAN_POPUP_MS = 4000;
export const SCAN_BG_MS = 20_000;
const OPEN_KEY = "live-ports.popup";
const SIZE = { width: 380, head: 40, group: 34, row: 54, empty: 44, max: 440 };

const icon = (name, size = 13) => svg(`mods/live-ports/${name}.svg`).size(size).flex_none();
const data = () => shared(SHARED_KEY) ?? { bySpace: {}, external: [] };
const groupsOf = (d) => spaces().filter((s) => d.bySpace[s.id]?.length).map((s) => ({ space: s, ports: d.bySpace[s.id] }));

function popupHeight(d) {
  const groups = groupsOf(d);
  const body = groups.length
    ? groups.reduce((h, g) => h + SIZE.group + g.ports.length * SIZE.row, 0)
    : SIZE.empty;
  const extRoom = d.external.length ? SIZE.group + Math.min(3, d.external.length) * SIZE.row : 0;
  return SIZE.head + Math.min(SIZE.max, body + extRoom);
}

export class PortsController {
  init(cx) {
    this.lastJson = null;
    this.busy = false;
    this.scanTimer = null;
    this.programScanTimer = null;
    this.anchor = null;
    this.viewport = null;
    this.pressedAt = 0;
    this.nonAgentSig = this.nonAgentProgramsSig();
    if (checking()) return;
    setShared(OPEN_KEY, null);
    this.scan(cx);
    this.reschedule(cx);
  }

  reschedule(cx) {
    this.scanTimer?.cancel?.();
    this.scanTimer = null;
    if (checking()) return;
    const step = (targetCx) => {
      this.scanTimer = targetCx.timer.after(this.scanInterval(), (next) => {
        this.scanTimer = null;
        const w = window();
        if (w?.active && w?.visible !== false) this.scan(next);
        step(next);
      });
    };
    step(cx);
  }

  close() {
    this.scanTimer?.cancel?.();
    this.scanTimer = null;
    this.programScanTimer?.cancel?.();
    this.programScanTimer = null;
  }

  nonAgentProgramsSig() {
    return panes()
      .filter((p) => p.terminal && p.program && !(p.program.shell || p.program.agent))
      .map((p) => `${p.pane}:${p.program.key}:${p.status ?? ""}`)
      .sort()
      .join(",");
  }

  syncPrograms(cx) {
    if (checking()) return;
    const next = this.nonAgentProgramsSig();
    if (next === this.nonAgentSig) return;
    this.nonAgentSig = next;
    this.programScanTimer?.cancel?.();
    this.programScanTimer = cx.timer.after(1200, (nextCx) => {
      this.programScanTimer = null;
      const w = window();
      if (w?.active !== false && w?.visible !== false) this.scan(nextCx);
    });
  }

  scanInterval() {
    return shared(OPEN_KEY)?.id ? SCAN_POPUP_MS : SCAN_BG_MS;
  }

  scan(cx) {
    if (this.busy) return;
    this.busy = true;
    cx.spawn(async () => {
      try {
        const next = await scanPorts(spaces(), panes(), machines(), window()?.platform, data());
        const text = JSON.stringify(next);
        if (text !== this.lastJson) {
          this.lastJson = text;
          setShared(SHARED_KEY, next);
        }
      } catch (e) {
        console.warn(`live-ports scan failed: ${e}`);
      } finally {
        this.busy = false;
      }
    });
  }

  toggle(cx) {
    const pressedAt = this.pressedAt ?? 0;
    this.pressedAt = 0;
    const open = shared(OPEN_KEY);
    if (open) setShared(OPEN_KEY, null);
    if (pressedAt && open?.closedAt >= pressedAt) return;
    if (!open?.id) return this.open(cx);
    closeOverlay(open.id);
  }

  open(cx) {
    const height = popupHeight(data());
    const zoom = settings().zoom ?? 1;
    const v = this.viewport;
    const b = this.anchor ?? (v && { x: v.width - 40, y: v.height - 24, width: 32, height: 20 });
    const at = b ? { x: Math.max(8, b.x + b.width - SIZE.width * zoom), y: Math.max(8, b.y - height * zoom - 6) } : "pointer";
    const id = openOverlay({ mod: "live-ports", kind: "popup", at, props: { view: "popup", height }, width: SIZE.width, height });
    setShared(OPEN_KEY, { id });
    if (cx) {
      this.scan(cx);
      this.reschedule(cx);
    }
  }

  renderButton(t) {
    const d = data();
    const count = groupsOf(d).reduce((n, g) => n + g.ports.length, 0);
    this.viewport = globalThis.window?.viewport_size?.();
    return h_flex().w(64).flex_none().h_full().justify_end().px(8).items_center()
      .child(h_flex().id("ports-button").h(20).px(7).gap(5).items_center().rounded(5)
        .text_size(11.8).text_color(count ? t.foreground : t.muted)
        .cursor_pointer().hover((s) => s.bg(t.hover))
        .tooltip(`${count} workspace · ${d.external.length} external ports`)
        .on_mouse_move((e) => { this.anchor = e.bounds; })
        .on_mouse_down("left", (e) => { this.anchor = e.bounds ?? this.anchor; this.pressedAt = Date.now(); })
        .on_click((_e, cx) => this.toggle(cx))
        .child(icon("plug"))
        .child(String(count)));
  }
}
