import { View, div, svg, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { spaces, panes, run, openOverlay, theme, window, shared, layout, settings, exec, focused, nextCommand, checking } from "herdr";
import { renderActionsControl, deleteAction } from "./actions.js";
import { renderPanelToggle, togglePanel } from "./panel-toggle.js";
import { stepSpace, stepAgent } from "./space-nav.js";

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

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

// Closing the last tab of a worktree space removes the worktree instead (the dialog checks first).
// Unsaved herdr-ade editor tabs always ask before closing.
// ask: keys (cmd-w) confirm first; the last tab already asks through tab.close or the worktree dialog.
function closeTab(id, cx, ask = false) {
  const tab = id || focused()?.tab, s = spaces().find((x) => x.tabs.some((c) => c.id === tab));
  const editors = shared("herdr-ade.editors");
  const file = editors && typeof editors === "object" ? editors[tab] : null;
  const dirty = shared("herdr-ade.dirty");
  if (file && dirty?.[`${file.on ?? ""}:${file.path}`]) {
    run("tab.select", { id: tab });
    return openOverlay({ mod: "herdr-ade", kind: "dialog", width: 440, height: 200, props: { part: "unsaved", path: file.path, on: file.on ?? null, tab } });
  }
  if (s && s.tabs.length > 1 && ask) {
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
      if (linked) openOverlay({ mod: "my-worktree", kind: "dialog", width: 460, height: 350, props: { space: s.id, action: "remove" } });
      else run("tab.close", { id: tab });
    } finally {
      closingTabs.delete(tab);
    }
  });
}

// The last pane of a tab closes the tab, so it goes through closeTab's worktree check.
function closePane(id, cx, ask = false) {
  const pane = id || focused()?.pane, p = panes().find((x) => x.pane === pane);
  if (!p || panes().filter((x) => x.tab === p.tab).length > 1) return run("pane.close", pane ? { pane } : {});
  closeTab(p.tab, cx, ask);
}

// Collapsing hides the whole sidebar; this button lives in the tab bar so it stays visible.
// Herdr's brand button shrinks it to a rail instead (on macOS it then hides itself), so a
// rail is turned into a hide at the width it had (the brand button saves it in sidebar.width).
function railToHidden(sidebar) {
  if (!sidebar || sidebar.hidden || (sidebar.size?.px ?? Infinity) >= 160) return;
  const width = shared("sidebar.width");
  run("layout.resize", { id: "sidebar", px: width >= 160 ? width : 268 });
  run("layout.hide", { id: "sidebar" });
}

export default class Tabs extends View {
  init(_props, cx) {
    this.pressed = null; // dragged tab id
    this.pressToken = null;
    this.pressReleaseTask = null;
    this.hot = null;
    this.actionPress = null;
    try { this.panels = JSON.parse(localStorage.getItem("panels") ?? "{}") ?? {}; } catch { this.panels = {}; }
    // "close-tab[:id]" / "close-pane[:id]" from cmd-w, cmd-shift-w (layout:orca-* keys) and my-menu's tab Close,
    // plus bar actions/navigation commands hosted in this always-mounted top bar.
    if (cx.spawn && !checking()) cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "close-tab" || c.startsWith("close-tab:")) closeTab(c.slice("close-tab:".length), cx, c === "close-tab");
        else if (c === "close-pane" || c.startsWith("close-pane:")) closePane(c.slice("close-pane:".length), cx, c === "close-pane");
        else if (c.startsWith("delete-action:")) deleteAction(c.slice("delete-action:".length));
        else if (c === "toggle-panel") togglePanel(layout());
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
  }

  close() {
    this.clearPress();
  }

  // The panel's open or closed state is the user's global choice: switching
  // spaces never changes it. Only the tab it shows is remembered per space, so
  // one space can come back to Files while another sits on Source Control.
  syncPanel(space, panel, body, enabled, liveSpaces) {
    if (!space || !panel) return;
    const active = !panel.hidden && enabled.includes(body?.active) ? body.active : null;
    if (space.id !== this.space) {
      this.space = space.id;
      const stored = this.panels[space.id];
      if (active && stored !== active && enabled.includes(stored)) {
        run("layout.select", { stack: "panel-body", child: stored });
        return; // record on the next render, once that tab is the one on screen
      }
    }
    if (!active || this.panels[space.id] === active) return;
    const liveIds = new Set(liveSpaces.map((s) => s.id));
    for (const id of Object.keys(this.panels)) if (!liveIds.has(id)) delete this.panels[id];
    this.panels[space.id] = active;
    localStorage.setItem("panels", JSON.stringify(this.panels));
  }

  render() {
    const t = theme();
    const editors = shared("herdr-ade.editors") ?? {};
    const dirtyMap = shared("herdr-ade.dirty") ?? {};
    const diffTabs = shared("herdr-ade.diffTabs") ?? {};
    const allSpaces = spaces();
    const space = allSpaces.find(p => p.active);
    const shown = space?.tabs ?? [];
    const programByTab = new Map();
    for (const p of panes()) {
      const prev = programByTab.get(p.tab);
      if (!prev || (!prev.agent && p.program?.agent)) programByTab.set(p.tab, p.program);
    }
    const stop = (_e, cx) => cx.stop_propagation();
    const button = (id, label, action) => div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", stop).on_click(action).child(label);
    const item = (c) => {
      const file = editors[c.id];
      const isDiff = Boolean(diffTabs[c.id]);
      const unsaved = Boolean(file && dirtyMap[`${file.on ?? ""}:${file.path}`]);
      const program = programByTab.get(c.id);
      const name = c.named ? c.name : program?.name ?? "Terminal";
      return h_flex().id(`tab-${c.id}`).h(29).px(10).gap(7).rounded(7).items_center().flex_none().text_size(12.8)
        .border(1).border_color(c.active ? t.border : t.chrome).bg(c.active ? t.raised : t.chrome).text_color(c.active ? t.foreground : t.muted)
        .hover(s => s.bg(t.hover))
        .on_mouse_down("left", (e, cx) => {
          cx.stop_propagation();
          this.pressReleaseTask?.cancel?.();
          this.pressReleaseTask = null;
          this.pressToken = {};
          this.pressed = c.id;
          // Switch on press, like keyboard shortcuts do: waiting for the
          // release adds a whole press duration of lag to every click.
          // Unconditional (even for the active tab) so a press still
          // focuses the tab, exactly as the old mouse-up select did.
          run("tab.select", { id: c.id });
          if (e.click_count === 2) run("tab.rename", { id: c.id });
        })
        .on_mouse_up("left", (_e, cx) => {
          cx.stop_propagation();
          const fromId = this.pressed;
          this.clearPress();
          if (fromId && fromId !== c.id && shown.some(x => x.id === fromId)) run("tab.move", { id: fromId, index: space.tabs.findIndex(x => x.id === c.id) + 1 });
          // Same-tab releases already selected on press; only a release
          // with no recorded press (press began outside the tab) selects.
          else if (!fromId) run("tab.select", { id: c.id });
        })
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "my-menu", kind: "popup", width: 200, props: { tab: "tab", target: { id: c.id, space: space.id } } }); })
        .when(isDiff, el => el.child(svg("mods/herdr-ade/icons/git-compare.svg").size(14).text_color(t.muted)))
        .when(!isDiff && Boolean(program?.icon), el => el.child(program.tint ? svg(program.icon).size(14).text_color(t.muted) : image(program.icon).size(14)))
        .child(div().max_w(170).truncate().child(c.zoomed ? `${name} Z` : name))
        .when(unsaved, el => el.child(div().size(6).rounded(3).bg(t.foreground).flex_none()))
        .when(c.status === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
        .when(c.status === "blocked" || c.status === "done", el => el.child(div().size(6).flex_none().rounded(3).bg(t[c.status])))
        .child(div().id(`close-${c.id}`).size(16).flex_none().flex().items_center().justify_center().rounded(4)
          .text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
          .on_mouse_down("left", stop)
          .on_mouse_up("left", (_e, cx) => { cx.stop_propagation(); this.clearPress(); })
          .on_click((_e, cx) => { cx.stop_propagation(); closeTab(c.id, cx); })
          .child(svg("mods/pane/close.svg").size(12)));
    };
    const root = layout(), sidebar = find(root, "sidebar"), w = window();
    railToHidden(sidebar);
    const zoom = Number(settings()?.zoom) || 1;
    // Old saved rails and a dragged-narrow sidebar can be smaller than the window buttons.
    const lightsPadding = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights
      ? Math.max(10, (root.traffic_lights[0] + 64) / zoom - (sidebar?.hidden ? 0 : sidebar?.size?.px ?? 0))
      : 10;
    const panel = find(root, "panel"), body = find(root, "panel-body");
    const enabled = (shared("workspace.panels") ?? ["files", "scm", "search"]).filter(id => body?.children?.some(c => c.id === id));
    if (enabled.length) this.syncPanel(space, panel, body, enabled, allSpaces);
    return h_flex().size_full().min_w(0).pl(lightsPadding).gap(3).items_center().bg(t.chrome).border_b(1).border_color(t.border)
      .on_window_mouse_up("left", (_e, cx) => {
        if (this.pressed == null) return;
        const token = this.pressToken;
        this.pressReleaseTask?.cancel?.();
        this.pressReleaseTask = cx.timer.after(0, () => {
          this.pressReleaseTask = null;
          if (this.pressToken === token) this.clearPress();
        });
      })
      .on_scroll_wheel(e => { if (Math.abs(e.delta.y) >= 1) run(e.delta.y > 0 ? "tab.prev" : "tab.next"); })
      .when(Boolean(sidebar?.hidden), el => el.child(button("sidebar-toggle", svg("mods/workspace-chrome/sidebar.svg").size(15), () => run("layout.toggle", { id: "sidebar" }))
        .tooltip("Show sidebar")))
      .child(div().flex_1().min_w(0).h_full().relative()
        .child(h_flex().id("tab-scroll").absolute().inset_0().items_center().gap(3).overflow_x_scroll().children(shown.map(item))))
      .child(button("tab-new", "+", () => openOverlay({ mod: "my-new-menu", kind: "popup", width: 250, height: 574 })))
      .child(div().w(7).flex_none())
      .child(h_flex().flex_none().pr(8).items_center().child(renderActionsControl(this, t, stop)))
      .child(renderPanelToggle(root, t, w, stop));
  }
}
