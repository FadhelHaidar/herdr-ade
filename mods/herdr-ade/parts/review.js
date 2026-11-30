// The review queue: comments collected in the diff dialog, per repo, kept in
// shared state. They can go to a running agent as its next message (`hc send`),
// or to the clipboard in herdr-ade's format when nobody is running.
import { div } from "gpui-kit";
import { v_flex, h_flex, Scrollbar } from "gpui-base";
import { props, theme, shared, closeOverlay, agents } from "herdr";
import { t } from "../lib/i18n.js";
import { button, icon, dot } from "../lib/ui.js";
import { pickAgent } from "../lib/agents.js";
import { sendToAgent } from "../lib/scm.js";
import { reviewList, setReviewList } from "./diff.js";

const block = (text) => String(text ?? "").replace(/\r\n/g, "\n").replace(/\n+$/, "");
// Selected code may itself contain a fence; the prompt's fence has to be longer
// than any run of backticks inside it, or the message arrives truncated.
const fence = (text) => {
  const longest = Math.max(0, ...(String(text).match(/`+/g) ?? []).map((run) => run.length));
  return "`".repeat(Math.max(3, longest + 1));
};

export function formatForAgent(comments) {
  return [
    "Please address these review comments:",
    "",
    ...comments.flatMap((c, i) => [
      `${i + 1}. ${c.file}:${c.range}`,
      "Selected diff:",
      `${fence(c.code)}diff`,
      block(c.code) || "(no selected text available)",
      fence(c.code),
      "Comment:",
      block(c.body),
      "",
    ]),
  ].join("\n");
}

export class Review {
  init(p) {
    this.root = p.root;
    this.target = null;
    this.busy = false;
    this.error = null;
  }

  // Sends the queue into the chosen agent's terminal, then clears it.
  send(cx) {
    const list = reviewList(this.root), target = pickAgent(agents(), this.target);
    if (!list.length || !target || this.busy) return;
    this.busy = true; this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        this.target = target;
        await sendToAgent(target, formatForAgent(list));
        setReviewList(this.root, []);
        closeOverlay(props().overlay);
      } catch (e) {
        this.error = t("sendFailed", { error: String(e?.message ?? e) });
      } finally { this.busy = false; cx.notify(); }
    });
  }

  // The agents a review can go to, as chips; the chosen one is filled in.
  agentRow(th, list) {
    // Which chip looks chosen is a render-time read; the choice itself changes
    // only in `send` or on a click, never as a side effect of drawing.
    const chosen = pickAgent(list, this.target);
    return h_flex().px(18).py(8).gap(6).items_center().border_t(1).border_color(th.border)
      .child(div().flex_none().text_size(11).text_color(th.dim).child(t("reviewAgent")))
      .children(list.filter((agent) => agent.address).map((agent) => {
        const on = agent.address === chosen;
        const chipId = `review-agent-${String(agent.address).replace(/[^A-Za-z0-9_-]/g, "_")}`;
        return h_flex().id(chipId).h(22).flex_none().px(8).gap(5).items_center().rounded(5).cursor_pointer()
          .border_1().border_color(on ? th.solid : th.input).bg(on ? th.raised : th.background)
          .hover((s) => s.bg(th.hover)).tooltip(agent.address)
          .on_click((_e, cx) => { this.target = agent.address; cx.notify(); })
          .when(Boolean(dot(agent.status, th)), (el) => el.child(dot(agent.status, th)))
          .child(div().flex_none().text_size(11.5).text_color(on ? th.foreground : th.muted).child(`${agent.tab_name} · ${agent.app ?? agent.program?.name ?? ""}`));
      }))
      .when(!list.some((agent) => agent.address), (el) => el.child(div().text_size(11.5).text_color(th.dim).child(t("noAgent"))));
  }

  copy(cx, clear) {
    const list = reviewList(this.root);
    if (!list.length) return;
    cx.write_to_clipboard(formatForAgent(list));
    if (clear) setReviewList(this.root, []);
    this.copied = true;
    cx.notify();
    if (clear) closeOverlay(props().overlay);
  }

  render() {
    const th = theme();
    shared("herdr-ade.review"); shared("herdr-ade.locale");
    const list = reviewList(this.root), running = agents();
    return v_flex().size_full().bg(th.popover).text_color(th.foreground).text_size(13)
      .child(h_flex().px(18).pt(16).pb(10).gap(8).items_center().border_b(1).border_color(th.border)
        .child(icon("message", 15).text_color(th.muted))
        .child(div().flex_1().text_size(15).font_semibold().child(t("reviewTitle", { count: list.length }))))
      .child(div().flex_1().min_w(0).min_h(0).relative()
        .child(v_flex().id("review-list").absolute().inset_0().p(14).gap(10).overflow_y_scroll()
          .children(list.map((c, i) => v_flex().id(`rc-${i}`).flex_none().p(10).gap(6).rounded(8).border_1().border_color(th.border)
            .child(h_flex().gap(8).items_center()
              .child(div().flex_1().min_w(0).truncate().text_size(12).font_semibold().child(`${c.file}:${c.range}`))
              .child(div().id(`rc-del-${i}`).size(22).flex().items_center().justify_center().rounded(5).cursor_pointer().text_color(th.dim)
                .hover((s) => s.bg(th.hover).text_color(th.ansi1))
                .on_click((_e, cx) => { setReviewList(this.root, list.filter((_x, j) => j !== i)); cx.notify(); })
                .child(icon("x", 12))))
            .child(div().p(8).rounded(6).bg(th.raised).font_family("JetBrains Mono").text_size(11.5).text_color(th.muted)
              .children(block(c.code).split("\n").slice(0, 12).map((l) => div().truncate().child(l || " "))))
            .child(div().child(c.body))))
          .when(!list.length, (el) => el.child(div().text_color(th.dim).child(t("reviewEmpty")))))
        .child(Scrollbar.vertical("review-list").absolute().inset_0()))
      .child(this.agentRow(th, running))
      .child(h_flex().px(18).py(12).gap(8).items_center().border_t(1).border_color(th.border)
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(this.error ? th.ansi1 : th.dim).child(this.error ?? (this.copied ? t("copied") : "")))
        .child(button("close", th, t("close"), () => closeOverlay(props().overlay)))
        .child(button("copy", th, h_flex().gap(6).items_center().child(icon("copy", 13)).child(t("copyForAgent")), (_e, cx) => this.copy(cx, false), { disabled: !list.length }))
        .child(button("send", th, this.busy ? t("sending") : t("sendToAgent"), (_e, cx) => this.send(cx), { primary: true, disabled: !list.length || !pickAgent(running, this.target) || this.busy })));
  }
}
