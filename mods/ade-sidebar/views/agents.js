// Agent presentation shared by the spaces list and the footer: icons, labels,
// status marks and elapsed time. The agents panel that used to sit below the
// spaces list is gone; agents show under their space.

import { div, image, svg } from "gpui-kit";
import { panes, spaces } from "herdr";
import { TEXT, Icon } from "./ui.js";
const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}]+/u, "").trim();

export function title(tab, l) {
  const prog = l?.program?.name;
  const live = clean(l?.title);
  const telling =
    live &&
    live !== prog &&
    !/^[~/]|^[A-Za-z]:\\/.test(live) &&
    !live.includes("@") &&
    live.toLowerCase() !== l?.program?.key;
  return tab.name === prog && telling ? live : tab.name;
}

export const RANK = { blocked: 4, done: 3, working: 2, idle: 1 };
// A sub-agent without a pane isn't in agents(): its raw word, error counting as
// blocked. It's never done: it reports to its parent, and the parent's done is the news.
export const kidStatus = (k, listed) => {
  const s = listed.get(k.address) ?? k.status;
  return s === "error" ? "blocked" : s === "done" ? "idle" : s;
};

export function duration(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 1) return "<1m";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

// The agent's icon from the app's program table: a one-color glyph or a picture.
export function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint
    ? svg(p.icon).size(size).flex_none().text_color(color)
    : image(p.icon).w(size).h(size).flex_none();
}

// What a row calls an agent: its tab's title, or failing that its own.
export function agentLabel(spaceList = spaces(), paneList = panes()) {
  const tabsById = new Map();
  for (const s of spaceList) for (const tab of s.tabs ?? []) tabsById.set(tab.id, tab);
  const panesByTab = new Map();
  for (const p of paneList) {
    if (!p.terminal) continue;
    let list = panesByTab.get(p.tab);
    if (!list) { list = []; panesByTab.set(p.tab, list); }
    list.push(p);
  }
  return (a) => {
    const tab = tabsById.get(a.tab);
    if (!tab) return a.title || a.program?.name || "";
    const mine = panesByTab.get(tab.id) ?? [];
    const l = mine.find((p) => p.program?.agent) ?? mine.find((p) => p.focused) ?? mine[0];
    return title(tab, l);
  };
}

// An agent's status mark; compact: a ! for blocked where a header already says "Needs you".
export function statusMark(t, status, compact = false) {
  const a = { status };
  const color = t[a.status] ?? t.dim;
  const slot = (child) => div().w(20).h(20).flex_none().flex().items_center().justify_center().child(child);
  if (a.status === "working")
    return slot(Icon("spinner").size(12).text_color(t.working).spin(900));
  if (a.status === "blocked" && compact)
    return div()
      .size(14)
      .flex_none()
      .rounded(4)
      .bg(t.blocked + "26")
      .text_size(TEXT.avatar)
      .font_bold()
      .text_color(t.blocked)
      .flex()
      .items_center()
      .justify_center()
      .child("!");
  if (a.status === "blocked")
    return div()
      .flex_none()
      .mr(4)
      .px(6)
      .h(18)
      .rounded(6)
      .bg(t.blocked + "26")
      .text_size(TEXT.avatar)
      .font_semibold()
      .text_color(t.blocked)
      .flex()
      .items_center()
      .child("Needs you");
  // Idle: a ring; done: a dot.
  if (a.status === "idle")
    return slot(
      div()
        .size(7)
        .rounded(4)
        .border(1.5)
        .border_color(t.idle ?? t.dim),
    );
  return slot(
    div()
      .size(7)
      .rounded(4)
      .bg(a.status === "done" ? color : t.dim + "00"),
  );
}
