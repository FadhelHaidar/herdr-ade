import { View, div, svg, image } from "gpui-kit";
import { h_flex, v_flex, Scrollbar } from "gpui-base";
import { theme, spaces, panes, knownAgents, run, openOverlay, closeOverlay, props, window, keys, shared, setShared, exec, checking } from "herdr";
import { EDITORS, editorsFrom, probeScript } from "./editors.js";

// The last agents each machine reported, shown at once while knownAgents() checks again.
const KNOWN = "ade.new-menu.agents";
const LEGACY_KNOWN = "new-menu.agents";

function shortcut(name, allKeys) {
  const k = allKeys.find(b => (b.section === "global" || b.section === "layout:herdr-ade") && b.action === name);
  if (!k?.keys.trim()) return "";
  const mac = window()?.platform === "macos";
  const names = mac ? { ctrl: "⌃", alt: "⌥", shift: "⇧", cmd: "⌘", fn: "fn" } : { ctrl: "Ctrl", alt: "Alt", shift: "Shift", cmd: "Super", fn: "Fn" };
  const alias = { secondary: mac ? "cmd" : "ctrl", super: "cmd", win: "cmd" };
  return k.keys.trim().split(/\s+/).map(stroke => {
    const parts = stroke.split("-");
    let key = parts.pop();
    if (key === "") { key = "-"; parts.pop(); }
    const held = new Set(parts.map(m => alias[m.toLowerCase()] ?? m.toLowerCase()));
    if (/^[A-Z]$/.test(key)) held.add("shift");
    const label = key.length === 1 ? key.toUpperCase() : key[0].toUpperCase() + key.slice(1).toLowerCase();
    return [...Object.keys(names).filter(m => held.has(m)).map(m => names[m]), label].join(mac ? "" : "+");
  }).join(" ");
}

export default class NewMenu extends View {
  init(_props, cx) {
    const machine = spaces().find(s => s.active)?.machine;
    const where = machine ?? "";
    // A malformed cache or probe answer must never reach render(): it calls .filter, and a
    // throw there takes the whole popup down instead of one section of it.
    const cached = shared(KNOWN) ?? shared(LEGACY_KNOWN);
    const map = cached && typeof cached === "object" ? cached : {};
    this.agents = Array.isArray(map[where]) ? map[where] : [];
    // Unknown until the probe answers: a failed probe leaves both rows usable, and the editor's own dialog reports the error.
    this.editors = {};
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
          const all = shared(KNOWN) ?? shared(LEGACY_KNOWN);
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
  row(t, id, icon, name, action, hint = "", enabled = true) {
    return h_flex().id(id).h(31).px(9).gap(10).rounded(8).items_center().flex_none()
      .text_color(enabled ? t.foreground : t.dim).when(enabled, el => el.hover(s => s.bg(t.selected)))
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
    return v_flex().w_full().min_h(0).bg(t.popover).p(5).text_size(12)
      .id("new-menu").track_focus(this.handle)
      .on_key_down((e) => {
        if (e.modifiers.control || e.modifiers.platform || e.modifiers.alt) return;
        const agent = /^[1-9]$/.test(e.key) ? installed[Number(e.key) - 1] : null;
        if (!agent) return;
        closeOverlay(props()?.overlay);
        run("tab.new", { name: agent.name, space: space?.id, argv: agent.run });
      })
      .child(this.row(t, "terminal", svg("mods/herdr-ade/icons/terminal.svg").size(14), "Terminal", () => run("tab.new", { space: space?.id }), shortcut("tab.new", allKeys)))
      .children(EDITORS.map(e => {
        const missing = this.editors[e.id] === false;
        return this.row(t, e.id, (e.tint ? svg(e.icon) : image(e.icon)).size(14), e.name, () => run("mod.open", { name: e.mod }), missing ? "not installed" : shortcut(`mod.open:${e.mod}`, allKeys), Boolean(space) && !missing);
      }))
      .child(div().flex_none().px(9).pt(8).pb(4).text_size(11).text_color(t.dim).child("Start an agent"))
      .child(div().h(listH).flex_none().min_w(0).relative()
        .child(v_flex().id("new-menu-agents").absolute().inset_0().overflow_y_scroll()
          .children(choices.map((a, i) => this.row(t, `agent-${a.key}`, a.tint ? svg(a.icon).size(14).text_color(t.foreground) : image(a.icon).size(14), a.name,
            () => run("tab.new", { name: a.name, space: space?.id, argv: a.run }), a.installed ? (i < 9 ? String(i + 1) : "") : "not installed", a.installed)))
          .when(this.agents.length === 0, el => el.child(div().px(9).py(6).text_color(t.dim).child(this.failed ? "Could not load agents" : "Checking installed agents…"))))
        .child(Scrollbar.vertical("new-menu-agents").absolute().inset_0()))
      .child(div().h(1).flex_none().mx(4).my(5).bg(t.border))
      .child(this.row(t, "project", svg("mods/herdr-ade/icons/folder-plus.svg").size(14), "New project…", () => run("mod.open", { name: "ade-new-project" }), shortcut("mod.open:ade-new-project", allKeys)))
      .child(this.row(t, "space", div().w(14).child("+"), "New space", () => run("space.new"), shortcut("space.new", allKeys)))
      .child(this.row(t, "worktree", svg("mods/herdr-ade/icons/branch.svg").size(14), "New worktree…", () => openOverlay({ mod: "ade-new-worktree", kind: "dialog", width: 560, height: 780, props: { space: space?.id, folder: panes().find(p => p.focused)?.cwd } }), shortcut("mod.open:ade-new-worktree", allKeys), Boolean(space)))
      .child(this.row(t, "worktree-open", svg("mods/herdr-ade/icons/branch.svg").size(14), "Open worktree\u2026", () => openOverlay({ mod: "ade-new-worktree", kind: "dialog", width: 560, height: 780, props: { space: space?.id, folder: panes().find(p => p.focused)?.cwd, mode: "branch" } }), "", Boolean(space)));
  }
}
