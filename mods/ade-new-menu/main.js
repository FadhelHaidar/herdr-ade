import { View, div, svg, image } from "gpui-kit";
import { h_flex, v_flex, Scrollbar } from "gpui-base";
import { theme, spaces, panes, knownAgents, run, openOverlay, closeOverlay, props, window, keys, shared, setShared, exec, checking } from "herdr";
import { EDITORS, editorsFrom, probeScript } from "./editors.js";

// The last agents each machine reported, shown at once while knownAgents() checks again.
const KNOWN = "ade.new-menu.agents";

function formatKeys(raw, mac) {
  const names = mac ? { ctrl: "⌃", alt: "⌥", shift: "⇧", cmd: "⌘", fn: "fn" } : { ctrl: "Ctrl", alt: "Alt", shift: "Shift", cmd: "Super", fn: "Fn" };
  const alias = { secondary: mac ? "cmd" : "ctrl", super: "cmd", win: "cmd", option: "alt" };
  const pretty = { pageup: "PgUp", pagedown: "PgDn", escape: "Esc", enter: "Enter", return: "Enter", space: "Space" };
  return raw.trim().split(/\s+/).map(stroke => {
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

function hasMod(raw, mod) {
  return raw.trim().split(/\s+/).some(stroke => {
    const parts = stroke.split("-");
    parts.pop();
    return parts.some(p => p.toLowerCase() === mod);
  });
}

function shortcut(name, allKeys) {
  if (!Array.isArray(allKeys)) return "";
  const mac = window()?.platform === "macos";
  const actions = name === "tab.new" ? ["herdr-ade.newTerminal", "tab.new"] : [name];
  const sections = ["layout:herdr-ade", "global"];
  for (const section of sections) {
    for (const action of actions) {
      const candidates = allKeys.filter(b => b.section === section && b.action === action && b.keys?.trim());
      const usable = mac ? candidates : candidates.filter(b => !hasMod(b.keys, "cmd"));
      const preferred = usable.find(b => hasMod(b.keys, mac ? "cmd" : "ctrl") || hasMod(b.keys, "secondary")) ?? usable[0];
      if (preferred) return formatKeys(preferred.keys, mac);
    }
  }
  return "";
}

export default class NewMenu extends View {
  init(_props, cx) {
    const machine = spaces().find(s => s.active)?.machine;
    const where = machine ?? "";
    // A malformed cache or probe answer must never reach render(): it calls .filter, and a
    // throw there takes the whole popup down instead of one section of it.
    const cached = shared(KNOWN);
    const map = cached && typeof cached === "object" ? cached : {};
    this.agents = Array.isArray(map[where]) ? map[where] : [];
    // Unknown until the probe answers: a failed probe leaves both rows usable, and the editor's own dialog reports the error.
    this.editors = {};
    this.selectedId = "terminal";
    this.handle = cx.focus_handle();
    this.handle.focus();
    if (checking()) return;
    cx.spawn(async cx => {
      try {
        const windows = window()?.platform === "windows";
        const r = windows
          ? await exec("powershell", ["-NoProfile", "-Command", probeScript(true)])
          : await exec("sh", ["-c", probeScript(false)]);
        if (r.code === 0) this.editors = editorsFrom(r.stdout);
      }
      catch { /* keep the rows as they are */ }
      cx.notify();
    });
    cx.spawn(async cx => {
      let next = null;
      try { next = await knownAgents({ on: machine }); }
      catch { /* the rows and the cache stay as they are */ }
      if (Array.isArray(next)) {
        if (JSON.stringify(next) !== JSON.stringify(this.agents)) {
          // Re-read: a closed view's probe can still land while another machine's popup writes.
          const all = shared(KNOWN);
          setShared(KNOWN, { ...(all && typeof all === "object" ? all : {}), [where]: next });
        }
        this.agents = next;
      }
      else this.failed = true;
      cx.notify();
    });
  }
  close() {
    this.handle?.release?.();
  }
  row(t, { id, icon, name, action, hint = "", enabled = true }) {
    const active = enabled && id === this.selectedId;
    return h_flex().id(id).h(31).px(9).gap(10).rounded(8).items_center().flex_none()
      .text_color(enabled ? t.foreground : t.dim)
      .when(active, el => el.bg(t.selected))
      .when(enabled, el => el.cursor_pointer().on_hover((on, cx) => { if (on && this.selectedId !== id) { this.selectedId = id; cx.notify(); } }))
      .on_click(() => { if (enabled) { closeOverlay(props()?.overlay); action(); } })
      .child(icon).child(div().flex_1().min_w(0).truncate().child(name)).child(div().flex_none().text_size(11).text_color(t.dim).child(hint));
  }
  render() {
    const t = theme();
    const allKeys = keys();
    const space = spaces().find(s => s.active);
    const installed = this.agents.filter(a => a.installed);
    const choices = [...installed, ...this.agents.filter(a => !a.installed).slice(0, 2)];
    const listH = Math.min(280, Math.max(36, choices.length * 31));
    const topRows = [
      { id: "terminal", icon: svg("mods/herdr-ade/icons/terminal.svg").size(14), name: "Terminal", action: () => run("tab.new", { space: space?.id }), hint: shortcut("tab.new", allKeys), enabled: true },
      ...EDITORS.map(e => {
        const missing = this.editors[e.id] === false;
        return { id: e.id, icon: (e.tint ? svg(e.icon) : image(e.icon)).size(14), name: e.name, action: () => run("mod.open", { name: e.mod }), hint: missing ? "not installed" : shortcut(`mod.open:${e.mod}`, allKeys), enabled: Boolean(space) && !missing };
      }),
    ];
    const agentRows = choices.map((a, i) => ({
      id: `agent-${a.key}`,
      icon: a.tint ? svg(a.icon).size(14).text_color(t.foreground) : image(a.icon).size(14),
      name: a.name,
      action: () => run("tab.new", { name: a.name, space: space?.id, argv: a.run }),
      hint: a.installed ? (i < 9 ? String(i + 1) : "") : "not installed",
      enabled: Boolean(a.installed),
    }));
    const bottomRows = [
      { id: "project", icon: svg("mods/herdr-ade/icons/folder-plus.svg").size(14), name: "New project…", action: () => run("mod.open", { name: "ade-new-project" }), hint: shortcut("mod.open:ade-new-project", allKeys), enabled: true },
      { id: "space", icon: div().w(14).child("+"), name: "New space", action: () => run("space.new"), hint: shortcut("space.new", allKeys), enabled: true },
      { id: "worktree", icon: svg("mods/herdr-ade/icons/branch.svg").size(14), name: "New worktree…", action: () => openOverlay({ mod: "ade-new-worktree", kind: "dialog", width: 560, height: 780, props: { space: space?.id, folder: panes().find(p => p.focused)?.cwd } }), hint: shortcut("mod.open:ade-new-worktree", allKeys), enabled: Boolean(space) },
      { id: "worktree-open", icon: svg("mods/herdr-ade/icons/branch.svg").size(14), name: "Open worktree\u2026", action: () => openOverlay({ mod: "ade-new-worktree", kind: "dialog", width: 560, height: 780, props: { space: space?.id, folder: panes().find(p => p.focused)?.cwd, mode: "branch" } }), hint: "", enabled: Boolean(space) },
    ];
    const enabledItems = [...topRows, ...agentRows, ...bottomRows].filter(it => it.enabled);
    if (!enabledItems.some(it => it.id === this.selectedId)) this.selectedId = enabledItems[0]?.id ?? null;
    return v_flex().w_full().min_h(0).bg(t.popover).p(5).text_size(12)
      .id("new-menu").track_focus(this.handle)
      .on_key_down((e, cx) => {
        const m = e.modifiers ?? {};
        if (m.control || m.platform || m.alt || m.shift) return;
        if (e.key === "escape") {
          cx.stop_propagation();
          return closeOverlay(props()?.overlay);
        }
        if ((e.key === "down" || e.key === "up") && enabledItems.length) {
          const cur = Math.max(0, enabledItems.findIndex(it => it.id === this.selectedId));
          this.selectedId = enabledItems[(cur + (e.key === "down" ? 1 : enabledItems.length - 1)) % enabledItems.length].id;
          cx.stop_propagation();
          return cx.notify();
        }
        if (e.key === "enter" || e.key === "return") {
          const item = enabledItems.find(it => it.id === this.selectedId);
          if (!item) return;
          cx.stop_propagation();
          closeOverlay(props()?.overlay);
          item.action();
          return;
        }
        const agent = /^[1-9]$/.test(e.key) ? installed[Number(e.key) - 1] : null;
        if (!agent) return;
        cx.stop_propagation();
        closeOverlay(props()?.overlay);
        run("tab.new", { name: agent.name, space: space?.id, argv: agent.run });
      })
      .children(topRows.map(it => this.row(t, it)))
      .child(div().flex_none().px(9).pt(8).pb(4).text_size(11).text_color(t.dim).child("Start an agent"))
      .child(div().h(listH).flex_none().min_w(0).relative()
        .child(v_flex().id("new-menu-agents").absolute().inset_0().overflow_y_scroll()
          .children(agentRows.map(it => this.row(t, it)))
          .when(this.agents.length === 0, el => el.child(div().px(9).py(6).text_color(t.dim).child(this.failed ? "Could not load agents" : "Checking installed agents…"))))
        .child(Scrollbar.vertical("new-menu-agents").absolute().inset_0()))
      .child(div().h(1).flex_none().mx(4).my(5).bg(t.border))
      .children(bottomRows.map(it => this.row(t, it)));
  }
}
