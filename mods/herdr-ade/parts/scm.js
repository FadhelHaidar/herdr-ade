// The Source Control panel: the index the way VS Code draws it — staged and
// working-tree sections, total +/- line stats, a commit box that commits what
// is staged, and the branch's sync row (behind/ahead with Fetch, Pull, Push).
// Clicking a row opens the diff in the main panel (reusing one Diff tab per
// space); row actions open the file in the editor, open the full diff dialog,
// stage, unstage, and discard working-tree changes after a second click.
import { div, image } from "gpui-kit";
import { v_flex, h_flex, HoverCard, InputState, Input, TextareaState, Textarea, Scrollbar, v_virtual_list } from "gpui-base";
import { theme, settings, shared, layout, openOverlay, panes, watchFolder, checking } from "herdr";
import { t, locale } from "../lib/i18n.js";
import { fileIcon } from "../lib/fileIcons.js";
import { readStatus, readDiffStat, readGraphCached, readLocalOnlyCached, readAheadBehind, invalidate, paused, poll } from "../lib/repoCache.js";
import { assignLanes } from "../lib/graph.js";
import { stage, stageAll, unstage, unstageAll, commitStaged, discardWorktree, fetch, pull, push, listStashes, stashPush, stashApply, stashPop, stashDrop } from "../lib/scm.js";
import { here, repoOf } from "../lib/git.js";
import { openFile, openDiffTab } from "../lib/editor.js";
import { icon, badge, find } from "../lib/ui.js";
import { iconSize, radius, space, type } from "../lib/tokens.js";

// The folder on its machine, like the top bar's key: a space object's own
// timestamps change constantly, so JSON.stringify(here()) never settles.
const contextKey = () => {
  const { cwd, on } = here();
  return `${on ?? ""}:${cwd ?? ""}`;
};
const pathsOf = (entry) => (entry.from ? [entry.from, entry.path] : [entry.path]);

// The graph rows: one 22 px line each, lanes drawn 10 px apart at the left.
const LANE_W = 10, GRAPH_ROW = 22, GRAPH_MIN = 90, PAGE_MIN = 260, WATCH_DEBOUNCE_MS = 300;
// The commit hover card: the body is capped so the card describes a bounded
// element, and the last rows open it upward where there is no room below.
const CARD_BODY_LINES = 10, CARD_BODY_CHARS = 500, CARD_ABOVE_ROWS = 4;
// A failed sync prints 20+ lines of git hints; the strip scrolls past this.
const NOTE_MAX_H = 120;
// Below this panel width a row's two-to-four action glyphs (20 px each, plus
// gaps) and the dim folder path crowd out the file name, so the name keeps the
// width and the actions wait for the row under the pointer.
const NARROW_ROW_PX = 300;
const WATCH_ECHO_MS = 800;
// The commit body a hover card shows: at most CARD_BODY_LINES lines and
// CARD_BODY_CHARS characters, plus how many lines were left out. `null` for an
// empty body, so the card omits the block entirely.
export function commitBodyPreview(body) {
  const text = String(body ?? "").trim();
  if (!text) return null;
  const all = text.split(/\r?\n/);
  const kept = text.slice(0, CARD_BODY_CHARS).split(/\r?\n/).slice(0, CARD_BODY_LINES);
  const shown = kept.join("\n").trimEnd();
  if (!shown) return null;
  const lines = shown.split(/\r?\n/);
  const partial = lines[lines.length - 1].length < (all[lines.length - 1] ?? "").length;
  const more = Math.max(0, all.length - lines.length) || (partial ? 1 : 0);
  return { shown, more };
}

const laneColors = (th) => [th.ansi5, th.ansi4, th.ansi6, th.ansi2, th.ansi3, th.ansi1];
// A watcher batch under `.git` may have moved a ref or only updated index/objects.
// Normalize slashes so Windows paths match, keep macOS FSEvents bare `/.git` as refs.
const GIT_ENTRY = /(?:^|\/)\.git(?:\/|$)/;
const GIT_INDEX_NOISE = /\/\.git\/(?:index(?:\.lock)?|objects(?:\/.*)?|COMMIT_EDITMSG|MERGE_MSG|SQUASH_MSG|FETCH_HEAD\.lock|worktrees\/[^/]+\/(?:index(?:\.lock)?|COMMIT_EDITMSG|MERGE_MSG|SQUASH_MSG))$/;

export function classifyWatchBatch(paths) {
  let refs = false;
  let indexOnly = Array.isArray(paths) && paths.length > 0;
  for (const raw of paths ?? []) {
    const p = String(raw).replace(/\\/g, "/");
    const isGit = GIT_ENTRY.test(p);
    const isNoise = isGit && GIT_INDEX_NOISE.test(p);
    if (!isNoise) indexOnly = false;
    if (isGit && !isNoise) refs = true;
  }
  return { refs, indexOnly };
}

const stored = (key, fallback) => {
  try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; }
};
const store = (key, value) => {
  try { localStorage.setItem(key, String(value)); } catch { /* no storage in this host: the panel just forgets */ }
};

// A small square button for a row or a group header.
function glyph(id, th, name, label, onClick) {
  return div().id(id).size(20).flex_none().flex().items_center().justify_center().rounded(radius.tiny).cursor_pointer()
    .text_color(th.dim).hover((s) => s.bg(th.raised).text_color(th.foreground)).tooltip(label)
    .on_click((e, cx) => { cx.stop_propagation(); onClick(e, cx); })
    .child(icon(name, iconSize.inline));
}

// A text chip: the sync row and the commit row.
function chip(id, th, label, onClick, { primary = false, active = false, disabled = false } = {}) {
  const el = div().id(id).h(24).px(space.lg).flex_none().flex().items_center().justify_center().rounded(radius.control).text_size(type.body)
    .border_1().border_color(primary ? th.solid : th.input)
    .bg(primary ? (disabled ? th.raised : th.solid) : active ? th.raised : th.background)
    .text_color(primary ? (disabled ? th.dim : th.solid_foreground) : disabled ? th.dim : th.foreground)
    .child(label);
  if (disabled || !onClick) return el;
  return el.cursor_pointer().hover((s) => s.opacity(0.85)).transition("opacity", 120).on_click(onClick);
}

export class Scm {
  init(p, cx) {
    this.visibilityCheck = p?.isVisible ?? null;
    this.staged = []; this.unstaged = []; this.untracked = []; this.conflicts = [];
    this.stashes = []; this.stashesOpen = stored("scmStashesOpen", "1") !== "0"; this.confirmStash = null;
    this.hasHead = true; this.limited = false; this.sync = { upstream: null, ahead: 0, behind: 0 };
    this.stats = { add: 0, del: 0 };
    this.commits = [];
    // The shown commits no remote has, or `null` when that is not known.
    this.local = null;
    const height = Number(stored("scmGraphHeight", 200));
    this.graphHeight = Number.isFinite(height) && height >= GRAPH_MIN ? height : 200;
    this.graphOpen = stored("scmGraphOpen", "1") !== "0";
    this.drag = null; this.panelHeight = null;
    this.amend = false; this.busy = false; this.loading = false; this.loadingGraph = false;
    this.note = null; this.error = null; this.graphError = null; this.confirm = null; this.hoverRow = null;
    this.root = null; this.on = null; this.context = null; this.focus = null;
    this.branch = null; this.paneBusy = {}; this.wasPaused = paused(); this.pendingRefresh = false;
    this.watchHandle = null; this.watchDebounce = null; this.watched = null; this.watchFailed = null; this.watchGraph = false;
    this.queue = []; this.draining = false; this.drainPromise = null; this.mutationGen = 0; this.refreshGen = 0; this.lastLocalMutationAt = 0;
    this.shown = null; this.needsRefreshOnShow = false; this.graphNeedsRefresh = !this.graphOpen;
    this.repoKnown = false; this.rebuildingInputs = false;
    this.makeInputs();
    if (this.isVisible()) this.refresh(cx);
    else this.needsRefreshOnShow = true;
    this.pollTask = poll(cx, (cx) => {
      if (!this.isVisible()) { this.needsRefreshOnShow = true; return; }
      this.refresh(cx);
    });
  }

  isVisible() {
    if (this.visibilityCheck) return Boolean(this.visibilityCheck());
    const root = layout();
    const panel = find(root, "panel");
    if (!panel) return true;
    if (panel.hidden) return false;
    const stack = find(panel, "panel-body");
    return !stack?.active || stack.active === "scm";
  }

  onHide() {
    this.stopWatch();
    this.needsRefreshOnShow = true;
  }

  stopWatch() {
    this.watchDebounce?.cancel?.();
    this.watchDebounce = null;
    this.watchHandle?.cancel?.();
    this.watchHandle = null;
    this.watched = null;
    this.watchGraph = false;
  }

  close() {
    this.pollTask?.cancel?.();
    this.pollTask = null;
    this.stopWatch();
    this.summaryState?.release();
    this.bodyState?.release();
  }

  snapshotPanes(space) {
    const tabs = new Set((space?.tabs ?? []).map((tab) => tab.id));
    const busy = {};
    for (const pane of panes()) {
      if (!pane.terminal || !tabs.has(pane.tab)) continue;
      busy[pane.pane] = pane.status === "working" || Boolean(pane.program && !(pane.program.shell || pane.program.agent));
    }
    return busy;
  }

  // Invalidates the checkout's cache and refreshes now, or queues one fresh scan
  // if another scan is already in flight (common on WSL/SSH round trips).
  // `refs` is only set when the event can have moved a ref: a branch switch, a
  // finished command, a mutation, a refocus, or a `.git` ref watch batch. A source
  // edit or `.git/index` update keeps the graph and ahead/behind until they expire.
  invalidateAndRefresh(cx, { refs = false, stat = true, untracked = true } = {}) {
    if (refs && !this.graphOpen) this.graphNeedsRefresh = true;
    if (this.root) invalidate(this.root, this.on, { refs, stat, untracked });
    else invalidate();
    if (this.busy || this.loading || this.draining || this.queue.length) {
      this.pendingRefresh = true;
      return;
    }
    this.refresh(cx);
  }

  // React to CLI Git actions (local, WSL and SSH) without waiting for the poll:
  // live branch switches, finished terminal commands, and window refocus.
  detectExternalChanges(cx) {
    let changed = false;
    const { space, branch } = here();
    if (branch !== this.branch) {
      this.branch = branch;
      changed = true;
    }
    const nextBusy = this.snapshotPanes(space);
    for (const [id, busy] of Object.entries(nextBusy)) {
      if (this.paneBusy[id] && !busy) changed = true;
    }
    this.paneBusy = nextBusy;
    const isPaused = paused();
    if (this.wasPaused && !isPaused) changed = true;
    this.wasPaused = isPaused;
    if (changed) this.invalidateAndRefresh(cx, { refs: true });
  }

  watch(root, cx) {
    if (this.on || checking() || !cx.spawn || this.watched === root || this.watchFailed === root) return;
    this.stopWatch();
    this.watched = root;
    const context = this.context;
    cx.spawn(async (cx) => {
      try {
        while (this.context === context && this.watched === root) {
          const handle = watchFolder(root);
          this.watchHandle = handle;
          const batch = await handle;
          if (this.watchHandle === handle) this.watchHandle = null;
          if (this.context !== context || this.watched !== root) break;
          if (!batch?.length) { this.watched = null; break; }
          const { refs, indexOnly } = classifyWatchBatch(batch);
          if (indexOnly && (this.draining || this.queue.length || Date.now() - this.lastLocalMutationAt < WATCH_ECHO_MS)) continue;
          this.watchGraph = this.watchGraph || refs;
          this.watchDebounce?.cancel?.();
          this.watchDebounce = cx.timer.after(WATCH_DEBOUNCE_MS, (nextCx) => {
            this.watchDebounce = null;
            const withRefs = this.watchGraph;
            this.watchGraph = false;
            if (this.context !== context) return;
            if (!this.isVisible()) {
              if (withRefs && !this.graphOpen) this.graphNeedsRefresh = true;
              if (this.root) invalidate(this.root, this.on, { refs: withRefs });
              this.needsRefreshOnShow = true;
              return;
            }
            this.invalidateAndRefresh(nextCx, { refs: withRefs });
          });
        }
      } catch {
        if (this.context === context && this.watched === root) {
          this.watchHandle = null;
          this.watched = null;
          this.watchFailed = root;
        }
      }
    });
  }

  // Placeholders are fixed when an input is made, so they are made again (with
  // what is typed) once the language is known or changes.
  makeInputs() {
    const summary = this.summaryState?.value() ?? "", body = this.bodyState?.value() ?? "";
    this.summaryState?.release(); this.bodyState?.release();
    this.inputLocale = locale();
    this.summaryState = InputState.new({ placeholder: t("summaryPlaceholder"), value: summary });
    this.summaryState.on("change", (_e, cx) => this.typed(cx));
    this.summaryState.on("submit", (_e, cx) => this.commit(cx));
    this.summaryState.on("focus", (_e, cx) => { this.focus = "summary"; cx.notify(); });
    this.summaryState.on("blur", (_e, cx) => { if (this.focus === "summary") this.focus = null; cx.notify(); });
    this.bodyState = TextareaState.new({ placeholder: t("descriptionPlaceholder"), value: body, rows: 3 });
    this.bodyState.on("focus", (_e, cx) => { this.focus = "body"; cx.notify(); });
    this.bodyState.on("blur", (_e, cx) => { if (this.focus === "body") this.focus = null; cx.notify(); });
  }

  typed(cx) {
    const had = Boolean(this.summary?.trim());
    this.summary = this.summaryState.value();
    if (had !== Boolean(this.summary.trim())) cx.notify();
  }

  viewSnapshot() {
    const rowsSig = (list) => list.map((e) => `${e.status}:${e.path}:${e.from ?? ""}`).join("\0");
    const commitsSig = this.commits.map((c) => `${c.hash}:${c.refs.map((r) => `${r.name}${r.head ? "*" : ""}`).join(",")}`).join("\0");
    const stashesSig = this.stashes.map((s) => `${s.ref}:${s.message}:${s.when}`).join("\0");
    // Membership over the shown rows, and the set's size for the `+` in `↑30+`.
    const localSig = this.local ? `${this.commits.map((c) => (this.local.has(c.hash) ? "1" : "0")).join("")}|${this.local.size}` : "-";
    return JSON.stringify([
      this.root ?? "", this.on ?? "", this.branch ?? "", Boolean(this.hasHead), Boolean(this.limited),
      this.error ?? "", this.note ?? "", this.graphError ?? "", Boolean(this.loading && !this.root), Boolean(this.busy),
      rowsSig(this.conflicts), rowsSig(this.staged), rowsSig(this.unstaged), rowsSig(this.untracked),
      Boolean(this.stashesOpen), stashesSig,
      this.sync.upstream ?? "", this.sync.ahead, this.sync.behind,
      this.stats.add, this.stats.del, Boolean(this.graphOpen), commitsSig, localSig,
    ]);
  }

  notifyIfChanged(cx) {
    const snapshot = this.viewSnapshot();
    if (snapshot === this.shown) return false;
    this.shown = snapshot;
    cx.notify();
    return true;
  }

  // Both sides of every change from the shared scan, with the branch's distance.
  refresh(cx) {
    if (this.busy || this.loading || this.draining || this.queue.length) return;
    const { space, cwd, on, branch } = here(), context = contextKey();
    if (context !== this.context) {
      this.stopWatch();
      this.context = context; this.root = null; this.repoKnown = false; this.on = on;
      this.watchFailed = null; this.queue = []; this.mutationGen++;
      this.branch = branch; this.paneBusy = this.snapshotPanes(space); this.pendingRefresh = false;
      this.staged = []; this.unstaged = []; this.untracked = []; this.conflicts = []; this.stashes = [];
      this.error = null; this.graphError = null; this.note = null; this.confirm = null; this.confirmStash = null; this.commits = []; this.local = null;
      this.sync = { upstream: null, ahead: 0, behind: 0 };
      this.stats = { add: 0, del: 0 };
      this.shown = null; this.graphNeedsRefresh = !this.graphOpen;
    } else {
      this.branch = branch;
    }
    if (!cwd) return;
    this.loading = true;
    const rGen = ++this.refreshGen;
    const gen = this.mutationGen;
    cx.spawn(async (cx) => {
      try {
        let top = this.repoKnown ? this.root : null;
        if (!this.repoKnown) {
          const repo = await repoOf(cwd, on).catch(() => null);
          if (contextKey() !== context || this.refreshGen !== rGen) return;
          top = repo?.top ?? null;
          this.root = top; this.on = on; this.repoKnown = Boolean(top);
        }
        if (!top) {
          this.root = null; this.stats = { add: 0, del: 0 }; this.error = t("notGit");
          this.notifyIfChanged(cx);
          return;
        }
        this.watch(top, cx);
        // Paint status as soon as it resolves instead of waiting behind slower
        // sync, stat, and log reads; update each secondary section as it lands.
        const statusTask = readStatus(top, on);
        const statusDone = statusTask.then((status) => {
          if (contextKey() !== context || this.refreshGen !== rGen || this.mutationGen !== gen) return;
          this.staged = status.staged; this.unstaged = status.unstaged;
          this.untracked = status.untracked; this.conflicts = status.conflicts;
          this.hasHead = status.hasHead; this.limited = status.limited;
          this.error = null;
          this.notifyIfChanged(cx);
        });
        const syncDone = readAheadBehind(top, on)
          .catch(() => ({ upstream: null, ahead: 0, behind: 0 }))
          .then((sync) => {
            if (contextKey() !== context || this.refreshGen !== rGen) return;
            this.sync = sync;
            this.notifyIfChanged(cx);
          });
        const statsDone = readDiffStat(top, on, statusTask)
          .catch(() => ({ add: 0, del: 0 }))
          .then((stats) => {
            if (contextKey() !== context || this.refreshGen !== rGen) return;
            this.stats = stats;
            this.notifyIfChanged(cx);
          });
        const stashesDone = listStashes(top, on)
          .catch(() => [])
          .then((stashes) => {
            if (contextKey() !== context || this.refreshGen !== rGen) return;
            this.stashes = stashes;
            if (this.confirmStash && !stashes.some((s) => s.ref === this.confirmStash)) this.confirmStash = null;
            this.notifyIfChanged(cx);
          });
        if (!this.graphOpen) this.graphNeedsRefresh = true;
        else this.graphNeedsRefresh = false;
        const graphDone = this.graphOpen
          ? this.loadGraph(top, on).then(({ log, err, local }) => {
            if (contextKey() !== context || this.refreshGen !== rGen) return;
            this.commits = assignLanes(log);
            this.local = local;
            this.graphError = err;
            this.notifyIfChanged(cx);
          })
          : null;
        await Promise.all([statusDone, syncDone, statsDone, stashesDone, ...(graphDone ? [graphDone] : [])]);
      } catch (e) {
        if (contextKey() === context && this.refreshGen === rGen) {
          this.error = String(e?.message ?? e);
          this.notifyIfChanged(cx);
        }
      } finally {
        if (this.refreshGen === rGen) {
          this.loading = false;
          if (this.pendingRefresh && !this.busy && !this.draining && !this.queue.length) {
            this.pendingRefresh = false;
            this.refresh(cx);
          }
          this.notifyIfChanged(cx);
        }
      }
    });
  }

  // The rows and the empty-dot marker together. A failed marker read is
  // silence; a failed log read is the section's own error line, never the
  // panel's.
  async loadGraph(root, on) {
    const [graph, local] = await Promise.all([
      readGraphCached(root, on)
        .then((log) => ({ log, err: null }), (e) => ({ log: [], err: String(e?.message ?? e) })),
      readLocalOnlyCached(root, on).catch(() => null),
    ]);
    return { ...graph, local };
  }

  // Shown commits no remote has, and whether local history runs past the window.
  localCount() {
    if (!this.local) return { count: 0, more: false };
    const count = this.commits.filter((c) => this.local.has(c.hash)).length;
    return { count, more: this.local.size > count };
  }

  refreshGraph(cx) {
    const root = this.root, on = this.on, context = this.context;
    if (!root || this.loadingGraph) return;
    this.loadingGraph = true;
    this.graphNeedsRefresh = false;
    cx.spawn(async (cx) => {
      try {
        const { log, err, local } = await this.loadGraph(root, on);
        if (contextKey() !== context || this.root !== root) return;
        this.commits = assignLanes(log);
        this.local = local;
        this.graphError = err;
        this.notifyIfChanged(cx);
      } finally {
        this.loadingGraph = false;
      }
    });
  }

  openMainDiff(entry, section) {
    if (!this.root) return;
    const opened = openDiffTab({
      space: here().space?.id, root: this.root, on: this.on,
      file: entry.path, staged: section === "conflict" ? null : section === "staged",
      status: entry.status === "?" ? "A" : entry.status,
      fresh: entry.status === "?",
      from: entry.from ?? null,
    });
    if (!opened) this.openDiff(entry);
  }

  // One heavy action at a time (commit, sync, discard); stage/unstage use the
  // non-blocking optimistic queue below.
  act(cx, work, invalidateOpts = { refs: true, stat: true, untracked: true }) {
    if (this.busy) return;
    const context = contextKey();
    this.busy = true;
    this.mutationGen++;
    this.refreshGen++;
    this.note = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        if (this.drainPromise) await this.drainPromise.catch(() => {});
        await work();
      } catch (e) { if (contextKey() === context) this.note = String(e?.message ?? e); }
      finally {
        this.busy = false; this.loading = false; this.pendingRefresh = false;
        if (invalidateOpts.refs && !this.graphOpen) this.graphNeedsRefresh = true;
        if (this.root) invalidate(this.root, this.on, invalidateOpts);
        this.refresh(cx);
        cx.notify();
      }
    });
  }

  toggleStashes(cx) {
    this.stashesOpen = !this.stashesOpen;
    store("scmStashesOpen", this.stashesOpen ? "1" : "0");
    this.notifyIfChanged(cx);
  }

  doStashPush(cx) {
    if (!this.root || this.busy) return;
    if (!(this.staged.length + this.unstaged.length + this.untracked.length)) return;
    const msg = this.summaryState?.value().trim() ?? "";
    this.act(cx, async () => {
      await stashPush(this.root, this.on, msg);
      if (msg && this.summaryState) {
        this.summaryState.set_value("");
        this.summary = "";
      }
    });
  }

  doStash(kind, ref, cx) {
    if (!this.root || this.busy) return;
    if (kind === "drop" && this.confirmStash !== ref) {
      this.confirmStash = ref;
      cx.notify();
      return;
    }
    this.confirmStash = null;
    this.act(cx, async () => {
      if (kind === "apply") await stashApply(this.root, this.on, ref);
      else if (kind === "pop") await stashPop(this.root, this.on, ref);
      else await stashDrop(this.root, this.on, ref);
    });
  }

  stashesHeader(th) {
    return h_flex().id("scm-stashes-header").h(26).flex_none().px(space.md).gap(space.sm).items_center().cursor_pointer()
      .hover((s) => s.bg(th.hover))
      .on_click((_e, cx) => this.toggleStashes(cx))
      .child(icon(this.stashesOpen ? "chevron-down" : "chevron-right", iconSize.inline).text_color(th.dim))
      .child(div().flex_1().min_w(0).truncate().text_size(type.meta).font_semibold().text_color(th.dim)
        .child(`${t("stashes").toUpperCase()} · ${this.stashes.length}`));
  }

  stashRow(stash, th) {
    const arming = this.confirmStash === stash.ref;
    const action = (id, label, danger, click) => div().id(id).h(18).px(space.sm).flex_none().flex().items_center().rounded(radius.tiny).cursor_pointer()
      .text_size(type.meta).text_color(danger ? (arming ? th.ansi1 : th.dim) : th.muted)
      .when(danger && arming, (e) => e.bg(th.ansi1 + "18"))
      .hover((s) => s.bg(th.raised).text_color(danger ? th.ansi1 : th.foreground))
      .on_click((_e, cx) => { cx.stop_propagation(); click(cx); })
      .child(label);
    return h_flex().id(`scm-stash-${stash.ref}`).h(26).flex_none().mx(space.sm).px(space.sm).gap(space.sm).items_center().rounded(radius.control)
      .hover((s) => s.bg(th.hover))
      .on_hover((h, cx) => {
        if (!h && this.confirmStash === stash.ref) { this.confirmStash = null; cx.notify(); }
      })
      .child(div().flex_none().text_size(type.meta).text_color(th.dim).child(stash.ref))
      .child(div().flex_1().min_w(0).truncate().text_color(th.foreground).tooltip(`${stash.message}${stash.when ? ` · ${stash.when}` : ""}`).child(stash.message))
      .when(Boolean(stash.when) && !arming, (el) => el.child(div().flex_none().max_w(64).truncate().text_size(type.meta).text_color(th.dim).child(stash.when)))
      .child(action(`scm-stash-apply-${stash.ref}`, t("stashApply"), false, (cx) => this.doStash("apply", stash.ref, cx)))
      .child(action(`scm-stash-pop-${stash.ref}`, t("stashPop"), false, (cx) => this.doStash("pop", stash.ref, cx)))
      .child(action(`scm-stash-drop-${stash.ref}`, arming ? t("stashDropConfirm") : t("stashDrop"), true, (cx) => this.doStash("drop", stash.ref, cx)));
  }

  enqueue(cx, work) {
    const context = this.context, root = this.root, on = this.on, hasHead = this.hasHead;
    this.mutationGen++;
    this.note = null;
    this.queue.push({ context, root, on, hasHead, work });
    cx.notify();
    this.drainQueue(cx);
  }

  drainQueue(cx) {
    if (this.draining || !this.queue.length) return;
    this.draining = true;
    let resolveDrain;
    this.drainPromise = new Promise((resolve) => { resolveDrain = resolve; });
    cx.spawn(async (cx) => {
      let lastJob = null, failed = false;
      try {
        while (this.queue.length) {
          const job = this.queue.shift();
          if (contextKey() !== job.context) { this.queue.length = 0; break; }
          lastJob = job;
          await job.work();
        }
      } catch (e) {
        failed = true;
        this.queue.length = 0;
        if (lastJob && contextKey() === lastJob.context) this.note = String(e?.message ?? e);
      } finally {
        this.lastLocalMutationAt = Date.now();
        this.draining = false;
        this.drainPromise = null;
        resolveDrain?.();
        if (lastJob && contextKey() === lastJob.context) {
          if (lastJob.root) invalidate(lastJob.root, lastJob.on, { refs: false, stat: !lastJob.hasHead, untracked: false });
          if (!this.busy) {
            if (this.loading) this.pendingRefresh = true;
            else this.refresh(cx);
          }
          if (failed) cx.notify();
        }
      }
    });
  }

  openPath(entry, cx) {
    if (!this.root) return;
    openFile(cx, { space: here().space?.id, path: `${this.root}/${entry.path}`, on: this.on, root: this.root });
  }

  openDiff(entry) {
    openOverlay({ mod: "herdr-ade", kind: "dialog", width: 0.92, height: 0.88, props: { part: "diff", tab: "changes", file: entry.path } });
  }

  // A graph row or the section's clock: the main-panel Diff tab, on History,
  // at that commit's files when one was picked.
  openCommit(commit) {
    if (!this.root) return;
    const pick = { root: this.root, on: this.on, commit: commit.hash, tab: "history" };
    if (!openDiffTab({ space: here().space?.id, ...pick })) this.openDiffDialog(pick);
  }

  openHistory() {
    if (!this.root) return;
    const pick = { root: this.root, on: this.on, tab: "history" };
    if (!openDiffTab({ space: here().space?.id, ...pick })) this.openDiffDialog(pick);
  }

  openDiffDialog({ root, on, commit, tab }) {
    openOverlay({ mod: "herdr-ade", kind: "dialog", width: 0.92, height: 0.88, props: { part: "diff", root, on, tab, ...(commit ? { commit } : {}) } });
  }

  toggleGraph(cx) {
    this.graphOpen = !this.graphOpen;
    store("scmGraphOpen", this.graphOpen ? "1" : "0");
    if (this.graphOpen && this.root && (this.graphNeedsRefresh || !this.commits.length)) this.refreshGraph(cx);
    cx.notify();
  }

  // The divider above the graph: a press starts the drag, the window's moves
  // follow it (so it keeps working past the 5 px handle), the release saves.
  startDrag(e, cx) {
    cx.stop_propagation();
    this.drag = { startY: e.position.y, startHeight: this.graphHeight };
    cx.notify();
  }

  dragTo(e, cx) {
    if (!this.drag) return;
    // A release outside the window never reaches the panel: a move with no
    // button held ends the drag instead of letting it follow the pointer.
    if (e.pressed_button !== "left") { this.endDrag(cx); return; }
    const max = Math.max(GRAPH_MIN, (this.panelHeight ?? 900) - PAGE_MIN);
    const height = Math.round(Math.min(max, Math.max(GRAPH_MIN, this.drag.startHeight + this.drag.startY - e.position.y)));
    if (height === this.graphHeight) return;
    this.graphHeight = height;
    cx.notify();
  }

  endDrag(cx) {
    if (!this.drag) return;
    this.drag = null;
    store("scmGraphHeight", this.graphHeight);
    cx.notify();
  }

  stageEntry(entry, cx) {
    if (!this.root || this.busy) return;
    const root = this.root, on = this.on;
    this.unstaged = this.unstaged.filter((e) => e.path !== entry.path);
    if (entry.status === "?") this.untracked = this.untracked.filter((e) => e.path !== entry.path);
    if (!this.staged.some((e) => e.path === entry.path)) {
      this.staged = [...this.staged, { path: entry.path, status: entry.status === "?" ? "A" : entry.status, ...(entry.from ? { from: entry.from } : {}) }];
    }
    if (this.confirm === `worktree:${entry.path}`) this.confirm = null;
    this.enqueue(cx, () => stage(root, on, pathsOf(entry)));
  }

  unstageEntry(entry, cx) {
    if (!this.root || this.busy) return;
    const root = this.root, on = this.on, hasHead = this.hasHead;
    this.staged = this.staged.filter((e) => e.path !== entry.path);
    if (entry.status === "A") {
      this.unstaged = this.unstaged.filter((e) => e.path !== entry.path);
      if (!this.untracked.some((e) => e.path === entry.path)) {
        this.untracked = [...this.untracked, { path: entry.path, status: "?" }];
      }
    } else if (!this.unstaged.some((e) => e.path === entry.path)) {
      this.unstaged = [...this.unstaged, { path: entry.path, status: entry.status, ...(entry.from ? { from: entry.from } : {}) }];
    }
    this.enqueue(cx, () => unstage(root, on, pathsOf(entry), hasHead));
  }

  stageEverything(cx) {
    if (!this.root || this.busy) return;
    const root = this.root, on = this.on;
    const seen = new Set(this.staged.map((e) => e.path));
    const added = [];
    for (const e of this.unstaged) {
      if (!seen.has(e.path)) { seen.add(e.path); added.push({ path: e.path, status: e.status, ...(e.from ? { from: e.from } : {}) }); }
    }
    for (const e of this.untracked) {
      if (!seen.has(e.path)) { seen.add(e.path); added.push({ path: e.path, status: "A" }); }
    }
    this.staged = [...this.staged, ...added];
    this.unstaged = [];
    this.untracked = [];
    this.confirm = null;
    this.enqueue(cx, () => stageAll(root, on));
  }

  unstageEverything(cx) {
    if (!this.root || this.busy) return;
    const root = this.root, on = this.on, hasHead = this.hasHead;
    const seenUnstaged = new Set(this.unstaged.map((e) => e.path));
    const seenUntracked = new Set(this.untracked.map((e) => e.path));
    const nextUnstaged = [...this.unstaged];
    const nextUntracked = [...this.untracked];
    for (const e of this.staged) {
      if (e.status === "A") {
        if (!seenUntracked.has(e.path)) { seenUntracked.add(e.path); nextUntracked.push({ path: e.path, status: "?" }); }
      } else if (!seenUnstaged.has(e.path)) {
        seenUnstaged.add(e.path);
        nextUnstaged.push({ path: e.path, status: e.status, ...(e.from ? { from: e.from } : {}) });
      }
    }
    this.staged = [];
    this.unstaged = nextUnstaged;
    this.untracked = nextUntracked;
    this.enqueue(cx, () => unstageAll(root, on, hasHead));
  }

  syncAction(kind, cx) {
    const root = this.root, on = this.on, upstream = this.sync.upstream;
    this.act(cx, async () => {
      try {
        if (kind === "fetch") await fetch(root, on);
        else if (kind === "pull") await pull(root, on);
        else await push(root, on, upstream);
      } catch (e) { throw new Error(t("syncFailed", { error: String(e?.message ?? e) })); }
    });
  }

  // Discarding asks once: the first click arms the row's button, the second discards.
  discardEntry(entry, cx) {
    const key = `worktree:${entry.path}`;
    if (this.confirm !== key) { this.confirm = key; cx.notify(); return; }
    this.confirm = null;
    const root = this.root, on = this.on;
    this.act(cx, async () => {
      try { await discardWorktree(root, on, entry); }
      catch (e) { throw new Error(t("discardFailed", { error: String(e?.message ?? e) })); }
    }, { refs: false, stat: true, untracked: true });
  }

  commit(cx, andPush = false) {
    const summary = this.summaryState.value().trim();
    if (!summary || !this.staged.length || this.busy || !this.root) return;
    const body = this.bodyState.value().trim(), amend = this.amend;
    const root = this.root, on = this.on, upstream = this.sync.upstream;
    this.act(cx, async () => {
      try { await commitStaged(root, on, { summary, body, amend }); }
      catch (e) { throw new Error(t("commitFailed", { error: String(e?.message ?? e) })); }
      this.summaryState.set_value(""); this.bodyState.set_value(""); this.amend = false;
      if (andPush) {
        try { await push(root, on, upstream); }
        catch (e) { throw new Error(t("pushFailed", { error: String(e?.message ?? e) })); }
      }
    });
  }

  // The layout fixes the panel at 368 px, but a narrow window squeezes it to
  // 220, and the layout's own size is the only width a part can see, so this is
  // read fresh. The commit box reads it too: its three buttons split onto two
  // rows instead of letting the last one clip.
  narrow() {
    const px = find(layout(), "panel")?.size?.px;
    return Number.isFinite(px) && px < NARROW_ROW_PX;
  }

  groupHeader(group, th) {
    const staged = group.section === "staged";
    return h_flex().h(26).flex_none().px(space.md).gap(space.sm).items_center()
      .child(div().flex_1().min_w(0).truncate().text_size(type.meta).font_semibold().text_color(th.dim)
        .child(`${group.title} · ${group.entries.length}`))
      .when(group.section !== "conflict", (el) => el.child(glyph(`scm-all-${group.section}`, th, staged ? "undo" : "plus",
        staged ? t("unstageAllFiles") : t("stageAllFiles"),
        (_e, cx) => (staged ? this.unstageEverything(cx) : this.stageEverything(cx)))));
  }

  entryRow(entry, section, th, { narrow = this.narrow(), dark = Boolean(settings().dark) } = {}) {
    const parts = entry.path.split("/"), name = parts.pop() || entry.path, dir = parts.join("/");
    const rowKey = `${section}:${entry.path}`, arming = this.confirm === rowKey, hovered = this.hoverRow === rowKey;
    const actions = !narrow || hovered || arming;
    const status = section === "conflict" ? "!" : section === "worktree" && entry.status === "?" ? "U" : entry.status;
    const discard = h_flex().id(`scm-discard-${rowKey}`).h(20).px(arming ? 5 : 0).flex_none().items_center().justify_center().rounded(radius.tiny)
      .when(hovered || arming, (el) => el.cursor_pointer().text_color(arming ? th.ansi1 : th.dim)
        .when(arming, (x) => x.bg(th.ansi1 + "14"))
        .hover((s) => s.text_color(th.ansi1)).tooltip(t("discardChanges"))
        .on_click((e, cx) => { cx.stop_propagation(); this.discardEntry(entry, cx); }))
      .when(arming, (el) => el.text_size(type.meta).child(t("discardConfirm")))
      .when(!arming, (el) => el.child(icon("undo", iconSize.inline)));
    const row = h_flex().id(`scm-row-${rowKey}`).h(28).flex_none().mx(space.sm).px(space.md).gap(space.sm).items_center().rounded(radius.control).cursor_pointer()
      .hover((s) => s.bg(th.hover))
      .on_click(() => this.openMainDiff(entry, section))
      .on_hover((h, cx) => {
        const prevHover = this.hoverRow, prevConfirm = this.confirm;
        if (h) this.hoverRow = rowKey;
        else if (this.hoverRow === rowKey) { this.hoverRow = null; if (this.confirm === rowKey) this.confirm = null; }
        if (this.hoverRow !== prevHover || this.confirm !== prevConfirm) cx.notify();
      })
      .child(image(fileIcon(entry.path, false, false, dark)).size(16).flex_none())
      .child(narrow
        ? div().flex_1().min_w(0).truncate().text_color(th.foreground).child(name)
        : div().flex_none().max_w(150).truncate().text_color(th.foreground).child(name))
      .when(!narrow, (el) => el.child(div().flex_1().min_w(0).truncate().text_size(type.meta).text_color(th.dim).child(entry.from ? `← ${entry.from}` : dir)));
    if (actions) {
      row.child(glyph(`scm-open-${rowKey}`, th, "file", t("open"), (_e, cx) => this.openPath(entry, cx)));
      row.child(glyph(`scm-diff-${rowKey}`, th, "maximize", t("viewDiffRow"), () => this.openDiff(entry)));
      if (section === "staged") row.child(glyph(`scm-unstage-${rowKey}`, th, "undo", t("unstageFile"), (_e, cx) => this.unstageEntry(entry, cx)));
      else if (section !== "conflict") {
        row.child(glyph(`scm-stage-${rowKey}`, th, "plus", t("stageFile"), (_e, cx) => this.stageEntry(entry, cx))).child(discard);
      }
    }
    return row.child(badge(status, th));
  }

  // The commit graph under the changed files: a section whose height is dragged
  // by the divider on top of it, and remembered between runs.
  divider(th) {
    return div().id("scm-graph-divider").w_full().h(5).flex_none().cursor_ns_resize()
      .when(Boolean(this.drag), (el) => el.bg(th.accent))
      .hover((s) => s.bg(th.border))
      .on_mouse_down("left", (e, cx) => this.startDrag(e, cx));
  }

  // An unborn branch and a scan that failed both look empty from here; the
  // repo, branch and machine, and git's own words, say which one it is.
  emptyGraph(th) {
    return div().p(space.xl).gap(space.xs)
      .child(div().text_size(type.body).text_color(th.dim).child(t("noCommits")))
      .child(div().text_size(type.meta).text_color(th.dim).child(`${this.branch ?? "?"} · ${this.root ?? "?"} · ${this.on ?? "local"}`))
      .when(Boolean(this.graphError), (row) => row.child(div().text_size(type.meta).text_color(th.ansi1).child(this.graphError)));
  }

  graphSection(th, colors = laneColors(th)) {
    const info = this.localCount();
    const shown = `${info.count}${info.more ? "+" : ""}`;
    // The count is only honest while the rows are: a collapsed section skips the
    // ref refreshes, and `↑3` under a sync row reading `↑0` is worse than nothing.
    const header = h_flex().id("scm-graph-header").h(26).flex_none().px(space.md).gap(space.sm).items_center().cursor_pointer()
      .hover((s) => s.bg(th.hover))
      .on_click((_e, cx) => this.toggleGraph(cx))
      .child(icon(this.graphOpen ? "chevron-down" : "chevron-right", iconSize.inline).text_color(th.dim))
      .child(div().flex_1().min_w(0).truncate().text_size(type.meta).font_semibold().text_color(th.dim)
        .child(this.commits.length ? `${t("graph").toUpperCase()} · ${this.commits.length}` : t("graph").toUpperCase()))
      .when(this.graphOpen && !this.graphNeedsRefresh && info.count > 0, (el) => el
        .child(div().id("scm-graph-unpushed").flex_none().text_size(type.meta).text_color(th.ansi3)
          .tooltip(t("unpushedCount", { count: shown })).child(`↑${shown}`)))
      .child(glyph("scm-graph-history", th, "clock", t("history"), () => this.openHistory()));
    if (!this.graphOpen) return v_flex().flex_none().child(header);
    const list = this.commits.length
      ? v_virtual_list(
          "scm-graph",
          this.commits.length,
          GRAPH_ROW,
          (i) => this.commits[i].hash,
          (range) => this.commits.slice(range.start, range.end).map((commit, offset) => this.commitRow(commit, th, colors, Boolean(this.local?.has(commit.hash)), range.start + offset >= range.end - CARD_ABOVE_ROWS)),
        ).on_item_click((hash) => {
          const c = this.commits.find((x) => x.hash === hash);
          if (c) this.openCommit(c);
        }).absolute().inset_0()
      : div().id("scm-graph").absolute().inset_0().overflow_y_scroll().py(2).child(this.emptyGraph(th));
    return v_flex().flex_none().min_h(0)
      .child(this.divider(th))
      .child(header)
      .child(div().flex_none().h(this.graphHeight).min_h(0).relative()
        .child(list)
        .when(this.commits.length > 0, (el) => el.child(Scrollbar.vertical("scm-graph").viewport_from_layout().absolute().inset_0())));
  }

  // A filled dot is a commit a remote has, an empty one is a commit no remote
  // has. Nothing known (no fetched remote) fills everything, so it claims none.
  // The row is a hover card's trigger: the base layer owns its open state, so
  // nothing here is a handler or retained state (both refused in a list row).
  commitRow(commit, th, colors = laneColors(th), unpushed = false, above = false) {
    const head = commit.refs.find((ref) => ref.head) ?? null;
    const label = head ?? commit.refs.find((ref) => ref.kind !== "remote") ?? null;
    const cell = div().relative().flex_none().w(commit.cols * LANE_W + 4).h(GRAPH_ROW);
    if (unpushed) cell.tooltip(t("notPushed"));
    for (const line of commit.lines) {
      const color = colors[line.c % colors.length] + "80", x = 3 + line.c * LANE_W;
      if (line.top) cell.child(div().absolute().left(x).top(0).w(2).h(GRAPH_ROW / 2).bg(color));
      if (line.bottom) cell.child(div().absolute().left(x).top(GRAPH_ROW / 2).w(2).h(GRAPH_ROW / 2).bg(color));
    }
    for (const c of commit.joins) {
      const left = 3 + Math.min(c, commit.lane) * LANE_W;
      cell.child(div().absolute().left(left).top(GRAPH_ROW / 2 - 1).w(Math.abs(c - commit.lane) * LANE_W + 2).h(2)
        .bg(colors[c % colors.length] + "80"));
    }
    const color = colors[commit.lane % colors.length];
    const dot = div().absolute().left(3 + commit.lane * LANE_W - 3).top(GRAPH_ROW / 2 - 4).size(8).rounded(4);
    cell.child(unpushed ? dot.bg(th.background).border_1().border_color(color) : dot.bg(color));
    const row = h_flex().id(`scm-graph-${commit.short}`).h(GRAPH_ROW).flex_none().mx(space.sm).px(space.sm).gap(space.sm).items_center().rounded(radius.control).cursor_pointer()
      .hover((s) => s.bg(th.hover))
      .child(cell)
      .child(div().flex_1().min_w(0).truncate().text_color(th.foreground).child(commit.subject))
      .when(Boolean(label), (el) => el.child(div().flex_none().max_w(96).truncate().h(15).px(5).flex().items_center().rounded(radius.tiny).text_size(type.meta)
        .bg((label.kind === "tag" ? th.ansi3 : th.ansi5) + "22")
        .text_color(label.kind === "tag" ? th.ansi3 : th.ansi5)
        .child(label.name)))
      .child(div().flex_none().max_w(88).truncate().text_size(type.meta).text_color(th.dim).child(commit.author));
    return HoverCard.new(`scm-graph-tip-${commit.short}`)
      .anchor(above ? "bottom_center" : "top_center").open_delay(2000).close_delay(150)
      .trigger(row)
      .content(this.commitCard(commit, th));
  }

  // The commit's message and where it came from. Described on every layout pass
  // of the visible rows whether the card is open or not, so the body is capped
  // and nothing is drawn twice.
  commitCard(commit, th) {
    const body = commitBodyPreview(commit.body);
    const paragraphs = body ? body.shown.split(/\r?\n\s*\r?\n/).map((p) => p.split(/\r?\n/).join(" ").trim()).filter(Boolean) : [];
    const email = commit.email ? ` <${commit.email}>` : "";
    const meta = [commit.when, commit.date].filter(Boolean).join(" · ");
    const refBadge = (ref) => div().flex_none().h(15).px(5).flex().items_center().rounded(radius.tiny).text_size(type.meta)
      .bg((ref.kind === "tag" ? th.ansi3 : ref.kind === "remote" ? th.muted : th.ansi5) + "22")
      .text_color(ref.kind === "tag" ? th.ansi3 : ref.kind === "remote" ? th.muted : th.ansi5)
      .child(`${ref.head ? "HEAD → " : ""}${ref.name}`);
    const refs = commit.refs ?? [];
    const tail = [commit.short, (commit.parents?.length ?? 0) > 1 ? t("mergeParents", { count: commit.parents.length }) : ""].filter(Boolean).join(" · ");
    return v_flex().max_w(320).gap(space.sm).px(space.md).py(space.sm).rounded(radius.control)
      .border_1().border_color(th.border).bg(th.chrome).shadow_md().text_size(type.meta).text_color(th.foreground)
      .child(div().font_semibold().child(commit.subject ?? ""))
      .when(paragraphs.length > 0, (el) => el.child(v_flex().gap(space.xs).children(paragraphs.map((p) => div().text_color(th.muted).child(p)))))
      .when(Boolean(body) && body.more > 0, (el) => el.child(div().text_color(th.dim).child(t("moreLines", { count: body.more }))))
      .child(div().text_color(th.muted).child(`${commit.author ?? ""}${email}`))
      .when(Boolean(meta), (el) => el.child(div().text_color(th.dim).child(meta)))
      .when(Boolean(commit.committer) && commit.committer !== commit.author,
        (el) => el.child(div().text_color(th.dim).child(t("committedBy", { name: commit.committer }))))
      .child(h_flex().flex_wrap().gap(space.xs).items_center()
        .children(refs.map(refBadge))
        .child(div().text_color(th.dim).child(tail)));
  }

  // The action's error, at the foot of the panel. Git hints run to 20 lines, so
  // the text scrolls under a cap and its clear button stays reachable.
  noteRow(th) {
    return h_flex().flex_none().gap(space.lg).px(space.xl).py(space.md).items_start().border_t(1).border_color(th.border)
      .child(div().id("scm-note").flex_1().min_w(0).max_h(NOTE_MAX_H).overflow_y_scroll()
        .text_size(type.meta).text_color(th.ansi1).child(this.note))
      .child(glyph("scm-note-clear", th, "x", t("clearMessage"), (_e, cx) => { this.note = null; cx.notify(); }));
  }

  field(id, focused, child) {
    const th = theme();
    return div().id(id).w_full().px(space.md).rounded(radius.control).border_1().border_color(focused ? th.accent : th.input).bg(th.background).cursor_text()
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).child(child);
  }

  render(cx) {
    if (!this.isVisible()) {
      if (this.watchHandle) this.stopWatch();
      if (this.context === null || contextKey() !== this.context) this.needsRefreshOnShow = true;
      return div();
    }
    if (this.context === null || contextKey() !== this.context) {
      this.needsRefreshOnShow = false;
      this.refresh(cx);
    } else if (this.needsRefreshOnShow) {
      this.needsRefreshOnShow = false;
      this.refresh(cx);
    } else {
      this.detectExternalChanges(cx);
    }
    const th = theme(), narrow = this.narrow(), dark = Boolean(settings().dark), colors = laneColors(th);
    shared("herdr-ade.locale");
    if (locale() !== this.inputLocale && !this.rebuildingInputs) {
      this.rebuildingInputs = true;
      cx.timer.after(0, (cx) => { this.rebuildingInputs = false; this.makeInputs(); cx.notify(); });
    }
    const staged = this.staged.length, working = this.unstaged.length + this.untracked.length;
    const enabled = Boolean(this.summaryState?.value().trim() && staged && this.root && !this.busy);
    const since = this.sync.upstream ? `${this.sync.upstream}  ↓${this.sync.behind} ↑${this.sync.ahead}` : t("noUpstream");
    const groups = [];
    if (this.conflicts.length) groups.push({ title: t("mergeConflicts"), entries: this.conflicts, section: "conflict" });
    if (this.staged.length) groups.push({ title: t("stagedChanges"), entries: this.staged, section: "staged" });
    if (working) groups.push({ title: t("unstagedChanges"), entries: [...this.unstaged, ...this.untracked], section: "worktree" });
    const rowOpts = { narrow, dark };
    const rows = groups.flatMap((group) => [this.groupHeader(group, th), ...group.entries.map((entry) => this.entryRow(entry, group.section, th, rowOpts))]);
    if (this.stashes.length) {
      rows.push(this.stashesHeader(th));
      if (this.stashesOpen) rows.push(...this.stashes.map((stash) => this.stashRow(stash, th)));
    }
    const canStash = Boolean(this.root && !this.busy && (staged + working > 0));

    const header = h_flex().h(36).flex_none().px(space.md).gap(space.lg).items_center().border_b(1).border_color(th.border)
      .child(icon("git-commit", iconSize.inline).text_color(th.muted))
      .child(div().flex_1().min_w(0).truncate().text_size(type.body).text_color(th.muted).child(t("sourceControl")))
      .when(Boolean(this.stats.add || this.stats.del), (el) => el
        .child(div().text_size(type.meta).text_color(th.ansi2).child(`+${this.stats.add}`))
        .child(div().text_size(type.meta).text_color(th.ansi1).child(`-${this.stats.del}`)))
      .child(div().text_size(type.meta).text_color(th.dim).child(`${staged}/${staged + working}`))
      .when(Boolean(this.root), (el) => el.child(div().id("scm-stash-push").h(20).px(space.sm).flex_none().flex().items_center().rounded(radius.tiny)
        .border_1().border_color(th.input).bg(th.background).text_size(type.meta).text_color(canStash ? th.foreground : th.dim)
        .tooltip(t("stashChanges"))
        .when(canStash, (b) => b.cursor_pointer().hover((s) => s.bg(th.hover)).on_click((_e, cx) => this.doStashPush(cx)))
        .child(t("stash"))))
      .child(glyph("scm-open-diff", th, "maximize", t("viewDiffRow"), () => openOverlay({ mod: "herdr-ade", kind: "dialog", width: 0.92, height: 0.88, props: { part: "diff", tab: "changes" } })));

    const syncRow = h_flex().h(30).flex_none().px(space.md).gap(space.sm).items_center().border_b(1).border_color(th.border)
      .child(icon("git-branch", iconSize.inline).text_color(th.dim))
      .child(div().flex_1().min_w(0).truncate().text_size(type.body).text_color(th.muted).child(since))
      .child(chip("scm-fetch", th, t("fetch"), (_e, cx) => this.syncAction("fetch", cx), { disabled: !this.root || this.busy }))
      .child(chip("scm-pull", th, t("pull"), (_e, cx) => this.syncAction("pull", cx), { disabled: !this.root || this.busy }))
      .child(chip("scm-push", th, t("push"), (_e, cx) => this.syncAction("push", cx), { disabled: !this.root || this.busy }));

    const empty = div().p(space.xl).text_size(type.body).text_color(th.dim)
      .child(this.error ?? (!this.root ? (this.loading ? t("changesLoading") : t("noFolder")) : t("noChanges")));
    const list = div().flex_1().min_h(0).relative()
      .child(v_flex().id("scm-list").absolute().inset_0().overflow_y_scroll().py(2).children(rows)
        .when(!rows.length, (el) => el.child(empty)))
      .child(Scrollbar.vertical("scm-list").absolute().inset_0());

    const amend = chip("scm-amend", th, t("amend"), (_e, cx) => { this.amend = !this.amend; cx.notify(); }, { active: this.amend });
    const commitPush = chip("scm-commit-push", th, t("commitAndPush"), enabled ? (_e, cx) => this.commit(cx, true) : null, { disabled: !enabled });
    const commit = chip("scm-commit", th, this.busy ? t("committing") : t("commit"), enabled ? (_e, cx) => this.commit(cx) : null, { primary: true, disabled: !enabled });
    // Three buttons need about 216 px and the narrow box leaves 200: stack
    // Commit & Push under Amend/Commit rather than clip the row's right edge.
    // w_full is the width statement because the box is a column (flex_1 here
    // would grow height); the field wrappers below are the same construct.
    const commitRow = narrow
      ? v_flex().gap(6)
        .child(h_flex().gap(6).items_center().child(amend).child(div().flex_1()).child(commit))
        .child(commitPush.w_full())
      : h_flex().gap(6).items_center().child(amend).child(div().flex_1()).child(commitPush).child(commit);

    const commitBox = v_flex().flex_none().p(space.lg).gap(space.md).border_t(1).border_color(th.border)
      .child(h_flex().items_center().gap(space.md)
        .child(div().flex_1().text_size(type.meta).font_semibold().text_color(th.dim).child(t("commitSection").toUpperCase()))
        .child(div().text_size(type.meta).text_color(staged ? th.foreground : th.dim).child(staged ? String(staged) : t("noStaged"))))
      .child(this.field("scm-summary", this.focus === "summary", Input.new(this.summaryState).h(28).text_size(type.body).text_color(th.foreground)))
      .child(this.field("scm-body", this.focus === "body", Textarea.new(this.bodyState).py(space.md).text_size(type.body).text_color(th.foreground)))
      .child(commitRow);

    return v_flex().id("scm").size_full().min_h(0).bg(th.background).text_color(th.foreground).text_size(type.body)
      .on_size_change((size) => { this.panelHeight = size.height; })
      .on_window_mouse_move((e, cx) => this.dragTo(e, cx))
      .on_window_mouse_up("left", (_e, cx) => this.endDrag(cx))
      .child(header)
      .child(syncRow)
      .child(list)
      .when(this.limited, (el) => el.child(div().px(space.xl).py(space.sm).text_size(type.meta).text_color(th.dim).child(t("changesLimited"))))
      .child(this.graphSection(th, colors))
      .child(commitBox)
      .when(Boolean(this.note), (el) => el.child(this.noteRow(th)));
  }
}
