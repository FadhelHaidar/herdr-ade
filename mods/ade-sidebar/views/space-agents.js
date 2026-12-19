// Agents drawn inside the spaces list: each space's agents under its row, their
// sub-agents nested below on tree lines. Shares its look with views/agents.js.
import { div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { agents, terminals, focused, spaces, run, shared, setShared } from "herdr";
import { TEXT, RADIUS, Icon, withAlpha } from "./ui.js";
import { RANK, kidStatus, duration, icon, agentLabel, statusMark } from "./agents.js";

// Spaces drawing agents inline; the footer and the spaces header read and set it.
export const INLINE_KEY = "ade.inline-agents";
const LEGACY_INLINE_KEY = "better-sidebar.inline-agents";
export const inlineAgents = () => shared(INLINE_KEY) ?? shared(LEGACY_INLINE_KEY) ?? true;

// Manual "unread / needs reply" markers on agents. Persists across row clicks
// and clears automatically when the agent starts working again or exits.
export const UNREAD_KEY = "ade.unread-agents";

export function readUnread() {
  const raw = shared(UNREAD_KEY);
  return raw && typeof raw === "object" ? raw : {};
}

export function isUnread(addr) {
  return Boolean(addr && readUnread()[addr]);
}

export function toggleUnread(addr) {
  if (!addr) return false;
  const next = { ...readUnread() };
  const on = !next[addr];
  if (on) next[addr] = true;
  else delete next[addr];
  setShared(UNREAD_KEY, next);
  return on;
}

export function syncUnread(view) {
  const cur = readUnread();
  const keys = Object.keys(cur);
  if (!keys.length) return cur;
  const liveAll = new Set((view?.all ?? []).filter((t) => t.state === "live").map((t) => t.address));
  const statusMap = view?.status ?? new Map();
  const next = {};
  let changed = false;
  for (const addr of keys) {
    if (!cur[addr]) { changed = true; continue; }
    const alive = statusMap.has(addr) || liveAll.has(addr);
    const st = statusMap.get(addr);
    if (!alive || st === "working") { changed = true; continue; }
    next[addr] = true;
  }
  if (changed) setShared(UNREAD_KEY, next);
  return changed ? next : cur;
}

const urgent = (statuses) => statuses.reduce((m, s) => ((RANK[s] ?? 0) > (RANK[m] ?? 0) ? s : m), null);

// Everything one render needs: top-level agents per space and every live terminal.
export function readAgents() {
  const listed = agents();
  const all = terminals();
  const status = new Map(listed.map((a) => [a.address, a.status]));
  const parentOf = new Map(all.map((k) => [k.address, k.parent]));
  const childrenByParent = new Map();
  for (const k of all) {
    if (k.state !== "live" || !k.parent) continue;
    let kids = childrenByParent.get(k.parent);
    if (!kids) { kids = []; childrenByParent.set(k.parent, kids); }
    kids.push(k);
  }
  const bySpace = new Map();
  // A sub-agent kept as a pane shows under its parent, not as its own agent.
  for (const a of listed) {
    if (status.has(parentOf.get(a.address))) continue;
    let bucket = bySpace.get(a.space);
    if (!bucket) { bucket = []; bySpace.set(a.space, bucket); }
    bucket.push(a);
  }
  return { listed, all, status, bySpace, childrenByParent, paneOf: new Map(listed.map((a) => [a.address, a.pane])) };
}

// Live sub-agents of `addr`, depth first, each with the tree lines in front of it.
export function subTree(all, addr, lead = [], childrenByParent = null, seen = new Set([addr])) {
  const kids = childrenByParent
    ? (childrenByParent.get(addr) ?? [])
    : all.filter((k) => k.parent === addr && k.state === "live");
  return kids.flatMap((k, i) => {
    if (seen.has(k.address)) return [];
    seen.add(k.address);
    const last = i === kids.length - 1;
    return [{ t: k, lines: [...lead, last ? "└" : "├"] }, ...subTree(all, k.address, [...lead, last ? "" : "│"], childrenByParent, seen)];
  });
}

// Counts for a set of spaces: agents, sub-agents, how many need you, the most urgent state.
export function tally(view, spaceIds) {
  let count = 0, subs = 0, blocked = 0, working = 0, unread = 0;
  const unreadMap = readUnread();
  const statuses = [];
  for (const id of spaceIds)
    for (const a of view.bySpace.get(id) ?? []) {
      count++;
      statuses.push(a.status);
      if (a.status === "blocked") blocked++;
      if (a.status === "working") working++;
      if (unreadMap[a.address] && a.status !== "working") unread++;
      for (const s of subTree(view.all, a.address, [], view.childrenByParent)) {
        const st = kidStatus(s.t, view.status);
        subs++;
        statuses.push(st);
        if (st === "blocked") blocked++;
        if (st === "working") working++;
        if (unreadMap[s.t.address] && st !== "working") unread++;
      }
    }
  return { count, subs, blocked, working, unread, top: urgent(statuses) };
}

export class SpaceAgents {
  constructor() {
    this.folded = new Set(this.load("agents.folded", []));
    // Each agent's last state and when it changed (ms), kept across restarts.
    this.changed = this.load("agents.changed", {});
    this.hoverAgent = null;
  }

  load(key, fallback) {
    try {
      return JSON.parse(localStorage.getItem(key) ?? "null") ?? fallback;
    } catch {
      return fallback;
    }
  }

  // Read once per render; done and idle count as one state for the elapsed time.
  refresh(spaceList = spaces(), paneList = undefined) {
    this.view = readAgents();
    syncUnread(this.view);
    this.shown = focused()?.agent;
    this.label = agentLabel(spaceList, paneList);
    const now = (this.now = Date.now());
    const tabs = new Map(spaceList.flatMap((sp) => sp.tabs ?? []).map((tab) => [tab.id, tab]));
    let dirty = false;
    for (const a of this.view.listed) {
      const s = a.status === "done" ? "idle" : a.status;
      const seen = this.changed[a.address];
      if (seen?.s === s) continue;
      // First sight: the tab knows when it last changed, better than "now".
      this.changed[a.address] = { s, at: seen ? now : (tabs.get(a.tab)?.changed_at ?? now) };
      dirty = true;
    }
    const live = new Set(this.view.listed.map((a) => a.address));
    let foldedDirty = false;
    for (const addr of [...this.folded]) {
      if (!live.has(addr)) { this.folded.delete(addr); foldedDirty = true; }
    }
    if (foldedDirty) localStorage.setItem("agents.folded", JSON.stringify([...this.folded]));
    if (!dirty) return;
    for (const [k, c] of Object.entries(this.changed)) if (!live.has(k) && now - c.at > 30 * 86400000) delete this.changed[k];
    localStorage.setItem("agents.changed", JSON.stringify(this.changed));
  }

  has(spaceId) {
    return (this.view?.bySpace.get(spaceId)?.length ?? 0) > 0;
  }

  // agent.next / agent.prev follow the order drawn here.
  order(spaceIds) {
    const out = [];
    for (const id of spaceIds)
      for (const a of this.view.bySpace.get(id) ?? [])
        out.push(a.address, ...subTree(this.view.all, a.address, [], this.view.childrenByParent).map((s) => s.t.address).filter((x) => this.view.status.has(x)));
    return out;
  }

  // The rows under a space; `indent` lines them up with the space's name.
  rows(spaceId, t, indent) {
    return (this.view.bySpace.get(spaceId) ?? []).flatMap((a) => {
      const subs = subTree(this.view.all, a.address, [], this.view.childrenByParent);
      const row = this.agentRow(a, subs, t, indent);
      if (this.folded.has(a.address)) return [row];
      return [row, ...subs.map((s) => this.subRow(s, t, indent + 6))];
    });
  }

  // A folded space's line: "2 agents · 3 sub" and the most urgent state.
  summary(spaceIds, t) {
    const { count, subs, top } = tally(this.view, spaceIds);
    if (!count) return null;
    const text = `${count} agent${count === 1 ? "" : "s"}${subs ? ` · ${subs} sub` : ""}`;
    const mark = top === "blocked"
      ? statusMark(t, top)
      : div().w(22).h(20).flex_none().flex().items_center().justify_center().child(statusMark(t, top));
    return h_flex().flex_none().gap(5).items_center().text_size(TEXT.caption).text_color(t.muted)
      .child(text).child(mark);
  }

  // A folded folder's line: how many need you, then how many are working.
  folderSummary(spaceIds, t) {
    const { blocked, working } = tally(this.view, spaceIds);
    if (!blocked && !working) return null;
    return h_flex().flex_none().gap(6).items_center().text_size(TEXT.caption)
      .when(blocked > 0, (el) => el.child(div().flex_none().px(5).py(1).rounded(4).bg(t.blocked + "26").text_color(t.blocked)
        .font_semibold().child(`${blocked} need${blocked === 1 ? "s" : ""} you`)))
      .when(working > 0, (el) => el.child(h_flex().flex_none().gap(4).items_center().text_color(t.working)
        .child(Icon("spinner").size(11).flex_none().spin(900)).child(`${working} working`)));
  }

  toggle(addr, cx) {
    if (!this.folded.delete(addr)) this.folded.add(addr);
    localStorage.setItem("agents.folded", JSON.stringify([...this.folded]));
    cx.notify();
  }

  // A sub-agent kept as a pane is focused there; one without a pane is peeked.
  open(addr) {
    const pane = this.view.paneOf.get(addr);
    if (pane) run("pane.focus", { pane });
    else run("terminal.peek", { terminal: addr });
  }

  name(a) {
    const label = this.label(a);
    return /^\d+$/.test(label) ? a.program?.name || label : label;
  }

  agentRow(a, subs, t, indent) {
    const pic = icon(a.program, 14, t.foreground);
    const when = this.changed[a.address]?.at;
    const unread = isUnread(a.address);
    const st = this.shownStatus(a, subs);
    const showUnreadDot = unread && st !== "blocked" && st !== "working";
    const hovered = this.hoverAgent === a.address;
    const idle = a.status === "idle" && !a.focused && !unread;
    const unreadBtn = (filled) => div()
      .id(`sa-unread-${a.address}`)
      .size(18)
      .flex_none()
      .flex()
      .items_center()
      .justify_center()
      .rounded(4)
      .cursor_pointer()
      .tooltip(unread ? "Clear unread" : "Mark unread")
      .hover((s) => s.bg(t.hover))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); toggleUnread(a.address); cx.notify(); })
      .child(filled
        ? div().size(7).rounded_full().bg(t.accent)
        : div().size(7).rounded_full().border_1().border_color(unread ? t.accent : t.dim));
    return h_flex()
      .id(`sa-${a.address}`)
      .h(26)
      .mx(4)
      .flex_none()
      .pl(Math.max(4, indent - 4))
      .pr(0)
      .gap(8)
      .items_center()
      .rounded(RADIUS.row)
      .cursor_pointer()
      .when(a.focused, (el) => el.bg(withAlpha(t.foreground, "0f")))
      .hover((s) => s.bg(withAlpha(t.foreground, "17")))
      .on_hover((h, cx) => {
        const next = h ? a.address : (this.hoverAgent === a.address ? null : this.hoverAgent);
        if (next !== this.hoverAgent) { this.hoverAgent = next; cx.notify(); }
      })
      .on_click(() => run("pane.focus", { pane: a.pane }))
      .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); toggleUnread(a.address); cx.notify(); })
      .when(Boolean(pic), (el) => el.child(pic))
      .child(div().flex_1().min_w(0).truncate().text_size(13).text_color(idle ? t.muted : t.foreground).child(this.name(a)))
      .when(subs.length > 0, (el) => el.child(this.foldButton(a, subs, t)))
      .when(Boolean(when), (el) => el.child(div().flex_none().text_size(TEXT.caption).text_color(t.dim).child(duration(this.now - when))))
      .when(hovered && !showUnreadDot, (el) => el.child(unreadBtn(false)))
      .child(showUnreadDot ? unreadBtn(true) : statusMark(t, st));
  }

  // An agent's own status, or "blocked" when one of its folded sub-agents needs you.
  shownStatus(a, subs) {
    const hidden = this.folded.has(a.address) && subs.some((s) => kidStatus(s.t, this.view.status) === "blocked");
    return hidden ? "blocked" : a.status;
  }

  // The sub-agents' chevron; folded, their count in the most urgent one's color.
  foldButton(a, subs, t) {
    const open = !this.folded.has(a.address);
    const top = urgent(subs.map((s) => kidStatus(s.t, this.view.status)));
    return h_flex()
      .id(`sa-fold-${a.address}`)
      .h(18)
      .px(3)
      .gap(3)
      .flex_none()
      .items_center()
      .rounded(4)
      .text_size(TEXT.caption)
      .text_color(open ? t.dim : (t[top] ?? t.dim))
      .tooltip(open ? "Hide sub-agents" : `Show ${subs.length} sub-agent${subs.length === 1 ? "" : "s"}`)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        this.toggle(a.address, cx);
      })
      .child(Icon(`chevron-${open ? "down" : "right"}`, 11))
      .when(!open, (el) => el.child(String(subs.length)));
  }

  subRow(s, t, indent) {
    const k = s.t;
    const st = kidStatus(k, this.view.status);
    const pic = icon(k.program, 13, t.foreground);
    const on = k.address === this.shown;
    return h_flex()
      .id(`sa-sub-${k.address}`)
      .h(24)
      .mx(4)
      .flex_none()
      .pl(Math.max(4, indent - 4))
      .pr(0)
      .items_center()
      .rounded(RADIUS.row)
      .cursor_pointer()
      .when(on, (el) => el.bg(withAlpha(t.foreground, "0f")))
      .hover((x) => x.bg(withAlpha(t.foreground, "17")))
      .on_click(() => this.open(k.address))
      .children(s.lines.map((l) => this.line(l, t)))
      .when(Boolean(pic), (el) => el.child(div().flex_none().mr(7).opacity(0.85).child(pic)))
      .child(div().flex_1().min_w(0).truncate().text_size(TEXT.small)
        .text_color(on || st === "blocked" ? t.foreground : t.muted)
        .child(k.name || k.template || k.program?.name || k.address))
      .child(statusMark(t, st));
  }

  // One tree column: │ runs through, ├ runs through with an elbow, └ ends in one.
  line(l, t) {
    const col = div().relative().w(11).h(24).mr(6).flex_none();
    if (!l) return col;
    const through = div().absolute().left(0).top(0).bottom(0).border_l(1.5).border_color(t.input);
    const elbow = div().absolute().left(0).top(0).w(9).h(12).border_l(1.5).border_b(1.5).rounded_bl(6).border_color(t.input);
    if (l === "│") return col.child(through);
    if (l === "├") return col.child(through).child(elbow);
    return col.child(elbow);
  }
}

// Turns agents in spaces on or off; the footer's count follows the same flag.
export function setInlineAgents(on) {
  setShared(INLINE_KEY, on);
}

// Spaces' ids, for counting everything (the footer).
export const allSpaceIds = () => spaces().map((s) => s.id);
