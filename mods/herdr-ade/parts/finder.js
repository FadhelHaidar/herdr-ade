// Find a file (cmd-k / ctrl-shift-k), like herdr-ade's command palette: the
// checkout's files (tracked and untracked, not ignored), fuzzy-ranked; Enter
// opens one in its own tab.
import { div, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Scrollbar, v_virtual_list, VirtualListScrollHandle } from "gpui-base";
import { props, theme, settings, exec, closeOverlay } from "herdr";
import { t } from "../lib/i18n.js";
import { READ, repoOf } from "../lib/git.js";
import { fileIcon } from "../lib/fileIcons.js";
import { openFile } from "../lib/editor.js";
import { localWindows, powershell } from "../lib/powershell.js";
import { icon } from "../lib/ui.js";
import { iconSize, radius, space, type } from "../lib/tokens.js";

const LIMIT = 200;
const FILE_CACHE_MAX = 2;
const FILE_CACHE_TTL_MS = 30_000;
const fileCache = new Map();

export function clearFinderCache() {
  fileCache.clear();
}

const listsEqual = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i]);

async function nonRepoFiles(root, on) {
  if (localWindows(on)) return powershell(String.raw`param($root)
    $root = [IO.Path]::GetFullPath($root).TrimEnd([char]'\') + '\'
    $dirs = [Collections.Generic.Stack[string]]::new()
    $dirs.Push($root)
    $count = 0
    while ($dirs.Count -and $count -lt 20000) {
      foreach ($item in (Get-ChildItem -LiteralPath ($dirs.Pop()) -Force -ErrorAction SilentlyContinue)) {
        if ($item.PSIsContainer) {
          if ($item.Name -notin '.git', 'node_modules' -and -not ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { $dirs.Push($item.FullName) }
        } else {
          [Console]::Write($item.FullName.Substring($root.Length).Replace('\', '/'))
          [Console]::Write([char]0)
          if ((++$count) -ge 20000) { break }
        }
      }
    }`, [root]);
  const r = await exec("sh", ["-c", 'cd "$1" && find . -type f -not -path "*/.git/*" -not -path "*/node_modules/*" | head -20000 | sed "s|^\\./||" | tr "\\n" "\\0"', "x", root], { on });
  if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
  return r.stdout;
}

// Subsequence match: consecutive letters, word starts and the file name score
// higher; shorter paths win ties. Null when the query isn't in the path.
export function score(query, path) {
  if (!query) return 0;
  const q = query.toLowerCase(), p = path.toLowerCase(), base = p.lastIndexOf("/") + 1;
  let s = 0, at = -1, run = 0;
  for (const ch of q) {
    const i = p.indexOf(ch, at + 1);
    if (i < 0) return null;
    run = i === at + 1 ? run + 1 : 0;
    s += 1 + run * 2 + (i >= base ? 2 : 0) + (i === 0 || "/._-".includes(p[i - 1]) ? 3 : 0);
    at = i;
  }
  if (p.slice(base).startsWith(q)) s += 10;
  return s - p.length * 0.01;
}

export class Finder {
  init(p, cx) {
    this.p = p;
    this.files = null; this.at = 0; this.closed = false;
    this.cachedFiles = null; this.cachedQuery = null; this.cachedShown = [];
    const cacheKey = `${p.on ?? ""}\u0000${p.cwd ?? ""}`;
    const hit = p.cwd ? fileCache.get(cacheKey) : null;
    if (hit && Date.now() - hit.at < FILE_CACHE_TTL_MS) {
      fileCache.delete(cacheKey);
      fileCache.set(cacheKey, hit);
      this.root = hit.root;
      this.files = hit.files;
    }
    this.scroll = VirtualListScrollHandle.new();
    this.input = InputState.new({ placeholder: t("findPlaceholder") });
    this.input.on("change", (_e, cx) => { this.at = 0; cx.notify(); });
    this.input.on("submit", (_e, cx) => this.pick(this.shown()[this.at], cx));
    this.input.focus();
    this.focusTask = cx.timer.after(200, () => { this.focusTask = null; this.input?.focus(); });
    cx.spawn(async (cx) => {
      try {
        const repo = await repoOf(p.cwd, p.on).catch(() => null);
        this.root = repo?.top ?? p.cwd;
        let names;
        if (repo?.top) {
          const r = await exec("git", [...READ, "ls-files", "--cached", "--others", "--exclude-standard", "-z"], { cwd: this.root, on: p.on });
          if (r.code !== 0) throw new Error(r.stderr || "Cannot list this repo");
          names = r.stdout;
        } else names = await nonRepoFiles(this.root, p.on);
        const nextFiles = [...new Set(names.split("\0").filter(Boolean))];
        if (p.cwd) {
          fileCache.delete(cacheKey);
          fileCache.set(cacheKey, { files: nextFiles, root: this.root, at: Date.now() });
          if (fileCache.size > FILE_CACHE_MAX) fileCache.delete(fileCache.keys().next().value);
        }
        if (this.closed) return;
        if (!listsEqual(this.files, nextFiles)) {
          this.files = nextFiles;
          this.at = Math.min(this.at, Math.max(0, this.shown().length - 1));
          cx.notify();
        }
      } catch (e) {
        if (!this.closed && !this.files) {
          this.files = [];
          this.error = String(e?.message ?? e);
          cx.notify();
        }
      }
    });
  }

  close() {
    this.closed = true;
    this.focusTask?.cancel();
    this.input?.release?.();
    this.scroll?.release?.();
  }

  shown() {
    const q = this.input.value().trim().replace(/\s+/g, "");
    if (!this.files) return [];
    if (this.cachedFiles === this.files && this.cachedQuery === q) return this.cachedShown;
    let result;
    if (!q) {
      result = this.files.slice(0, LIMIT);
    } else {
      const out = [];
      for (const f of this.files) { const s = score(q, f); if (s !== null) out.push([s, f]); }
      result = out.sort((a, b) => b[0] - a[0]).slice(0, LIMIT).map(([, f]) => f);
    }
    this.cachedFiles = this.files;
    this.cachedQuery = q;
    this.cachedShown = result;
    return result;
  }

  pick(file, cx) {
    if (!file || this.busy) return;
    this.busy = true; cx.notify();
    cx.spawn(async (cx) => {
      try { await openFile(cx, { space: this.p.space, path: `${this.root}/${file}`, on: this.p.on, root: this.root }); }
      finally { closeOverlay(props().overlay); }
    });
  }

  key(e, cx) {
    const n = this.shown().length;
    if (e.key === "escape") return closeOverlay(props().overlay);
    if ((e.key === "down" || e.key === "up") && n) {
      this.at = (this.at + (e.key === "down" ? 1 : n - 1)) % n;
      this.scroll?.scroll_to_item?.(this.at);
      cx.stop_propagation(); cx.notify();
    }
  }

  render() {
    const th = theme(), dark = Boolean(settings().dark);
    if (this.busy) return div();
    const rows = this.shown();
    const list = rows.length
      ? v_virtual_list(
          "finder-list",
          rows.length,
          30,
          (i) => rows[i],
          (range) => rows.slice(range.start, range.end).map((f, offset) => {
            const i = range.start + offset;
            const at = f.lastIndexOf("/"), name = f.slice(at + 1), dir = at > 0 ? f.slice(0, at) : "";
            return h_flex().id(`fd-${i}`).h(30).flex_none().px(space.lg).gap(space.lg).items_center().rounded(radius.control).cursor_pointer()
              .bg(i === this.at ? th.selected : th.popover)
              .on_hover((on, cx) => { if (on && this.at !== i) { this.at = i; cx.notify(); } })
              .child(image(fileIcon(f, false, false, dark)).size(16).flex_none())
              .child(div().flex_none().max_w(260).truncate().child(name))
              .child(div().flex_1().min_w(0).truncate().text_size(type.meta).text_color(th.dim).child(dir));
          }),
        ).track_scroll(this.scroll).on_item_click((file, cx) => this.pick(file, cx)).absolute().inset_0()
      : div().id("finder-list").absolute().inset_0().overflow_y_scroll().p(space.md)
          .when(this.files === null, (el) => el.child(div().p(space.xl).text_color(th.dim).child("…")))
          .when(this.files !== null && !rows.length, (el) => el.child(div().p(space.xl).text_color(th.dim).child(this.error ?? t("noMatches"))));
    return v_flex().id("finder").size_full().min_h(0).bg(th.popover).text_color(th.foreground).text_size(type.body)
      .on_key_down((e, cx) => this.key(e, cx))
      .child(h_flex().h(44).flex_none().px(space.xl).gap(space.lg).items_center().border_b(1).border_color(th.border)
        .child(icon("search", iconSize.header).text_color(th.dim))
        .child(div().flex_1().child(Input.new(this.input).h(32).text_size(type.primary).text_color(th.foreground))))
      .child(div().flex_1().min_w(0).min_h(0).relative()
        .child(list)
        .child(Scrollbar.vertical("finder-list").viewport_from_layout().absolute().inset_0()));
  }
}
