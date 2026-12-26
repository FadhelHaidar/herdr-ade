import { View, div, svg, image } from "gpui-kit";
import { Button, h_flex, ScrollHandle } from "gpui-base";
import { spaces, panes, run, openOverlay, theme, window, shared, layout, settings, exec, focused, nextCommand, checking } from "herdr";
import { renderActionsControl, deleteAction } from "./actions.js";
import { renderPanelToggle, panelToggleButton, findNode } from "./panel-toggle.js";
import { stepSpace, stepAgent } from "./space-nav.js";

// Whether a space is a linked git worktree (as the menu mod tells), from its first terminal's folder.
async function isWorktree(s) {
  const tabs = new Set(s.tabs.map((c) => c.id));
  const cwd = panes().find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
  const r = await exec("git", ["--no-optional-locks", "rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"], { cwd, on: s.machine });
  if (r.code !== 0) return false;
  const [topRaw, commonRaw] = r.stdout.trim().split(/\r?\n/);
  if (!topRaw || !commonRaw) return false;
  const norm = (x) => x.replace(/\\/g, "/").replace(/\/+$/, "");
  return norm(commonRaw) !== `${norm(topRaw)}/.git`;
}

const closingTabs = new Set();

function dirtySplitInTab(tab, allPanes, editorPanes, dirty) {
  if (!editorPanes || typeof editorPanes !== "object" || !dirty) return null;
  for (const p of allPanes) {
    if (p.tab !== tab) continue;
    const ep = editorPanes[p.pane];
    if (ep && dirty[`${ep.on ?? ""}:${ep.path}`]) return ep;
  }
  return null;
}

// Closing the last tab of a worktree space removes the worktree instead (the dialog checks first).
// Unsaved herdr-ade editor tabs (including split editor panes) always ask before closing.
// ask: keys (cmd-w) confirm first; the last tab already asks through tab.close or the worktree dialog.
function closeTab(id, cx, ask = false) {
  const allSpaces = spaces();
  const allPanes = panes();
  const activeSpace = allSpaces.find((x) => x.active);
  const tab = id || activeSpace?.tabs.find((c) => c.active)?.id || focused()?.tab;
  const s = allSpaces.find((x) => x.tabs.some((c) => c.id === tab));
  const editors = shared("herdr-ade.editors");
  const editorPanes = shared("herdr-ade.editorPanes");
  const file = editors && typeof editors === "object" ? editors[tab] : null;
  const diffs = shared("herdr-ade.diffTabs");
  const isDiff = Boolean(diffs && typeof diffs === "object" && diffs[tab]);
  const dirty = shared("herdr-ade.dirty");
  const unsavedFile = (file && dirty?.[`${file.on ?? ""}:${file.path}`])
    ? file
    : dirtySplitInTab(tab, allPanes, editorPanes, dirty);
  if (unsavedFile) {
    run("tab.select", { id: tab });
    return openOverlay({ mod: "herdr-ade", kind: "dialog", width: 440, height: 200, props: { part: "unsaved", path: unsavedFile.path, on: unsavedFile.on ?? null, tab } });
  }
  const hasTerminal = allPanes.some((p) => p.tab === tab && p.terminal);
  if (s && s.tabs.length > 1 && ask && (hasTerminal || (!file && !isDiff))) {
    const name = s.tabs.find((c) => c.id === tab)?.name;
    return openOverlay({ mod: "confirm", kind: "dialog", width: 400, height: 170, props: {
      title: `Close tab “${name}”?`,
      detail: "Its terminals end, including any agents running in it.",
      command: { name: "tab.close", args: { id: tab } },
    } });
  }
  if (!s || s.tabs.length > 1) return run("tab.close", { id: tab });
  if (closingTabs.has(tab)) return;
  closingTabs.add(tab);
  cx.spawn(async () => {
    try {
      const linked = await isWorktree(s).catch(() => false);
      if (linked) openOverlay({ mod: "ade-worktree", kind: "dialog", width: 460, height: 350, props: { space: s.id } });
      else run("tab.close", { id: tab });
    } finally {
      closingTabs.delete(tab);
    }
  });
}

// The last pane of a tab closes the tab, so it goes through closeTab's worktree check.
function closePane(id, cx, ask = false) {
  const allPanes = panes();
  const activeTab = spaces().find((x) => x.active)?.tabs.find((c) => c.active)?.id;
  let pane = id;
  if (!pane) {
    const fPane = focused()?.pane;
    const inActive = fPane && allPanes.find((x) => x.pane === fPane && (!activeTab || x.tab === activeTab));
    pane = inActive?.pane
      ?? allPanes.find((x) => x.tab === activeTab && x.focused)?.pane
      ?? allPanes.find((x) => x.tab === activeTab)?.pane
      ?? null;
  }
  const p = pane ? allPanes.find((x) => x.pane === pane) : null;
  if (!p && activeTab) return closeTab(activeTab, cx, ask);
  if (!p || allPanes.filter((x) => x.tab === p.tab).length > 1) {
    if (p) {
      const dirty = shared("herdr-ade.dirty");
      const editorPanes = shared("herdr-ade.editorPanes");
      const editors = shared("herdr-ade.editors");
      const ep = (editorPanes && typeof editorPanes === "object" ? editorPanes[p.pane] : null)
        ?? (p.mod === "herdr-ade" && editors && typeof editors === "object" ? editors[p.tab] : null);
      if (ep && dirty?.[`${ep.on ?? ""}:${ep.path}`]) {
        run("tab.select", { id: p.tab });
        return openOverlay({ mod: "herdr-ade", kind: "dialog", width: 440, height: 200, props: { part: "unsaved", path: ep.path, on: ep.on ?? null, tab: p.tab, pane: p.pane } });
      }
    }
    return run("pane.close", pane ? { pane } : {});
  }
  closeTab(p.tab, cx, ask);
}

// Apply alpha to the surface only; foreground colors keep their full strength.
function withAlpha(color, alpha) {
  if (typeof color !== "string" || !color.startsWith("#")) return color;
  if (color.length === 4) {
    const [, r, g, b] = color;
    return `#${r}${r}${g}${g}${b}${b}${alpha}`;
  }
  if (color.length === 7 || color.length === 9) return `${color.slice(0, 7)}${alpha}`;
  return color;
}

function logicalPoint(point) {
  const zoom = Number(settings()?.zoom) || 1;
  return { x: (point?.x ?? 0) / zoom, y: (point?.y ?? 0) / zoom };
}

function logicalBounds(bounds) {
  if (!bounds) return null;
  const zoom = Number(settings()?.zoom) || 1;
  return { x: bounds.x / zoom, y: bounds.y / zoom, width: bounds.width / zoom, height: bounds.height / zoom };
}

function sameBounds(a, b) {
  return a === b || Boolean(a && b && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height);
}

export function dropIndex(shown, fromId, targetId, before) {
  if (!fromId || !targetId || fromId === targetId) return null;
  const from = shown.findIndex((tab) => tab.id === fromId);
  if (from < 0) return null;
  const remaining = shown.filter((tab) => tab.id !== fromId);
  const target = remaining.findIndex((tab) => tab.id === targetId);
  if (target < 0) return null;
  const index = target + (before ? 0 : 1) + 1;
  return index === from + 1 ? null : index;
}

export default class Tabs extends View {
  init(_props, cx) {
    this.pressed = null;
    this.pressToken = null;
    this.pressReleaseTask = null;
    this.pressSpace = null;
    this.dragStart = null;
    this.dragPoint = null;
    this.sourceBounds = null;
    this.stripBounds = null;
    this.destination = null;
    this.dragging = false;
    this.dragArmed = false;
    this.tabBounds = new Map();
    this.contentBounds = new Map();
    this.tabHighlight = null;
    this.tabFocus = cx.focus_handle();
    this.closeFocus = cx.focus_handle();
    this.tabScroll = ScrollHandle.new();
    this.hot = null;
    this.actionPress = null;
    // "close-tab[:id]" / "close-pane[:id]" from cmd-w, cmd-shift-w, and ade-menu's tab Close,
    // plus bar actions/navigation commands hosted in this always-mounted top bar.
    if (cx.spawn && !checking()) cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "close-tab" || c.startsWith("close-tab:")) closeTab(c.slice("close-tab:".length), cx, c === "close-tab");
        else if (c === "close-pane" || c.startsWith("close-pane:")) closePane(c.slice("close-pane:".length), cx, c === "close-pane");
        else if (c.startsWith("delete-action:")) deleteAction(c.slice("delete-action:".length));
        else if (c === "next-space") stepSpace(1);
        else if (c === "prev-space") stepSpace(-1);
        else if (c === "next-agent") stepAgent(1);
        else if (c === "prev-agent") stepAgent(-1);
      }
    });
  }

  clearPress() {
    this.pressReleaseTask?.cancel?.();
    this.pressReleaseTask = null;
    this.pressToken = null;
    this.pressed = null;
    this.pressSpace = null;
    this.dragStart = null;
    this.dragPoint = null;
    this.sourceBounds = null;
    this.stripBounds = null;
    this.destination = null;
    this.dragging = false;
    this.dragArmed = false;
  }

  close() {
    this.clearPress();
    this.tabFocus?.release?.();
    this.closeFocus?.release?.();
    this.tabScroll?.release?.();
    this.tabFocus = null;
    this.closeFocus = null;
    this.tabScroll = null;
    this.tabBounds.clear();
    this.contentBounds.clear();
  }

  pressTab(c, space, e, cx) {
    cx.stop_propagation();
    this.pressReleaseTask?.cancel?.();
    this.pressReleaseTask = null;
    this.pressToken = {};
    this.pressed = c.id;
    this.pressSpace = space?.id ?? null;
    this.dragStart = logicalPoint(e.position);
    this.dragPoint = this.dragStart;
    this.sourceBounds = logicalBounds(e.bounds) ?? this.tabBounds.get(c.id) ?? null;
    this.destination = null;
    this.dragging = false;
    // A double-click is a rename gesture, not a second drag start.
    this.dragArmed = e.click_count !== 2;
    this.tabHighlight = c.id;
    const bounds = logicalBounds(e.bounds);
    if (bounds) this.tabBounds.set(c.id, bounds);
    // Select on press so clicks and drags keep the host's immediate focus behavior.
    run("tab.select", { id: c.id });
    if (e.click_count === 2) run("tab.rename", { id: c.id });
  }

  setDestination(id, before) {
    const bounds = this.tabBounds.get(id);
    if (!bounds) return false;
    const current = this.destination;
    if (current?.id === id && current.before === before && sameBounds(current.bounds, bounds)) return false;
    this.destination = { id, before, bounds };
    return true;
  }

  clearDestination() {
    if (!this.destination) return false;
    this.destination = null;
    return true;
  }

  moveTarget(c, e, cx) {
    const bounds = logicalBounds(e.bounds);
    if (bounds) this.tabBounds.set(c.id, bounds);
    if (!this.dragging || !bounds || this.pressed == null) return;
    const zoom = Number(settings()?.zoom) || 1;
    const localX = e.local_position ? e.local_position.x / zoom : logicalPoint(e.position).x - bounds.x;
    if (this.setDestination(c.id, localX < bounds.width / 2)) cx.notify();
  }

  hitTest(point, shown) {
    const strip = this.stripBounds;
    for (const c of shown) {
      const bounds = this.tabBounds.get(c.id);
      if (!bounds) continue;
      if (strip && (bounds.x + bounds.width <= strip.x || bounds.x >= strip.x + strip.width ||
        bounds.y + bounds.height <= strip.y || bounds.y >= strip.y + strip.height)) continue;
      if (point.x < bounds.x || point.x > bounds.x + bounds.width || point.y < bounds.y || point.y > bounds.y + bounds.height) continue;
      return this.setDestination(c.id, point.x < bounds.x + bounds.width / 2);
    }
    // A gap keeps the last valid insertion point.
    return false;
  }

  moveDrag(e, cx) {
    const strip = logicalBounds(e.bounds);
    if (strip) this.stripBounds = strip;
    if (this.pressed == null) return;
    if (e.pressed_button !== "left") {
      this.clearPress();
      cx.notify();
      return;
    }
    const point = logicalPoint(e.position);
    let changed = false;
    if (!this.dragging) {
      if (!this.dragArmed || !this.dragStart) return;
      if (Math.hypot(point.x - this.dragStart.x, point.y - this.dragStart.y) < 4) return;
      this.dragging = true;
      this.dragPoint = point;
      changed = true;
    } else if (this.dragPoint?.x !== point.x) {
      this.dragPoint = point;
      changed = true;
    }
    const space = spaces().find((p) => p.active);
    const shown = space?.tabs ?? [];
    if (space?.id !== this.pressSpace || !shown.some((c) => c.id === this.pressed) ||
      (this.destination && !shown.some((c) => c.id === this.destination.id))) {
      this.clearPress();
      cx.notify();
      return;
    }
    const bounds = this.stripBounds;
    const inside = bounds && point.x >= bounds.x && point.x <= bounds.x + bounds.width &&
      point.y >= bounds.y && point.y <= bounds.y + bounds.height;
    if (!inside) changed = this.clearDestination() || changed;
    else changed = this.hitTest(point, shown) || changed;
    if (changed) cx.notify();
  }

  dropTab(targetId, e, cx, updateTarget = false) {
    cx.stop_propagation();
    const fromId = this.pressed;
    if (fromId == null) {
      if (targetId) run("tab.select", { id: targetId });
      return;
    }
    const wasDragging = this.dragging;
    const hadFeedback = wasDragging || Boolean(this.destination);
    let index = null;
    if (wasDragging) {
      const space = spaces().find((p) => p.active);
      const shown = space?.tabs ?? [];
      let before = this.destination?.id === targetId ? this.destination.before : null;
      let bounds = this.tabBounds.get(targetId);
      if (updateTarget && e?.bounds) {
        const measured = logicalBounds(e.bounds);
        if (measured) {
          bounds = measured;
          this.tabBounds.set(targetId, measured);
        }
      }
      if (updateTarget && bounds) {
        const zoom = Number(settings()?.zoom) || 1;
        const x = e?.position ? logicalPoint(e.position).x : e?.local_position ? bounds.x + e.local_position.x / zoom : null;
        if (x != null) before = x < bounds.x + bounds.width / 2;
      }
      if (space?.id === this.pressSpace && before != null) index = dropIndex(shown, fromId, targetId, before);
    }
    // Invalidate the capture-phase cleanup before committing at most one move.
    this.clearPress();
    if (hadFeedback) cx.notify();
    if (index !== null) run("tab.move", { id: fromId, index });
  }

  keyTabs(e, cx, shown) {
    const m = e.modifiers ?? {};
    if (m.control || m.platform || m.alt || m.shift) return;
    if (!shown.length || (this.tabFocus.is_focused && !this.tabFocus.is_focused())) return;
    const active = shown.findIndex((c) => c.active);
    const highlighted = shown.findIndex((c) => c.id === this.tabHighlight);
    const at = Math.max(0, highlighted >= 0 ? highlighted : active);
    let next = null;
    let keepFocus = true;
    if (e.key === "left") next = (at + shown.length - 1) % shown.length;
    else if (e.key === "right") next = (at + 1) % shown.length;
    else if (e.key === "home") next = 0;
    else if (e.key === "end") next = shown.length - 1;
    else if (e.key === "enter" || e.key === "space" || e.key === " ") {
      next = at;
      keepFocus = false;
    } else return;
    cx.stop_propagation();
    const selected = shown[next];
    this.tabHighlight = selected.id;
    run("tab.select", { id: selected.id });
    this.tabScroll.scroll_to_item(next);
    if (keepFocus) this.tabFocus.focus();
    else {
      const pane = panes().find((p) => p.tab === selected.id && p.focused) ?? panes().find((p) => p.tab === selected.id);
      if (pane) run("pane.focus", { pane: pane.pane });
    }
    cx.notify();
  }

  tabContent(c, t, editors, dirtyMap, diffTabs, programByTab, mode = "", dirtySplit = false) {
    const file = editors[c.id];
    const isDiff = Boolean(diffTabs[c.id]);
    const unsaved = Boolean((file && dirtyMap[`${file.on ?? ""}:${file.path}`]) || dirtySplit);
    const program = programByTab.get(c.id);
    const name = c.named ? c.name : program?.name ?? "Terminal";
    const ghost = mode === "ghost";
    const label = div().max_w(170).truncate()
      .when(ghost, (el) => el.text_color(t.foreground))
      .child(c.zoomed ? `${name} Z` : name);
    return h_flex().h(28).gap(6).items_center().flex_none()
      .when(isDiff, (el) => el.child(svg("mods/herdr-ade/icons/git-compare.svg").size(14).text_color(t.muted)))
      .when(!isDiff && Boolean(program?.icon), (el) => el.child(program.tint ? svg(program.icon).size(14).text_color(t.muted) : image(program.icon).size(14)))
      .child(label)
      .when(unsaved, (el) => el.child(div().size(6).rounded(4).bg(t.foreground).flex_none()))
      .when(c.status === "working", (el) => el.child(svg("mods/herdr-ade/icons/spinner.svg").size(12).flex_none().text_color(t.working)
        .when(!mode, (icon) => icon.spin(900))))
      .when(c.status === "blocked" || c.status === "done", (el) => el.child(div().size(6).flex_none().rounded(4).bg(t[c.status])));
  }

  renderDragOverlay(t, shown, editors, dirtyMap, diffTabs, programByTab, dirtySplitTabs) {
    if (!this.dragging || !this.stripBounds) return [];
    const source = shown.find((c) => c.id === this.pressed);
    if (!source) return [];
    const strip = this.stripBounds;
    const out = [];
    const contentBounds = this.contentBounds.get(source.id);
    if (contentBounds) {
      // 10 px horizontal padding + 1 px border per side in border-box layout.
      const fullWidth = contentBounds.width + 22;
      const width = Math.max(0, Math.min(fullWidth, strip.width));
      const sourceX = this.sourceBounds?.x ?? this.tabBounds.get(source.id)?.x;
      const grabX = sourceX != null && this.dragStart
        ? Math.max(0, Math.min(width, this.dragStart.x - sourceX))
        : width / 2;
      const pointerX = (this.dragPoint?.x ?? this.dragStart?.x ?? strip.x) - strip.x;
      const left = Math.max(0, Math.min(pointerX - grabX, strip.width - width));
      // shortcut: stays inside the 42 px tabs-row block; switch to a host drag-preview overlay if Herdr adds click-through movable overlays.
      const top = Math.max(0, strip.height - 28 - 1);
      const content = this.tabContent(source, t, editors, dirtyMap, diffTabs, programByTab, "ghost", dirtySplitTabs.has(source.id))
        .w(Math.max(0, width - 22)).flex_none();
      out.push(h_flex().id("tab-drag-ghost").absolute().left(left).top(top).w(width).h(28).px(10).rounded(6)
        .border(1).border_color(t.dim)
        .items_center().flex_none().text_size(12).text_color(t.foreground).bg(withAlpha(t.raised, "bf")).shadow_md()
        .child(content));
    }
    if (this.destination) {
      const target = shown.find((c) => c.id === this.destination.id);
      const targetBounds = this.destination.bounds ?? this.tabBounds.get(this.destination.id);
      if (target && targetBounds) {
        const gapX = (this.destination.before ? targetBounds.x : targetBounds.x + targetBounds.width) - strip.x;
        const markerTop = targetBounds.y - strip.y;
        out.push(div().id("tab-drop-marker").absolute().left(gapX - 1).top(markerTop).w(2).h(28).bg(t.accent));
      }
    }
    return out;
  }

  render() {
    const t = theme();
    const editors = shared("herdr-ade.editors") ?? {};
    const editorPanes = shared("herdr-ade.editorPanes") ?? {};
    const dirtyMap = shared("herdr-ade.dirty") ?? {};
    const diffTabs = shared("herdr-ade.diffTabs") ?? {};
    const allSpaces = spaces();
    const space = allSpaces.find((p) => p.active);
    const shown = space?.tabs ?? [];
    if (this.pressed != null && (space?.id !== this.pressSpace || !shown.some((c) => c.id === this.pressed))) this.clearPress();
    if (this.destination && !shown.some((c) => c.id === this.destination.id)) this.clearPress();
    const ids = new Set(shown.map((c) => c.id));
    for (const id of this.tabBounds.keys()) if (!ids.has(id)) this.tabBounds.delete(id);
    for (const id of this.contentBounds.keys()) if (!ids.has(id)) this.contentBounds.delete(id);
    const programByTab = new Map();
    const dirtySplitTabs = new Set();
    for (const p of panes()) {
      const prev = programByTab.get(p.tab);
      if (!prev || (!prev.agent && p.program?.agent)) programByTab.set(p.tab, p.program);
      const ep = editorPanes[p.pane];
      if (ep && dirtyMap[`${ep.on ?? ""}:${ep.path}`]) dirtySplitTabs.add(p.tab);
    }
    const focusOnList = this.tabFocus?.is_focused?.() ?? false;
    const focusOnClose = this.closeFocus?.is_focused?.() ?? false;
    const activeIndex = shown.findIndex((c) => c.active);
    if (!focusOnList || !shown.some((c) => c.id === this.tabHighlight)) this.tabHighlight = shown[activeIndex]?.id ?? null;
    const stop = (_e, cx) => cx.stop_propagation();
    const button = (id, label, action) => div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6).text_color(t.dim).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", stop).on_click(action).child(label);
    const item = (c, index) => {
      const program = programByTab.get(c.id);
      const name = c.named ? c.name : program?.name ?? "Terminal";
      const source = this.dragging && this.pressed === c.id;
      const select = this.tabContent(c, t, editors, dirtyMap, diffTabs, programByTab, source ? "source" : "", dirtySplitTabs.has(c.id))
        .id(`tab-select-${c.id}`).role("tab").accessibility_label(name).aria_selected(Boolean(c.active))
        .set_position(index + 1, shown.length).tab_stop(false).cursor_pointer()
        .when(source, (el) => el.opacity(0))
        .when(this.dragging, (el) => el.cursor_grabbing())
        .when(focusOnList && c.id === this.tabHighlight, (el) => el.aria_active_descendant())
        .on_mouse_move((e) => {
          const bounds = logicalBounds(e.bounds);
          if (bounds) this.contentBounds.set(c.id, bounds);
        })
        .on_size_change((size) => {
          const zoom = Number(settings()?.zoom) || 1;
          const previous = this.contentBounds.get(c.id);
          this.contentBounds.set(c.id, { x: previous?.x ?? 0, y: previous?.y ?? 0,
            width: (size?.width ?? 0) / zoom, height: (size?.height ?? 0) / zoom });
        });
      const close = Button.new(`close-${c.id}`).size(16).p(0).flex_none().flex().items_center().justify_center().rounded(4)
        .text_color(t.dim).cursor_pointer()
        .when(source, (el) => el.opacity(0))
        .when(this.dragging, (el) => el.cursor_grabbing())
        .hover((s) => s.bg(t.border).text_color(t.foreground)).focus((s) => s.bg(t.selected).text_color(t.foreground))
        .accessibility_label(`Close ${name}`).tab_stop(Boolean(c.active))
        .when(c.active, (el) => el.track_focus(this.closeFocus))
        .on_mouse_down("left", stop)
        .on_mouse_up("left", (_e, cx) => {
          cx.stop_propagation();
          const redraw = this.dragging || Boolean(this.destination);
          this.clearPress();
          if (redraw) cx.notify();
        })
        .on_click((_e, cx) => { cx.stop_propagation(); this.clearPress(); closeTab(c.id, cx); })
        .child(svg("mods/herdr-ade/icons/x.svg").size(12));
      return h_flex().id(`tab-${c.id}`).relative().h(28).px(10).gap(6).rounded(6).items_center().flex_none().text_size(12)
        .bg(source ? t.chrome : c.active ? t.raised : t.chrome)
        .text_color(c.active ? t.foreground : t.muted)
        .when(source, (el) => el.child(div().id(`tab-slot-${c.id}`).absolute().inset_0().border(1).border_color(t.border).rounded(6)))
        .when(!source, (el) => el.hover((s) => s.bg(t.hover).text_color(t.foreground)))
        .cursor_pointer().when(this.dragging, (el) => el.cursor_grabbing())
        .on_mouse_move((e, cx) => this.moveTarget(c, e, cx))
        .on_mouse_down("left", (e, cx) => this.pressTab(c, space, e, cx))
        .on_mouse_up("left", (e, cx) => this.dropTab(c.id, e, cx, true))
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "ade-menu", kind: "popup", width: 200, props: { tab: "tab", target: { id: c.id, space: space.id } } }); })
        .when(focusOnList && c.id === this.tabHighlight, (el) => el.child(div().id(`tab-focus-${c.id}`).absolute().inset_0().border(2).border_color(t.accent).rounded(6)))
        .when(focusOnClose && c.active, (el) => el.child(div().id(`close-focus-${c.id}`).absolute().right(10).top(6).w(16).h(16).border(2).border_color(t.accent).rounded(4)))
        .child(select)
        .child(close);
    };
    const root = layout(), sidebar = findNode(root, "sidebar"), w = window();
    const zoom = Number(settings()?.zoom) || 1;
    // A dragged-narrow sidebar can be smaller than the window buttons.
    const lightsPadding = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights
      ? Math.max(10, (root.traffic_lights[0] + 64) / zoom - (sidebar?.hidden ? 0 : sidebar?.size?.px ?? 0))
      : 10;
    const strip = div().id("tab-strip").flex_1().min_w(0).h_full().relative()
      .on_window_mouse_move((e, cx) => this.moveDrag(e, cx))
      .on_mouse_up("left", (e, cx) => this.dropTab(this.destination?.id ?? null, e, cx))
      .child(h_flex().id("tab-scroll").absolute().inset_0().items_center().gap(4).overflow_x_scroll()
        .track_focus(this.tabFocus).tab_stop(true).track_scroll(this.tabScroll)
        .role("tab_list").accessibility_label("Tabs").on_key_down((e, cx) => this.keyTabs(e, cx, shown))
        .children(shown.map(item)))
      .children(this.renderDragOverlay(t, shown, editors, dirtyMap, diffTabs, programByTab, dirtySplitTabs));
    return h_flex().size_full().min_w(0).pl(lightsPadding).gap(3).items_center().bg(t.chrome).border_b(1).border_color(t.border)
      .on_window_mouse_up("left", (_e, cx) => {
        if (this.pressed == null) return;
        const token = this.pressToken;
        this.pressReleaseTask?.cancel?.();
        this.pressReleaseTask = cx.timer.after(0, (timerCx) => {
          this.pressReleaseTask = null;
          if (this.pressToken === token) {
            this.clearPress();
            timerCx.notify();
          }
        });
      })
      .on_scroll_wheel((e, cx) => {
        if (this.dragging) {
          cx.stop_propagation();
          this.clearPress();
          cx.notify();
          return;
        }
        if (Math.abs(e.delta.y) >= 1) run(e.delta.y > 0 ? "tab.prev" : "tab.next");
      })
      .when(Boolean(sidebar?.hidden), (el) => el.child(panelToggleButton("sidebar-toggle", t, "mods/ade-tabs/panel-left.svg",
        "Show sidebar", () => run("layout.toggle", { id: "sidebar" }))))
      .child(strip)
      .child(button("tab-new", "+", () => openOverlay({ mod: "ade-new-menu", kind: "popup", width: 250, height: 574 })))
      .child(div().w(7).flex_none())
      .child(h_flex().flex_none().pr(8).items_center().child(renderActionsControl(this, t, stop)))
      .child(renderPanelToggle(root, t, w, stop));
  }
}
