// The main-panel Diff tab (Ctrl+Shift+D, macOS Cmd+Shift+D / Cmd+G outside ADE
// views, or clicking a Source Control row) and multi-file Diff dialog fallback:
// Changes (checkboxes, discard, commit, push) and History (commits → files),
// a unified or split diff, image before/after, and review comments: select
// lines, comment, collect them, copy them for an agent.
import { div, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextareaState, Textarea, Scrollbar, v_virtual_list } from "gpui-base";
import { props, theme, settings, shared, setShared, openOverlay, closeOverlay, spaces, checking } from "herdr";
import { t } from "../lib/i18n.js";
import { git, here } from "../lib/git.js";
import { fileDiff, commitFileDiff, unifiedRows, splitRows, buildHunkPatch, discard, ahead, push, history, commitFiles } from "../lib/changes.js";
import { fileDiff as scmFileDiff, commitPicked, stageHunk, unstageHunk, discardHunk } from "../lib/scm.js";
import { openFile as openEditorFile, adoptDiffTab, diffTabs } from "../lib/editor.js";
import { readChangesCached, invalidate, paused } from "../lib/repoCache.js";
import { isImage, imageVersions, imageSize, fit } from "../lib/images.js";
import { icon, badge, checkbox } from "../lib/ui.js";
import { iconSize, radius, space, type } from "../lib/tokens.js";

const ROW = 20;
export const DIFF_HIBERNATE_MS = 2 * 60_000;
let diffSeq = 0;

export function reviewList(root) {
  const all = shared("herdr-ade.review");
  return (all && typeof all === "object" && Array.isArray(all[root])) ? all[root] : [];
}
export function setReviewList(root, list) {
  const all = { ...(shared("herdr-ade.review") ?? {}) };
  if (list.length) all[root] = list; else delete all[root];
  setShared("herdr-ade.review", all);
}

function viewedKey(root, path) {
  return `${root ?? ""}\0${path ?? ""}`;
}
function viewedMap() {
  const all = shared("herdr-ade.diffViewed");
  return all && typeof all === "object" ? all : {};
}
export function isFileViewed(root, path, diffHash) {
  if (!root || !path || !diffHash) return false;
  return viewedMap()[viewedKey(root, path)] === diffHash;
}
export function setFileViewed(root, path, diffHash, viewed) {
  if (!root || !path) return;
  const next = { ...viewedMap() };
  const key = viewedKey(root, path);
  if (viewed && diffHash) next[key] = diffHash;
  else delete next[key];
  setShared("herdr-ade.diffViewed", next);
}

export class Diff {
  init(p, cx) {
    const current = here();
    this.uid = ++diffSeq;
    this.mode = p.mode === "tab" ? "tab" : "dialog";
    this.space = p.space ?? current.space?.id ?? null;
    this.cwd = p.root ?? current.cwd;
    this.on = p.on !== undefined ? p.on : current.on;
    this.askedFile = p.file ?? null;
    this.askedHint = p.status || p.fresh != null || p.from ? { status: p.status ?? "M", fresh: Boolean(p.fresh), from: p.from ?? null } : null;
    this.askedCommit = p.commit ?? null;
    this.pendingCommit = null;
    this.staged = typeof p.staged === "boolean" ? p.staged : null;
    this.hasHead = true;
    this.reloadGen = 0;
    this.targetNonce = shared("herdr-ade.diffTarget")?.nonce ?? null;
    this.tab = p.commit || p.tab === "history" ? "history" : "changes";
    // A tab opened for nothing in particular (Ctrl+Shift+D) is an overview: it
    // keeps the file list and the commit box, which a tab for one file hides.
    this.overview = this.mode === "tab" && !p.file && !p.commit && p.tab !== "history";
    this.view = localStorage.getItem("view") === "split" ? "split" : "unified";
    this.files = []; this.excluded = new Set(); this.commits = []; this.commit = null; this.commitFiles = [];
    this.file = null; this.rows = []; this.split = []; this.maxRowWidth = 400; this.note = null; this.images = null; this.sel = null;
    this.patchHeader = []; this.rawHunks = []; this.diffHash = ""; this.activeHunk = 0; this.confirmHunk = null;
    this.ahead = { count: 0, upstream: null };
    this.hadSummary = false;
    this.summary = null;
    this.body = null;
    this.comment = null;
    if (this.mode !== "tab" || this.overview) this.ensureCommitInputs();
    // Shift-click extends a selection; virtual list clicks carry no modifiers,
    // so the view keeps the keyboard and follows Shift itself.
    this.handle = cx.focus_handle();
    this.handle.focus();
    this.shift = false;
    this.hibernated = false;
    this.hiddenSince = null;
    this.wakeTask = null;
    // A re-target arrives while render() runs, and the host drops any task
    // started from there, so this loop, started in init, applies it instead.
    this.targetTask = (this.mode === "tab" && !checking()) ? cx.timer.every(150, (cx) => this.tickTab(cx)) : null;
    if (this.mode === "tab" && this.space) adoptDiffTab(cx, { space: this.space, root: p.root ?? null, on: this.on });
    if (checking()) return;
    const knownBranch = (this.space == null || current.space?.id === this.space) ? current.branch : null;
    cx.spawn(async (cx) => {
      if (p.root) {
        this.root = p.root;
        this.branch = knownBranch || null;
        this.pendingCommit = this.askedCommit;
        const tasks = [this.reload(cx)];
        if (!this.branch) {
          tasks.push(git(this.root, ["branch", "--show-current"], this.on).then((b) => { this.branch = b.out || "HEAD"; cx.notify(); }));
        }
        await Promise.all(tasks);
        return;
      }
      const [top, branchRes] = await Promise.all([
        git(this.cwd, ["rev-parse", "--show-toplevel"], this.on),
        knownBranch ? null : git(this.cwd, ["branch", "--show-current"], this.on),
      ]);
      if (!top.ok) { this.error = t("notGit"); cx.notify(); return; }
      this.root = top.out;
      this.branch = knownBranch || branchRes?.out || "HEAD";
      this.pendingCommit = this.askedCommit;
      await this.reload(cx);
    });
  }

  ensureCommitInputs() {
    if (this.summary && this.body) return;
    this.summary = InputState.new({ placeholder: t("summaryPlaceholder") });
    this.summary.on("change", (_e, cx) => {
      const has = Boolean(this.summary.value().trim());
      if (has !== this.hadSummary) { this.hadSummary = has; cx.notify(); }
    });
    this.summary.on("submit", (_e, cx) => this.doCommit(cx));
    this.body = TextareaState.new({ placeholder: t("descriptionPlaceholder"), rows: 3 });
  }

  ensureCommentInput() {
    if (this.comment) return;
    this.comment = InputState.new({ placeholder: t("commentPlaceholder") });
    this.comment.on("submit", (_e, cx) => this.addComment(cx));
  }

  ownTab() {
    const hit = Object.entries(diffTabs()).find(([, d]) =>
      (this.space == null || (d.space ?? null) === this.space) &&
      (this.root == null || d.root === this.root) &&
      (d.on ?? null) === (this.on ?? null));
    return hit?.[0] ?? null;
  }

  isShown() {
    if (this.mode !== "tab") return true;
    const allSpaces = spaces();
    if (!allSpaces.length) return true;
    const sp = this.space != null ? allSpaces.find((s) => s.id === this.space) : allSpaces.find((s) => s.active);
    if (sp && !sp.active) return false;
    const mine = this.ownTab();
    if (!mine) return true;
    const tab = (sp?.tabs ?? []).find((t) => t.id === mine) ?? allSpaces.flatMap((s) => s.tabs ?? []).find((t) => t.id === mine);
    return tab ? Boolean(tab.active) : true;
  }

  tickTab(cx) {
    this.applyTarget(cx);
    if (paused()) return;
    if (!this.isShown()) {
      this.hiddenSince ??= Date.now();
      if (!this.hibernated && !this.busy && Date.now() - this.hiddenSince >= DIFF_HIBERNATE_MS) {
        this.hibernate();
      }
    } else {
      this.hiddenSince = null;
    }
  }

  hibernate() {
    if (this.hibernated || this.busy || this.mode !== "tab") return;
    if (this.file?.path && !this.askedFile && !this.overview) this.askedFile = this.file.path;
    if (this.commit?.hash && !this.pendingCommit) this.pendingCommit = this.commit.hash;
    this.commit = null;
    this.showFile(null);
    this.files = [];
    this.commits = [];
    this.commitFiles = [];
    if (this.comment && !this.comment.value().trim()) {
      this.comment.release?.();
      this.comment = null;
    }
    this.hibernated = true;
  }

  wake(cx) {
    this.wakeTask = null;
    if (!this.hibernated) return;
    this.hibernated = false;
    if (this.root) cx.spawn(async (cx) => { await this.reload(cx); });
  }

  close() {
    this.summary?.release?.(); this.summary = null;
    this.body?.release?.(); this.body = null;
    this.comment?.release?.(); this.comment = null;
    this.handle?.release?.(); this.handle = null;
    this.targetTask?.cancel?.(); this.targetTask = null;
    this.wakeTask?.cancel?.(); this.wakeTask = null;
    this.rows = []; this.split = []; this.files = []; this.commits = []; this.commitFiles = [];
  }

  applyTarget(cx) {
    if (this.mode !== "tab") return;
    const req = shared("herdr-ade.diffTarget");
    if (!req || !req.nonce || req.nonce === this.targetNonce) return;
    if (req.space != null && this.space != null && req.space !== this.space) return;
    this.targetNonce = req.nonce;
    this.tab = req.commit || req.tab === "history" ? "history" : "changes";
    this.overview = !req.file && !req.commit && req.tab !== "history";
    if (this.overview) this.ensureCommitInputs();
    this.commit = null;
    this.commitFiles = [];
    this.pendingCommit = req.commit ?? null;
    this.askedFile = req.file ?? null;
    this.askedHint = req.status || req.fresh != null || req.from ? { status: req.status ?? "M", fresh: Boolean(req.fresh), from: req.from ?? null } : null;
    this.staged = typeof req.staged === "boolean" ? req.staged : null;
    this.showFile(null);
    if (this.root) cx.spawn(async (cx) => { await this.reload(cx); });
  }

  async reload(cx) {
    const rGen = ++this.reloadGen;
    try {
      const inTab = this.mode === "tab";
      const asked = this.askedFile ?? props().file ?? null;
      // A tab hides the file list, and a Source Control row already carried its
      // status, so its scan is skipped: the diff itself is the only round trip.
      const lone = inTab && this.tab === "changes" && Boolean(asked) && typeof this.staged === "boolean";
      const speculativelyOpen = this.tab === "changes" && !this.file && !this.commit && Boolean(asked);
      const placeholder = speculativelyOpen
        ? {
            path: asked,
            status: this.askedHint?.status ?? "M",
            fresh: Boolean(this.askedHint?.fresh),
            ...(this.askedHint?.from ? { from: this.askedHint.from } : {}),
            add: 0,
            del: 0,
          }
        : null;
      const hadHead = this.hasHead;
      const specTask = placeholder ? this.openFile(placeholder, cx) : null;

      const needAhead = !inTab || this.tab !== "changes" || this.overview;
      const needHistory = this.tab === "history" && (this.pendingCommit || !this.commits.length);
      const [list, aheadRes, historyRes] = await Promise.all([
        lone ? null : readChangesCached(this.root, this.on),
        needAhead ? ahead(this.root, this.on) : null,
        needHistory ? history(this.root, this.on) : null,
      ]);
      if (this.reloadGen !== rGen) return;

      const files = list?.files ?? null, hasHead = list?.hasHead ?? null;
      this.files = files ?? []; this.hasHead = hasHead ?? this.hasHead;
      for (const path of [...this.excluded]) if (!this.files.some((f) => f.path === path)) this.excluded.delete(path);
      if (aheadRes) this.ahead = aheadRes;
      if (historyRes) this.commits = historyRes;

      // A graph row asks for one commit: open it once the list it lives in has arrived.
      if (this.tab === "history" && this.pendingCommit) {
        const wanted = this.pendingCommit;
        this.pendingCommit = null;
        const found = this.commits.find((c) => c.hash === wanted || c.hash.startsWith(wanted));
        if (found) this.pickCommit(found, cx);
      }
      if (this.tab === "changes" && this.file && !this.commit && files && !files.some((f) => f.path === this.file.path)) this.showFile(null);

      // A Source Control row opens this view at its own file; if that file is
      // gone, show nothing rather than a different file's diff.
      const wanted = asked && files ? files.find((f) => f.path === asked) : null;
      if (specTask) {
        if (wanted && this.file === placeholder) {
          const statusMismatch =
            placeholder.status !== wanted.status ||
            Boolean(placeholder.fresh) !== Boolean(wanted.fresh) ||
            (placeholder.from ?? null) !== (wanted.from ?? null);
          Object.assign(placeholder, wanted);
          const needsReload = statusMismatch || (this.staged === null && hasHead !== null && hadHead !== hasHead);
          if (needsReload) await this.openFile(wanted, cx);
          else await specTask;
        } else if (files && !wanted && this.file === placeholder) {
          this.showFile(null);
        } else {
          await specTask;
        }
        if (this.reloadGen !== rGen) return;
      } else if (this.tab === "changes" && !this.file && !asked && files?.length) {
        await this.openFile(files[0], cx);
      } else if (this.tab === "changes" && !this.file && wanted) {
        await this.openFile(wanted, cx);
      }
    } catch (e) { if (this.reloadGen === rGen) this.error = String(e?.message ?? e); }
    if (this.reloadGen === rGen) cx.notify();
  }

  showFile(f) {
    this.file = f; this.rows = []; this.split = []; this.maxRowWidth = 400; this.note = null; this.images = null; this.sel = null;
    this.patchHeader = []; this.rawHunks = []; this.diffHash = ""; this.activeHunk = 0; this.confirmHunk = null;
  }

  canActOnHunks() {
    return Boolean(
      !this.commit &&
      this.root &&
      this.file &&
      !this.file.fresh &&
      this.patchHeader.length &&
      this.rawHunks.length &&
      this.patchHeader.some((l) => l.startsWith("--- ")) &&
      this.patchHeader.some((l) => l.startsWith("+++ ")),
    );
  }

  async openFile(f, cx) {
    this.showFile(f);
    cx.notify();
    if (!f) return;
    try {
      const commit = this.commit;
      const images = {};
      if (isImage(f.path)) {
        const versions = commit
          ? await imageVersions(this.root, f, `${commit.hash}^`, commit.hash, this.on)
          : await imageVersions(this.root, f, "HEAD", null, this.on);
        for (const [key, rel] of Object.entries(versions)) images[key] = { rel, ...fit(await imageSize(rel), 360, 220) };
      }
      if (this.file !== f || this.commit !== commit) return;
      const d = commit
        ? await commitFileDiff(this.root, this.on, commit.hash, f)
        : this.staged !== null
          ? await scmFileDiff(this.root, this.on, { ...f, status: f.fresh ? "?" : f.status }, { staged: this.staged })
          : await fileDiff(this.root, this.on, f, this.hasHead);
      if (this.file !== f || this.commit !== commit) return;
      this.images = images.before || images.after ? images : null;
      this.patchHeader = d.patchHeader ?? [];
      this.rawHunks = d.rawHunks ?? [];
      this.diffHash = d.diffHash ?? "";
      // Auto-reset stale Viewed marks if the file's diff changed since it was checked.
      if (!commit && this.root && f.path && this.diffHash) {
        const saved = viewedMap()[viewedKey(this.root, f.path)];
        if (saved && saved !== this.diffHash) setFileViewed(this.root, f.path, this.diffHash, false);
      }
      if (d.lines) {
        this.rows = unifiedRows(d.lines).map((r, idx) => ({ ...r, idx }));
        this.split = this.view === "split" ? splitRows(this.rows) : [];
        // A tab reads no numstat (its list is hidden): count what the diff shows.
        if (!commit && this.mode === "tab") {
          f.add = this.rows.filter((r) => r.kind === "+").length;
          f.del = this.rows.filter((r) => r.kind === "-").length;
        }
        let maxW = 400;
        for (const r of this.rows) {
          const w = r.text.length * 7.3 + 120;
          if (w > maxW) maxW = w;
        }
        this.maxRowWidth = maxW;
      } else this.note = t(d.note === "binary" ? "binaryChanged" : d.note === "unreadable" ? "fileUnreadable" : "noTextDiff");
    } catch (e) { if (this.file === f) this.note = `${t("diffUnreadable")}: ${e?.message ?? e}`; }
    cx.notify();
  }

  setTab(tab, cx) {
    this.tab = tab; this.commit = null; this.commitFiles = []; this.showFile(null);
    cx.spawn(async (cx) => { await this.reload(cx); });
    cx.notify();
  }

  pickCommit(c, cx) {
    this.commit = c; this.commitFiles = []; this.showFile(null);
    cx.spawn(async (cx) => {
      this.commitFiles = await commitFiles(this.root, this.on, c.hash);
      if (this.commit === c && this.commitFiles.length) await this.openFile(this.commitFiles[0], cx);
      cx.notify();
    });
    cx.notify();
  }

  setView(view) {
    this.view = view; localStorage.setItem("view", view); this.sel = null;
    if (view === "split") {
      if (this.rows.length && !this.split.length) this.split = splitRows(this.rows);
    } else {
      this.split = [];
    }
  }

  // Git changes from the dialog, then a reload; errors show in the footer.
  act(cx, work, failKey) {
    if (this.busy || !this.root) return;
    this.busy = true; this.error = null;
    cx.spawn(async (cx) => {
      try { await work(); }
      catch (e) { this.error = t(failKey, { error: String(e?.message ?? e) }); }
      finally {
        this.busy = false;
        if (this.root) invalidate(this.root, this.on, { refs: true });
        await this.reload(cx);
      }
    });
    cx.notify();
  }

  doCommit(cx) {
    if (!this.summary || !this.body) return;
    const summary = this.summary.value().trim(), picked = this.files.filter((f) => !this.excluded.has(f.path));
    if (!summary || !picked.length) return;
    const body = this.body.value().trim(), unticked = this.files.filter((f) => this.excluded.has(f.path));
    this.act(cx, async () => {
      await commitPicked(this.root, this.on, { picked, unticked, hasHead: this.hasHead, summary, body });
      this.summary.set_value(""); this.hadSummary = false; this.body.set_value(""); this.excluded = new Set(); this.showFile(null);
    }, "commitFailed");
  }

  doDiscard(f, cx) {
    if (this.confirm !== f.path) { this.confirm = f.path; cx.notify(); return; }
    this.confirm = null;
    this.act(cx, async () => { await discard(this.root, this.on, f, this.hasHead); if (this.file?.path === f.path) this.showFile(null); }, "discardFailed");
  }

  doPush(cx) {
    this.act(cx, () => push(this.root, this.on, this.ahead.upstream), "pushFailed");
  }

  doHunk(action, hunkIndex, cx) {
    if (this.busy || !this.root || !this.file || !this.canActOnHunks()) return;
    const hunk = this.rawHunks[hunkIndex];
    if (!hunk) return;
    if (action === "discard" && this.confirmHunk !== hunkIndex) {
      this.confirmHunk = hunkIndex;
      cx.notify();
      return;
    }
    this.confirmHunk = null;
    const patch = buildHunkPatch(this.patchHeader, hunk.raw);
    const currentFile = this.file;
    this.act(cx, async () => {
      if (action === "stage") await stageHunk(this.root, this.on, patch);
      else if (action === "unstage") await unstageHunk(this.root, this.on, patch);
      else await discardHunk(this.root, this.on, patch);
      if (currentFile?.path) this.askedFile = currentFile.path;
      this.showFile(null);
    }, "hunkFailed");
  }

  toggleViewed(cx) {
    if (this.commit || !this.root || !this.file?.path || !this.diffHash) return;
    const next = !isFileViewed(this.root, this.file.path, this.diffHash);
    setFileViewed(this.root, this.file.path, this.diffHash, next);
    cx.notify();
  }

  // Line selection: click a line, shift-click to extend; click a `@@` row to pick that hunk.
  selectKey(key, cx) {
    const [kind, n] = key.split(":"), i = Number(n);
    const row = kind === "u" ? this.rows[i] : (this.split[i]?.hunk ?? this.split[i]?.right ?? this.split[i]?.left);
    if (!row) return;
    if (row.kind === "@" && row.hunkIndex !== undefined && this.canActOnHunks()) {
      this.activeHunk = row.hunkIndex;
      this.confirmHunk = null;
      cx.notify();
      return;
    }
    this.select(row, cx);
  }

  select(row, cx) {
    if (!row || row.kind === "@" || row.kind === "") return;
    // Click a line, then another to make it a range (or shift-click); a third
    // click starts over.
    const single = this.sel && this.sel.a === this.sel.b;
    this.sel = this.sel && (this.shift || (single && row.idx !== this.sel.a)) ? { a: this.sel.a, b: row.idx } : { a: row.idx, b: row.idx };
    this.ensureCommentInput();
    cx.notify();
    cx.spawn(async () => { this.comment?.focus(); });
  }

  selected() {
    if (!this.sel) return [];
    const lo = Math.min(this.sel.a, this.sel.b), hi = Math.max(this.sel.a, this.sel.b);
    return this.rows.slice(lo, hi + 1).filter((r) => r.kind !== "@" && r.kind !== "");
  }

  rangeLabel(rows) {
    const nums = rows.map((r) => r.new ?? r.old).filter((n) => n !== undefined);
    if (!nums.length) return "";
    const a = Math.min(...nums), b = Math.max(...nums);
    return a === b ? `${a}` : `${a}-${b}`;
  }

  addComment(cx) {
    const text = this.comment?.value().trim() ?? "", rows = this.selected();
    if (!text || !rows.length || !this.file) return;
    const list = reviewList(this.root);
    setReviewList(this.root, [...list, { file: this.file.path, range: this.rangeLabel(rows), code: rows.map((r) => `${r.kind === " " ? " " : r.kind}${r.text}`).join("\n"), body: text }]);
    this.comment.set_value(""); this.sel = null;
    cx.notify();
  }

  // ---- drawing ----

  hunkRow(r, th) {
    const idx = r.kind === "@" ? r.hunkIndex : undefined;
    const interactive = idx !== undefined && this.canActOnHunks() && Boolean(this.rawHunks[idx]);
    if (!interactive) return div().w_full().px(space.md).h(ROW).flex_none().truncate().bg(th.raised).text_color(th.dim).child(r.text);
    const selected = this.activeHunk === idx;
    return h_flex().w_full().px(space.md).h(ROW).flex_none().gap(space.sm).items_center().cursor_pointer()
      .bg(selected ? th.accent + "18" : th.raised)
      .hover((s) => s.bg(selected ? th.accent + "24" : th.hover))
      .child(div().flex_1().min_w(0).truncate().text_color(selected ? th.foreground : th.dim).child(r.text))
      .child(div().flex_none().px(space.sm).rounded(radius.tiny)
        .text_size(type.meta).text_color(selected ? th.accent : th.dim)
        .child(t("hunkOf", { current: idx + 1, total: this.rawHunks.length })));
  }

  hunkActionBar(th) {
    const total = this.rawHunks.length;
    const idx = Math.max(0, Math.min(this.activeHunk, total - 1));
    const hunk = this.rawHunks[idx];
    if (!hunk) return null;
    const arming = this.confirmHunk === idx;
    const chip = (id, label, danger, click) => div().id(id).h(20).px(space.md).flex_none().flex().items_center().rounded(radius.tiny).cursor_pointer()
      .border_1().border_color(danger && arming ? th.ansi1 : th.input)
      .bg(danger && arming ? th.ansi1 + "18" : th.background)
      .text_size(type.meta).text_color(danger ? th.ansi1 : th.foreground)
      .hover((s) => s.bg(th.hover))
      .on_click((_e, cx) => click(cx))
      .child(label);
    return h_flex().id(`diff-hunk-bar-${this.uid}`).h(28).flex_none().px(space.xl).gap(space.sm).items_center().border_b(1).border_color(th.border).bg(th.raised + "80")
      .when(total > 1, (el) => el
        .child(div().id(`hunk-prev-${this.uid}`).size(20).flex().items_center().justify_center().rounded(radius.tiny).cursor_pointer()
          .text_color(th.dim).hover((s) => s.bg(th.hover).text_color(th.foreground))
          .on_click((_e, cx) => { this.activeHunk = (idx + total - 1) % total; this.confirmHunk = null; cx.notify(); })
          .child(icon("chevron-left", iconSize.inline)))
        .child(div().id(`hunk-next-${this.uid}`).size(20).flex().items_center().justify_center().rounded(radius.tiny).cursor_pointer()
          .text_color(th.dim).hover((s) => s.bg(th.hover).text_color(th.foreground))
          .on_click((_e, cx) => { this.activeHunk = (idx + 1) % total; this.confirmHunk = null; cx.notify(); })
          .child(icon("chevron-right", iconSize.inline))))
      .child(div().flex_none().text_size(type.meta).font_semibold().text_color(th.accent).child(t("hunkOf", { current: idx + 1, total })))
      .child(div().flex_1().min_w(0).truncate().text_size(type.meta).text_color(th.dim).child(hunk.header))
      .when(this.staged === true, (el) => el.child(chip(`hunk-unstage-${this.uid}-${idx}`, t("unstageHunk"), false, (cx) => this.doHunk("unstage", idx, cx))))
      .when(this.staged !== true, (el) => el
        .child(chip(`hunk-stage-${this.uid}-${idx}`, t("stageHunk"), false, (cx) => this.doHunk("stage", idx, cx)))
        .child(chip(`hunk-discard-${this.uid}-${idx}`, arming ? t("discardConfirm") : t("discardHunk"), true, (cx) => this.doHunk("discard", idx, cx))));
  }

  lineRow(r, th, selected) {
    if (r.kind === "@" || r.kind === "") return this.hunkRow(r, th);
    return h_flex().w_full().h(ROW).flex_none().gap(space.lg).cursor_pointer()
      .when(r.kind === "+", (e) => e.bg(th.ansi2 + "18")).when(r.kind === "-", (e) => e.bg(th.ansi1 + "18"))
      .when(selected, (e) => e.bg(th.selection))
      .child(div().w(36).flex_none().text_right().text_color(th.dim).child(r.old === undefined ? "" : String(r.old)))
      .child(div().w(36).flex_none().text_right().text_color(th.dim).child(r.new === undefined ? "" : String(r.new)))
      .child(div().w(10).flex_none().text_color(th.dim).child(r.kind === " " ? "" : r.kind))
      .child(div().flex_1().min_w(0).whitespace_nowrap().child(r.text));
  }

  splitCell(r, side, th, selected) {
    if (!r) return div().flex_1().min_w(0).h_full().bg(th.raised + "80");
    const num = side === "left" ? r.old : r.new;
    const mark = side === "left" ? r.kind === "-" : r.kind === "+";
    return h_flex().flex_1().min_w(0).h_full().gap(space.lg).overflow_hidden().cursor_pointer()
      .when(mark, (e) => e.bg((side === "left" ? th.ansi1 : th.ansi2) + "18"))
      .when(selected, (e) => e.bg(th.selection))
      .child(div().w(36).flex_none().text_right().text_color(th.dim).child(num === undefined ? "" : String(num)))
      .child(div().flex_1().min_w(0).whitespace_nowrap().child(r.text));
  }

  diffBody(th) {
    if (!this.file) return div().p(space.xxl).text_color(th.dim).child(this.tab === "history" && !this.commit ? t("pickCommit") : this.overview && !this.files.length ? t("noChanges") : t("selectFile"));
    const lo = this.sel ? Math.min(this.sel.a, this.sel.b) : -1, hi = this.sel ? Math.max(this.sel.a, this.sel.b) : -2;
    const inSel = (r) => r && r.idx >= lo && r.idx <= hi;
    const font = settings().font_family ?? "JetBrains Mono";
    const selectedRows = this.selected();
    const splitId = `diff-split-${this.uid}`, unifiedId = `diff-unified-${this.uid}`, xId = `diff-x-${this.uid}`;
    return v_flex().flex_1().min_w(0).min_h(0)
      .when(Boolean(this.images), (el) => el.child(h_flex().flex_none().p(space.xl).gap(space.xl).items_start().border_b(1).border_color(th.border)
        .children([["before", t("before")], ["after", t("after")]].map(([k, label]) => v_flex().flex_1().min_w(0).gap(space.md)
          .child(div().text_size(type.meta).text_color(th.dim).child(label))
          .child(this.images[k] ? image(this.images[k].rel).w(this.images[k].w).h(this.images[k].h).flex_none() : div().h(60).text_color(th.dim).child("—"))))))
      .when(Boolean(this.note) && !this.images, (el) => el.child(div().p(space.xxl).text_color(th.dim).child(this.note)))
      .when(!this.note, (el) => el.child(div().flex_1().min_w(0).min_h(0).relative().font_family(font).text_size(type.body)
        .child(this.view === "split"
          ? v_virtual_list(splitId, this.split.length, ROW, (i) => `s:${i}`, (range) => this.split.slice(range.start, range.end).map((x) =>
            x.hunk ? this.hunkRow(x.hunk, th)
              : h_flex().w_full().h(ROW).flex_none().child(this.splitCell(x.left, "left", th, inSel(x.left))).child(div().w(1).h_full().bg(th.border)).child(this.splitCell(x.right, "right", th, inSel(x.right))))).on_item_click((key, cx) => this.selectKey(key, cx)).absolute().inset_0()
          // Avoid overflow_x_scrollbar() wrapper which breaks absolute().inset_0() definite height for v_virtual_list,
          // and use overflow_scroll() + vertical wheel stop_propagation on the inner wrapper so GPUI doesn't map
          // vertical wheel/trackpad deltas onto horizontal scrolling (which causes diagonal scrolling).
          : div().id(xId).absolute().inset_0().overflow_scroll().child(div().w_full().min_w(this.maxRowWidth).h_full()
            .on_scroll_wheel((e, cx) => {
              if (!e.modifiers?.shift && Math.abs(e.delta.y) > Math.abs(e.delta.x)) cx.stop_propagation();
            })
            .child(v_virtual_list(unifiedId, this.rows.length, ROW, (i) => `u:${i}`, (range) => this.rows.slice(range.start, range.end).map((r) => this.lineRow(r, th, inSel(r)))).on_item_click((key, cx) => this.selectKey(key, cx)).size_full())))
        .when(this.view !== "split", (x) => x.child(Scrollbar.horizontal(xId).absolute().inset_0()))
        .child(Scrollbar.vertical(this.view === "split" ? splitId : unifiedId).viewport_from_layout().absolute().inset_0())))
      .when(selectedRows.length > 0 && Boolean(this.comment), (el) => el.child(h_flex().flex_none().p(space.md).gap(space.lg).items_center().border_t(1).border_color(th.border).bg(th.raised)
        .child(icon("message", iconSize.inline).text_color(th.muted))
        .child(v_flex().flex_none().max_w(260)
          .child(div().truncate().text_size(type.body).text_color(th.muted).child(`${this.file.path.split("/").pop()}:${this.rangeLabel(selectedRows)}`))
          .when(this.sel && this.sel.a === this.sel.b, (e) => e.child(div().text_size(type.meta).text_color(th.dim).child(t("extendHint")))))
        .child(div().flex_1().px(space.md).rounded(radius.control).border_1().border_color(th.accent).bg(th.background).on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .child(Input.new(this.comment).h(30).text_size(type.body).text_color(th.foreground)))
        .child(div().id("add-comment").h(30).px(space.xl).flex().items_center().rounded(radius.control).bg(th.solid).text_color(th.solid_foreground).text_size(type.body).cursor_pointer()
          .on_click((_e, cx) => this.addComment(cx)).child(t("addComment")))
        .child(div().id("clear-sel").size(24).flex().items_center().justify_center().rounded(radius.tiny).cursor_pointer().text_color(th.dim)
          .on_click((_e, cx) => { this.sel = null; cx.notify(); }).child(icon("x", iconSize.inline)))));
  }

  fileRow(f, th, { selectable }) {
    const parts = f.path.split("/"), name = parts.pop(), active = this.file?.path === f.path, arming = this.confirm === f.path;
    const viewed = !this.commit && Boolean(this.root) && (active && this.diffHash
      ? isFileViewed(this.root, f.path, this.diffHash)
      : Boolean(viewedMap()[viewedKey(this.root, f.path)]));
    return h_flex().id(`f-${this.uid}-${f.path}`).h(30).flex_none().mx(space.sm).px(space.md).gap(space.lg).items_center().rounded(radius.control).cursor_pointer()
      .bg(active ? th.selected : th.background).hover((s) => s.bg(th.hover))
      .on_click((_e, cx) => cx.spawn(async (cx) => { await this.openFile(f, cx); }))
      .on_hover((h, cx) => {
        const prevHover = this.hoverRow, prevConfirm = this.confirm;
        this.hoverRow = h ? f.path : (this.hoverRow === f.path ? null : this.hoverRow);
        if (!h && this.confirm === f.path) this.confirm = null;
        if (this.hoverRow !== prevHover || this.confirm !== prevConfirm) cx.notify();
      })
      .when(selectable, (el) => el.child(checkbox(`inc-${this.uid}-${f.path}`, !this.excluded.has(f.path), th, (cx) => { if (this.excluded.has(f.path)) this.excluded.delete(f.path); else this.excluded.add(f.path); cx.notify(); })))
      .child(div().flex_none().max_w(170).truncate().text_color(viewed ? th.muted : th.foreground).child(name))
      .child(div().flex_1().min_w(0).truncate().text_size(type.meta).text_color(th.dim).child(f.from ? `← ${f.from}` : parts.join("/")))
      .when(viewed, (el) => el.child(icon("check", iconSize.inline).text_color(th.accent)))
      .child(div().flex_none().text_size(type.meta).text_color(th.ansi2).child(f.add ? `+${f.add}` : ""))
      .child(div().flex_none().text_size(type.meta).text_color(th.ansi1).child(f.del ? `-${f.del}` : ""))
      .when(selectable && (this.hoverRow === f.path || arming), (el) => el.child(div().id(`d-${this.uid}-${f.path}`).h(18).px(arming ? space.md : space.xs).flex().items_center().rounded(radius.tiny)
        .text_size(type.meta).text_color(arming ? th.ansi1 : th.dim).when(arming, (e) => e.bg(th.ansi1 + "14")).hover((s) => s.text_color(th.ansi1)).tooltip(t("discardChanges"))
        .on_click((_e, cx) => { cx.stop_propagation(); this.doDiscard(f, cx); })
        .child(arming ? t("discardConfirm") : icon("undo", iconSize.inline))))
      .child(badge(f.status, th));
  }

  changesList(th) {
    const picked = this.files.filter((f) => !this.excluded.has(f.path)).length;
    const all = picked === this.files.length ? true : picked === 0 ? false : "some";
    const ok = Boolean(this.summary?.value().trim() && picked && !this.busy);
    const field = (child) => div().w_full().px(space.md).rounded(radius.control).border_1().border_color(th.input).bg(th.background).on_mouse_down("left", (_e, cx) => cx.stop_propagation()).child(child);
    const filesId = `dlg-files-${this.uid}`;
    return v_flex().size_full().min_h(0)
      .child(h_flex().h(36).flex_none().px(space.md).gap(space.lg).items_center().border_b(1).border_color(th.border)
        .when(this.files.length > 0, (el) => el.child(checkbox(`inc-all-${this.uid}`, all, th, (cx) => { this.excluded = this.excluded.size ? new Set() : new Set(this.files.map((f) => f.path)); cx.notify(); })))
        .child(div().text_size(type.body).text_color(th.muted).child(t("changedFiles", { count: this.files.length }))))
      .child(div().flex_1().min_w(0).min_h(0).relative()
        .child(v_flex().id(filesId).absolute().inset_0().py(4).overflow_y_scroll().children(this.files.map((f) => this.fileRow(f, th, { selectable: true })))
          .when(!this.files.length, (el) => el.child(div().p(space.md).text_size(type.body).text_color(th.dim).child(t("noChanges")))))
        .child(Scrollbar.vertical(filesId).absolute().inset_0()))
      .child(v_flex().flex_none().p(space.md).gap(space.md).border_t(1).border_color(th.border)
        .child(div().text_size(type.meta).font_semibold().text_color(th.dim).child(t("commitSection").toUpperCase()))
        .when(Boolean(this.summary), (el) => el.child(field(Input.new(this.summary).h(30).text_size(type.body).text_color(th.foreground))))
        .when(Boolean(this.body), (el) => el.child(field(Textarea.new(this.body).py(space.md).text_size(type.body).text_color(th.foreground))))
        .child(h_flex().gap(space.lg).items_center()
          .child(div().flex_1().min_w(0).truncate().text_size(type.meta).text_color(th.dim).child(this.files.length ? t("includedCount", { included: picked, total: this.files.length }) : ""))
          .when(this.ahead.count > 0, (el) => el.child(div().id("dlg-push").h(30).px(space.xl).flex().items_center().gap(space.sm).rounded(radius.control).border_1().border_color(th.input).cursor_pointer()
            .text_size(type.body).hover((s) => s.bg(th.hover)).on_click((_e, cx) => this.doPush(cx)).child(icon("arrow-up", iconSize.inline)).child(t("pushCount", { count: this.ahead.count }))))
          .child(div().id("dlg-commit").h(30).px(space.xxl).flex().items_center().rounded(radius.control).bg(ok ? th.solid : th.raised).text_color(ok ? th.solid_foreground : th.dim).text_size(type.body)
            .when(ok, (e) => e.cursor_pointer()).on_click((_e, cx) => this.doCommit(cx)).child(this.busy ? t("committing") : t("commit")))));
  }

  historyList(th) {
    if (this.commit) {
      const cfId = `dlg-commit-files-${this.uid}`;
      return v_flex().size_full().min_h(0)
        .child(h_flex().h(36).flex_none().px(space.lg).gap(space.md).items_center().border_b(1).border_color(th.border)
          .child(div().id("back").size(22).flex().items_center().justify_center().rounded(radius.tiny).cursor_pointer().text_color(th.dim).hover((s) => s.bg(th.hover))
            .on_click((_e, cx) => { this.commit = null; this.commitFiles = []; this.showFile(null); cx.notify(); }).child(icon("chevron-left", iconSize.inline)))
          .child(div().flex_1().min_w(0).truncate().text_size(type.body).text_color(th.muted).child(`${this.commit.short} ${this.commit.subject}`)))
        .child(div().flex_1().min_w(0).min_h(0).relative()
          .child(v_flex().id(cfId).absolute().inset_0().py(4).overflow_y_scroll().children(this.commitFiles.map((f) => this.fileRow(f, th, { selectable: false })))
            .when(!this.commitFiles.length, (el) => el.child(div().p(space.md).text_size(type.body).text_color(th.dim).child(t("noFileChanges")))))
          .child(Scrollbar.vertical(cfId).absolute().inset_0()));
    }
    const commitsId = `dlg-commits-${this.uid}`;
    if (!this.commits.length) {
      return div().size_full().min_h(0).relative()
        .child(div().id(commitsId).absolute().inset_0().py(4)
          .child(div().p(space.md).text_size(type.body).text_color(th.dim).child(t("noCommits"))));
    }
    return div().size_full().min_h(0).relative()
      .child(v_virtual_list(
        commitsId,
        this.commits.length,
        46,
        (i) => this.commits[i].hash,
        (range) => this.commits.slice(range.start, range.end).map((c) =>
          v_flex().id(`c-${this.uid}-${c.hash}`).h(46).mx(space.sm).px(space.lg).py(space.md).gap(space.xs).rounded(radius.control).cursor_pointer().hover((s) => s.bg(th.hover))
            .child(div().truncate().text_color(th.foreground).child(c.subject))
            .child(h_flex().gap(space.md).text_size(type.meta).text_color(th.dim).child(div().font_family("JetBrains Mono").child(c.short)).child(div().truncate().child(`${c.author} · ${c.when}`)))),
      ).on_item_click((hash, cx) => {
        const c = this.commits.find((x) => x.hash === hash);
        if (c) this.pickCommit(c, cx);
      }).absolute().inset_0())
      .child(Scrollbar.vertical(commitsId).viewport_from_layout().absolute().inset_0());
  }

  render(cx) {
    const th = theme();
    if (this.mode === "tab" && !this.isShown()) {
      this.hiddenSince ??= Date.now();
      return div();
    }
    this.hiddenSince = null;
    if (this.hibernated) {
      this.wakeTask ??= cx.timer.after(0, (nextCx) => this.wake(nextCx));
      return div().id(`diff-dialog-${this.uid}`).size_full().bg(th.background);
    }
    shared("herdr-ade.locale"); shared("herdr-ade.review"); shared("herdr-ade.diffViewed");
    const inTab = this.mode === "tab";
    const showList = !inTab || this.tab === "history" || this.overview;
    const queued = this.root ? reviewList(this.root).length : 0;
    const seg = (id, label, on, click, glyph) => h_flex().id(id).h(26).px(space.lg).gap(space.sm).items_center().rounded(radius.tiny).cursor_pointer().text_size(type.body)
      .bg(on ? th.background : th.raised).text_color(on ? th.foreground : th.dim).when(on, (e) => e.shadow_sm())
      .on_click(click).when(Boolean(glyph), (e) => e.child(icon(glyph, iconSize.inline))).child(label);
    const f = this.file;
    return v_flex().id(`diff-dialog-${this.uid}`).size_full().min_h(0).bg(inTab ? th.background : th.popover).text_color(th.foreground).text_size(type.body)
      .track_focus(this.handle).on_modifiers_changed((e) => { this.shift = Boolean(e.modifiers?.shift); })
      .child(h_flex().h(44).flex_none().px(space.xl).gap(space.md).items_center().border_b(1).border_color(th.border)
        .child(icon("git-branch", iconSize.inline).text_color(th.muted)).child(div().font_semibold().child(this.branch ?? ""))
        .child(h_flex().ml(space.lg).p(space.xs).gap(space.xs).rounded(radius.control).bg(th.raised)
          .child(seg("tab-changes", t("changes"), this.tab === "changes", (_e, cx) => this.setTab("changes", cx), "git-compare"))
          .child(seg("tab-history", t("history"), this.tab === "history", (_e, cx) => this.setTab("history", cx), "clock")))
        .child(div().flex_1())
        .when(queued > 0, (el) => el.child(h_flex().id("review").h(28).px(space.md).gap(space.md).items_center().rounded(radius.control).border_1().border_color(th.input).cursor_pointer().text_size(type.body)
          .hover((s) => s.bg(th.hover))
          .on_click(() => openOverlay({ mod: "herdr-ade", kind: "dialog", width: 620, height: 0.7, props: { part: "review", root: this.root } }))
          .child(icon("message", iconSize.inline)).child(t("reviewCount", { count: queued }))))
        .child(h_flex().p(space.xs).gap(space.xs).rounded(radius.control).bg(th.raised)
          .child(seg("v-unified", t("unified"), this.view === "unified", (_e, cx) => { this.setView("unified"); cx.notify(); }, "rows"))
          .child(seg("v-split", t("split"), this.view === "split", (_e, cx) => { this.setView("split"); cx.notify(); }, "columns")))
        .when(!inTab, (el) => el.child(div().id("close").size(26).flex().items_center().justify_center().rounded(radius.tiny).cursor_pointer().text_color(th.dim).hover((s) => s.bg(th.hover))
          .on_click(() => closeOverlay(props().overlay)).child(icon("x", iconSize.inline)))))
      .child(h_flex().flex_1().min_h(0)
        .when(showList, (el) => el.child(v_flex().w(340).flex_none().h_full().border_r(1).border_color(th.border)
          .child(this.tab === "changes" ? this.changesList(th) : this.historyList(th))))
        .child(v_flex().flex_1().min_w(0).h_full()
          .when(Boolean(f), (el) => el.child(h_flex().h(36).flex_none().px(space.xl).gap(space.lg).items_center().border_b(1).border_color(th.border)
            .child(badge(f.status, th)).child(div().flex_1().min_w(0).truncate().text_size(type.body).child(f.from ? `${f.from} → ${f.path}` : f.path))
            .when(this.staged !== null && !this.commit, (el) => el.child(div().px(space.md).py(space.xs).rounded(radius.tiny).bg(th.raised).text_size(type.meta).text_color(th.dim).child(this.staged ? t("stagedChanges") : t("unstagedChanges"))))
            .child(div().text_size(type.meta).text_color(th.ansi2).child(`+${f.add}`)).child(div().text_size(type.meta).text_color(th.ansi1).child(`-${f.del}`))
            .when(Boolean(!this.commit && this.root && this.diffHash), (el) => {
              const viewed = isFileViewed(this.root, f.path, this.diffHash);
              return el.child(h_flex().id(`diff-viewed-${this.uid}`).h(22).px(space.md).gap(space.xs).items_center().rounded(radius.tiny).cursor_pointer()
                .border_1().border_color(viewed ? th.accent : th.border)
                .bg(viewed ? th.accent + "18" : th.raised)
                .text_size(type.meta).text_color(viewed ? th.accent : th.muted)
                .hover((s) => s.bg(th.hover))
                .on_click((_e, cx) => this.toggleViewed(cx))
                .when(viewed, (e) => e.child(icon("check", iconSize.inline)))
                .child(t("viewed")));
            })
            .when(Boolean(this.root && f.status !== "D"), (el) => el.child(div().id("diff-open-file").size(24).flex().items_center().justify_center().rounded(radius.tiny).cursor_pointer()
              .text_color(th.dim).hover((s) => s.bg(th.hover).text_color(th.foreground)).tooltip(t("open"))
              .on_click((_e, cx) => openEditorFile(cx, { space: this.space, path: `${this.root}/${f.path}`, on: this.on, root: this.root }))
              .child(icon("file", iconSize.inline))))))
          .when(this.canActOnHunks(), (el) => {
            const bar = this.hunkActionBar(th);
            return bar ? el.child(bar) : el;
          })
          .child(this.diffBody(th))))
      .when(Boolean(this.error), (el) => el.child(div().px(space.xl).py(space.lg).border_t(1).border_color(th.border).text_size(type.body).text_color(th.ansi1).child(this.error)));
  }
}
