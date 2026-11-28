// The agents fleet: every agent in every space, grouped the way a person triages
// — blocked first, then working, then finished while away, then idle. A row
// focuses its agent, peeks at it without leaving the tab, pins it where the
// space list shows it, or interrupts it. The order shown here is handed to
// Herdr, so Alt+Up / Alt+Down walk the same list.
import { div } from "gpui-kit";
import { v_flex, h_flex, Scrollbar } from "gpui-base";
import { theme, shared, agents, setAgentOrder, run, hc } from "herdr";
import { t } from "../lib/i18n.js";
import { groupAgents, agentOrder } from "../lib/agents.js";
import { icon, dot } from "../lib/ui.js";

const STATUS_LABEL = { blocked: "statusBlocked", working: "statusWorking", done: "statusDone", idle: "statusIdle" };

function glyph(id, th, name, label, onClick) {
  return div().id(id).size(20).flex_none().flex().items_center().justify_center().rounded(4).cursor_pointer()
    .text_color(th.dim).hover((s) => s.bg(th.raised).text_color(th.foreground)).tooltip(label)
    .on_click((e, cx) => { cx.stop_propagation(); onClick(e, cx); })
    .child(icon(name, 12));
}

export class Agents {
  static COMMANDS = ["agents"];

  // The key brings the panel forward; there is nothing to type into.
  command(name, _cx) {
    if (name === "agents") {
      run("layout.show", { id: "panel" });
      run("layout.select", { stack: "panel", child: "agents" });
    }
  }

  init() {
    this.note = null;
    this.sentOrder = null;
  }

  focusAgent(address) {
    this.note = null;
    run("agent.focus", { terminal: address });
  }

  peekAgent(address) {
    this.note = null;
    run("terminal.peek", { terminal: address });
  }

  pinAgent(agent) {
    this.note = null;
    run("terminal.pin", { terminal: agent.address, pinned: !agent.pinned });
  }

  // Stopping is asked of the terminal itself: `hc interrupt` presses its stop key.
  interruptAgent(agent, cx) {
    this.note = null;
    cx.spawn(async (cx) => {
      try {
        const r = await hc(["interrupt", agent.address]);
        if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || `exit ${r.code}`);
      } catch (e) { this.note = String(e?.message ?? e); }
      finally { cx.notify(); }
    });
  }

  groupHeader(group, th) {
    const spaces = [...new Set(group.agents.map((a) => a.space_name).filter(Boolean))].join(", ");
    return h_flex().h(26).flex_none().px(10).gap(6).items_center()
      .when(Boolean(dot(group.status, th)), (el) => el.child(dot(group.status, th)))
      .child(div().flex_1().min_w(0).truncate().text_size(11).font_semibold().text_color(th.dim)
        .child(`${t(STATUS_LABEL[group.status] ?? "statusIdle")} · ${group.agents.length}`))
      .when(group.status === "blocked", (el) => el.child(div().flex_none().text_size(10.5).text_color(th.blocked).child(t("needsYou"))))
      .when(group.status === "working" && Boolean(spaces), (el) => el.child(div().flex_none().text_size(10.5).text_color(th.dim).child(spaces)));
  }

  agentRow(agent, th) {
    const app = agent.app ?? agent.program?.name ?? t("agentUnknown");
    return h_flex().id(`agent-${agent.address}`).h(30).flex_none().mx(4).px(6).gap(6).items_center().rounded(4).cursor_pointer()
      .when(agent.focused, (el) => el.bg(th.selected)).hover((s) => s.bg(th.hover)).tooltip(agent.address)
      .on_click(() => this.focusAgent(agent.address))
      .child(dot(agent.status, th) ?? div().size(7).flex_none())
      .child(div().flex_none().max_w(130).truncate().text_color(th.foreground).child(agent.tab_name ?? agent.address))
      .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(th.dim).child(`${app} · ${agent.space_name ?? ""}`))
      .when(agent.pinned, (el) => el.child(icon("check", 12).text_color(th.ansi2)))
      .child(glyph(`agent-peek-${agent.address}`, th, "columns", t("peekAgent"), () => this.peekAgent(agent.address)))
      .child(glyph(`agent-pin-${agent.address}`, th, "sidebar", agent.pinned ? t("unpinAgent") : t("pinAgent"), (_e, cx) => this.pinAgent(agent, cx)))
      .when(agent.status === "working" || agent.status === "blocked",
        (el) => el.child(glyph(`agent-stop-${agent.address}`, th, "x", t("interruptAgent"), (_e, cx) => this.interruptAgent(agent, cx))));
  }

  render(cx) {
    const th = theme();
    shared("herdr-ade.locale");
    const list = agents(), groups = groupAgents(list);
    // Alt+Up / Alt+Down follow what this panel shows; an empty fleet clears the
    // order, or navigation keeps walking addresses that are gone.
    const order = agentOrder(list), key = order.join(",");
    if (key !== this.sentOrder) { this.sentOrder = key; setAgentOrder(order); }
    const running = list.filter((agent) => agent.address).length;
    const attention = groups.find((group) => group.status === "blocked")?.agents.length ?? 0;
    const rows = groups.flatMap((group) => [this.groupHeader(group, th), ...group.agents.map((agent) => this.agentRow(agent, th))]);
    return v_flex().id("agents").size_full().min_h(0).bg(th.background).text_color(th.foreground).text_size(13)
      .child(h_flex().h(36).flex_none().px(10).gap(8).items_center().border_b(1).border_color(th.border)
        .child(icon("terminal", 14).text_color(th.muted))
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(th.muted).child(t("agentsTitle")))
        .child(div().text_size(11).text_color(attention ? th.blocked : th.dim).child(String(attention || running))))
      .child(div().flex_1().min_h(0).relative()
        .child(v_flex().id("agents-list").absolute().inset_0().overflow_y_scroll().py(2).children(rows)
          .when(!rows.length, (el) => el.child(div().p(10).text_size(12).text_color(th.dim).child(t("noAgents")))))
        .child(Scrollbar.vertical("agents-list").absolute().inset_0()))
      .when(Boolean(this.note), (el) => el.child(div().px(12).py(6).text_size(11).text_color(th.ansi1).child(this.note)));
  }
}
