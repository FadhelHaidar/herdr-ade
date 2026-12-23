// Context menus (Herdr's items). Opened as a popup with
// props { tab: "pane" | "tab" | "space" | "global", target }.
// ↑/↓ move, Enter runs, Esc closes. An item is [label, command, args];
// a command "worktree" opens the worktree dialog instead.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { home, focused as focusedNow, run, props, closeOverlay, openOverlay, theme, keys, terminals, spaces, panes, exec, shared, checking, window } from "herdr";

// Where a space is now: its first terminal's live folder, else where it was made.
function place(s) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return panes().find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
}

// This Mac: its home; another machine: space.new starts in that machine's home by itself.
const newSpaceArgs = () => {
  const m = spaces().find((x) => x.id === focusedNow()?.space)?.machine ?? null;
  return m ? { machine: m } : { machine: "", folder: home() };
};

// A space's checkout: "main" (a repo's own), "linked" (a worktree), or null.
async function checkout(folder, on) {
  const r = await exec("git", ["--no-optional-locks", "rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"], { cwd: folder, on });
  if (r.code !== 0) return null;
  const [topRaw, commonRaw] = r.stdout.trim().split(/\r?\n/);
  if (!topRaw || !commonRaw) return null;
  const norm = (s) => s.replace(/\\/g, "/").replace(/\/+$/, "");
  return norm(commonRaw) === `${norm(topRaw)}/.git` ? "main" : "linked";
}

function items(p, git) {
  p = p ?? {};
  const tg = p.target ?? {};
  switch (p.tab) {
    case "pane": {
      // A kept sub-agent can go back under its parent, still running.
      const all = terminals();
      const term = all.find((t) => t.address === tg.terminal);
      const parent = term?.parent && all.find((t) => t.address === term.parent);
      // Once they go to the program, Shift+right-click still opens this menu.
      const toProgram = term?.labels?.["herdr.right-click"] === "program";
      return [
        ["Split right", "pane.split", { direction: "right", pane: tg.pane }],
        ["Split down", "pane.split", { direction: "down", pane: tg.pane }],
        ["Zoom", "pane.zoom", { pane: tg.pane }],
        ...(term
          ? [
              toProgram
                ? ["Use Herdr right-click menu", "terminal.right_click", { terminal: term.address, to: "menu" }]
                : ["Send right-clicks to pane", "terminal.right_click", { terminal: term.address, to: "program" }],
            ]
          : []),
        ...(parent ? [[`Send back to ${parent.name || parent.address}`, "terminal.park", { terminal: term.address }]] : []),
        ["Close pane", `ade-tabs.close-pane:${tg.pane}`, {}],
      ];
    }
    case "tab":
      return [
        ["Rename", "tab.rename", { id: tg.id }],
        ["New tab", "tab.new", { space: tg.space }],
        // ade-tabs checks it: the last tab of a worktree space removes the worktree instead.
        ["Close", `ade-tabs.close-tab:${tg.id}`, {}],
      ];
    case "space":
      return [
        ["Rename", "space.rename", { id: tg.id }],
        ...(git ? [["Project settings…", "project-settings", { space: tg.id }]] : []),
        ...(git ? [["New worktree", "worktree", { space: tg.id, action: "new" }], ["Open worktree", "worktree", { space: tg.id, action: "open" }]] : []),
        // Folders: a repo files with its worktrees, any other space by itself.
        // Worktree notes: one note per checkout, edited in its dialog.
        ["Note…", "note", { space: tg.id }],
        ["Move to folder…", "move-folder", { space: tg.id }],
        // A worktree space closes by removing its worktree (the dialog checks for unsaved work first).
        git === "linked" ? ["Close & remove worktree", "worktree", { space: tg.id, action: "remove" }] : ["Close", "space.close", { id: tg.id }],
      ];
    default:
      return [
        // At home, not in the focused (maybe worktree) folder: a second space there shares its removal.
        ["New space", "space.new", newSpaceArgs()],
        ["Keybinds", "app.help", {}],
        ["Theme: graphite", "app.theme", { name: "graphite" }],
        ["Theme: ink", "app.theme", { name: "ink" }],
        ["Theme: moss", "app.theme", { name: "moss" }],
        ["Theme: atom one dark", "app.theme", { name: "atom-one-dark" }],
      ];
  }
}

const closes = (it) => it[0].startsWith("Close");

function menuIcon(it) {
  const command = it[1];
  const name = closes(it) ? "x" : command.endsWith(".rename") ? "square-pen" : command.endsWith(".new") ? "plus" : command === "worktree" ? "git-branch" : command === "move-folder" ? "folder" : command === "note" ? "file-text" : command === "app.help" ? "terminal" : command === "app.theme" || command === "project-settings" ? "settings" : command === "pane.split" ? "panel-right" : command === "pane.zoom" ? "square" : "terminal";
  return `mods/herdr-ade/icons/${name}.svg`;
}

function formatKeys(raw, mac) {
  const names = mac ? { ctrl: "⌃", alt: "⌥", shift: "⇧", cmd: "⌘", fn: "fn" } : { ctrl: "Ctrl", alt: "Alt", shift: "Shift", cmd: "Super", fn: "Fn" };
  const alias = { secondary: mac ? "cmd" : "ctrl", super: "cmd", win: "cmd", option: "alt" };
  const pretty = { pageup: "PgUp", pagedown: "PgDn", escape: "Esc", enter: "Enter", return: "Enter", space: "Space" };
  return raw.trim().split(/\s+/).map((stroke) => {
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

function hasMod(raw, mod) {
  return raw.trim().split(/\s+/).some((stroke) => {
    const parts = stroke.split("-");
    parts.pop();
    return parts.some((p) => p.toLowerCase() === mod);
  });
}

// The key bound to a command, for the hint on the right.
function shortcut(name, args, allKeys) {
  if (!Array.isArray(allKeys)) return "";
  const mac = window()?.platform === "macos";
  const base = name.startsWith("ade-tabs.close-tab:")
    ? "ade-tabs.close-tab"
    : name.startsWith("ade-tabs.close-pane:")
      ? "ade-tabs.close-pane"
      : name;
  // `pane.split:right` binds pane.split with { direction: "right" }.
  const value = args && Object.values(args)[0];
  const actions = base === "tab.new"
    ? ["herdr-ade.newTerminal", "tab.new"]
    : [base, ...(value !== undefined ? [`${base}:${value}`] : [])];
  for (const section of ["layout:herdr-ade", "global"]) {
    for (const action of actions) {
      const candidates = allKeys.filter((b) => b.section === section && b.action === action && b.keys?.trim());
      const usable = mac ? candidates : candidates.filter((b) => !hasMod(b.keys, "cmd"));
      const preferred = usable.find((b) => hasMod(b.keys, mac ? "cmd" : "ctrl") || hasMod(b.keys, "secondary")) ?? usable[0];
      if (preferred) return formatKeys(preferred.keys, mac);
    }
  }
  return "";
}

export default class Menu extends View {
  init(_props, cx) {
    this.at = 0;
    this.git = null;
    this.handle = cx.focus_handle();
    this.handle.focus();
    const p = props();
    const space = p?.tab === "space" && spaces().find((s) => s.id === p.target?.id);
    const folder = space && place(space);
    if (folder && !checking())
      cx.spawn(async (cx) => {
        const prevList = items(props(), this.git);
        const prevSelected = prevList[this.at]?.[0];
        this.git = await checkout(folder, space.machine).catch(() => null);
        if (prevSelected) {
          const nextIdx = items(props(), this.git).findIndex((it) => it[0] === prevSelected);
          if (nextIdx >= 0) this.at = nextIdx;
        }
        cx.notify();
      });
  }

  close() {
    this.handle?.release?.();
  }

  choose(i, cx) {
    const it = items(props(), this.git)[i];
    if (!it) return;
    closeOverlay(props()?.overlay);
    // Remove uses ade-worktree's restyled confirm.
    if (it[1] === "project-settings") openOverlay({ mod: "ade-project-settings", kind: "dialog", width: 660, height: 700, props: it[2] });
    else if (it[1] === "worktree" && it[2].action === "remove") openOverlay({ mod: "ade-worktree", kind: "dialog", width: 460, height: 350, props: it[2] });
    // New and open use the Create worktree dialog (ade-new-worktree); open starts on its Branch tab.
    else if (it[1] === "worktree") openOverlay({ mod: "ade-new-worktree", kind: "dialog", width: 560, height: 780, props: { space: it[2].space, ...(it[2].action === "open" ? { mode: "branch" } : {}) } });
    else if (it[1] === "move-folder") {
      const s = spaces().find((x) => x.id === it[2].space);
      const key = shared("ade.space-parents")?.[it[2].space]?.key ?? `space:${it[2].space}`;
      const count = (shared("ade.groups")?.groups ?? []).length;
      const height = Math.min(460, 112 + (count + 1) * 31);
      openOverlay({ mod: "ade-sidebar", kind: "popup", width: 260, height,
        props: { view: "groups", mode: "move", height, key, name: s?.name, machine: s?.machine ?? null } });
    }
    else if (it[1] === "note") openOverlay({ mod: "ade-sidebar", kind: "dialog", width: 460, height: 290, props: { view: "note", space: it[2].space } });
    else run(it[1], it[2]);
  }

  render(cx) {
    const t = theme();
    const list = items(props(), this.git);
    const allKeys = keys();
    return v_flex()
      .id("menu")
      .track_focus(this.handle)
      .w_full()
      .min_h(0)
      .p(5)
      .bg(t.popover)
      .text_size(12)
      .on_key_down((e, cx) => {
        const m = e.modifiers ?? {};
        if (m.control || m.platform || m.alt || m.shift || !list.length) return;
        if (e.key === "down") this.at = (this.at + 1) % list.length;
        else if (e.key === "up") this.at = (this.at + list.length - 1) % list.length;
        else if (e.key === "enter" || e.key === "return") this.choose(this.at, cx);
        else if (e.key === "escape") closeOverlay(props()?.overlay);
        else return;
        cx.stop_propagation();
        cx.notify();
      })
      .children(
        list.map((it, i) =>
          v_flex()
            .when(i > 0 && (closes(it) || it[1] === "app.help" || (it[1] === "app.theme" && list[i - 1][1] !== "app.theme")), el => el.child(div().mx(7).my(4).h(1).bg(t.border)))
            .child(h_flex()
            .id(`mi-${i}`)
            .h(31)
            .px(8)
            .gap(9)
            .rounded(8)
            .items_center()
            .justify_between()
            .text_color(t.foreground)
            .when(i === this.at, (el) => el.bg(t.selected))
            // `hover` is the popover's own color in the dark themes, so a hover style was invisible:
            // the pointer moves the one highlight, as ade-actions' menu does.
            .on_hover((on, cx) => { if (on && this.at !== i) { this.at = i; cx.notify(); } })
            .cursor_pointer()
            .on_click((_e, cx) => this.choose(i, cx))
            .child(svg(menuIcon(it)).size(14).flex_none().text_color(t.muted))
            .child(div().flex_1().child(it[0]))
            .child(div().text_size(11).text_color(t.dim).child(shortcut(it[1], it[2], allKeys)))),
        ),
      );
  }
}
