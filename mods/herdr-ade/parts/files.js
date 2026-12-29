// The Files panel: a lazy tree of the focused folder with file icons, git
// colors, gitignored entries dimmed, a right-click menu, and files opening in
// their own tab. Derived from Herdr's shipped `files` mod (Apache-2.0, see
// ../NOTICE); changed to 2code's flat look and behavior, translated text.
import { div, image } from "gpui-kit";
import { v_flex, h_flex, Scrollbar, ScrollHandle } from "gpui-base";
import { spaces, panes, focused, exec, watchFolder, theme, settings, window, layout, shared, setShared, openOverlay, notify, checking } from "herdr";
import { t } from "../lib/i18n.js";
import { READ, place, here, repoOf } from "../lib/git.js";
import { icon, find } from "../lib/ui.js";
import { iconSize, radius, space, type } from "../lib/tokens.js";
import { fileIcon } from "../lib/fileIcons.js";
import { openFile, fileKey } from "../lib/editor.js";
import { copyInto, moveInto as movePaths, distinctParents, duplicatePath, parentOf, pathExists, removeMany, rename, transferPaths } from "../lib/fileops.js";
import { localWindows, powershell, chunkArgs } from "../lib/powershell.js";
import { route, transfer } from "../lib/transfer.js";
import { UndoStack } from "../lib/undo.js";
import { poll, readStatus, invalidate, paused } from "../lib/repoCache.js";

function location() {
  const activeSpace = spaces().find((s) => s.active), f = focused();
  const pane = f?.pane ? panes().find((p) => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : activeSpace?.machine ?? null;
  // A file tab's pane is a mod pane with no folder; `f.cwd` is not its terminal's.
  // Keep the space's live folder, not where the space was made (often home).
  return { cwd: (pane ? pane.cwd : f?.cwd) || place(activeSpace), on, space: activeSpace?.id };
}
const key = () => JSON.stringify(location());
const PER_FOLDER = 500, TOTAL = 5000, MAX_SAVED_CONTEXTS = 16, WATCH_DEBOUNCE_MS = 300;
const LISTING_TTL_MS = 60_000, MAX_LISTING_ROOTS = 2, DRAG_PX = 4;
const normPath = (p) => String(p ?? "").replace(/\\/g, "/").replace(/\/+$/, "");

// A cheap, order-independent fingerprint of a set or a path->mark map. Two
// refreshes with the same values skip the redraw without comparing every row.
function hashText(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}
function setSignature(set) {
  let sum = 0, xor = 0;
  for (const value of set) {
    const h = hashText(value);
    sum = (sum + h) >>> 0; xor = (xor ^ h) >>> 0;
  }
  return `${set.size}:${sum}:${xor}`;
}
function markSignature(marks) {
  let count = 0, sum = 0, xor = 0;
  for (const path of Object.keys(marks)) {
    const h = hashText(`${path}\u0000${marks[path]}`);
    count++; sum = (sum + h) >>> 0; xor = (xor ^ h) >>> 0;
  }
  return `${count}:${sum}:${xor}`;
}
function entriesSignature(entries) {
  let sum = 0, xor = 0;
  for (const entry of entries) {
    const h = hashText(`${entry.dir ? "d" : "f"}\u0000${entry.name}`);
    sum = (sum + h) >>> 0; xor = (xor ^ h) >>> 0;
  }
  return `${entries.length}:${sum}:${xor}`;
}
const allScope = () => ({ all: true, root: false, paths: null });
const rootScope = () => ({ all: false, root: true, paths: null });
const pathsScope = (paths) => ({ all: false, root: false, paths: new Set(paths) });
function mergeScopes(a, b) {
  if (a.all || b.all) return allScope();
  return { all: false, root: a.root || b.root, paths: new Set([...(a.paths ?? []), ...(b.paths ?? [])]) };
}

const WIN_DIR_ITEM = "($_.PSIsContainer -and (-not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -or -not $_.LinkType -or ($_.Target -and [IO.Directory]::Exists(([IO.Path]::Combine([IO.Path]::GetDirectoryName($_.FullName), $_.Target[0]))))))";

async function windowsDirectories(paths, cwd, on) {
  const absPaths = paths.map((p) => (p ? `${cwd}/${p}` : cwd));
  const script = `$dirs = @($args); $out = @{}; foreach ($p in $dirs) { try { $items = @(Get-ChildItem -LiteralPath $p -Force -ErrorAction Stop | Where-Object Name -ne '.git' | Select-Object -First 501 | ForEach-Object { @{ name=$_.Name; dir=${WIN_DIR_ITEM} } }); $out[$p] = @{ ok=$true; items=$items } } catch { $out[$p] = @{ ok=$false; err=$_.Exception.Message } } }; $out | ConvertTo-Json -Compress -Depth 5`;
  const stdout = await powershell(script, absPaths, { on });
  const parsed = JSON.parse(stdout || "{}");
  return paths.map((rel, i) => {
    const val = parsed[absPaths[i]];
    if (val && typeof val === "object" && "ok" in val) {
      if (!val.ok) {
        if (!rel) throw new Error(val.err || `Cannot list ${absPaths[i]}`);
        return null;
      }
      return Array.isArray(val.items) ? val.items : (val.items ? [val.items] : []);
    }
    if (val && typeof val === "object") return [val];
    return rel ? null : [];
  });
}

async function directory(path, on) {
  const windowsDirectory = async () => {
    const stdout = await powershell(`param($p) @(Get-ChildItem -LiteralPath $p -Force -ErrorAction Stop | Where-Object Name -ne '.git' | Select-Object -First 501 | ForEach-Object { @{ name=$_.Name; dir=${WIN_DIR_ITEM} } }) | ConvertTo-Json -Compress`, [path], { on });
    const result = JSON.parse(stdout || "[]");
    return Array.isArray(result) ? result : [result];
  };
  if (!on && window()?.platform === "windows") return windowsDirectory();
  const script = 'n=0; for p in "$1"/* "$1"/.[!.]* "$1"/..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; name=${p##*/}; [ "$name" = .git ] && continue; if [ -d "$p" ]; then kind=d; else kind=f; fi; printf "%s\\0%s\\0" "$kind" "$name"; n=$((n+1)); [ "$n" -gt 500 ] && break; done; test -d "$1"';
  let r;
  try { r = await exec("sh", ["-c", script, "files", path], { on }); }
  catch (e) {
    if (on && String(e).includes("cannot start sh: program not found")) return windowsDirectory();
    throw e;
  }
  if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
  const fields = r.stdout.split("\0"), out = [];
  for (let i = 0; i + 1 < fields.length; i += 2) out.push({ name: fields[i + 1], dir: fields[i] === "d" });
  return out;
}

// herdr-ade's git colors: new files green, modified blue, deleted and conflicted red.
const markColor = (mark, th) => (mark === "U" || mark === "A" ? th.ansi2 : mark === "D" || mark === "C" ? th.ansi1 : th.ansi4);

export class Files {
  // Key commands ("herdr-ade.<name>" in keys.json) reach every shown copy; this
  // part takes the host's "focus" (pane.go, and after a popup closes) and the
  // delete binding, because a click alone gives a layout block no keyboard.
  command(name) {
    if (name === "focus") { if (this.isVisible()) this.h?.focus(); return; }
    if (name === "deleteSelected" && this.isVisible() && !this.loading && this.root) this.openDeleteDialog();
  }

  init(p, cx) {
    this.visibilityCheck = p?.isVisible ?? null;
    this.saved = new Map();
    this.entries = new Map(); this.folders = new Set(); this.capped = new Set(); this.pending = new Set(); this.marks = {}; this.dirty = new Set(); this.ignored = new Set();
    this.entryRev = 0; this.entrySigs = new Map(); this.markSig = "0:0:0"; this.dirtySig = "0:0:0"; this.ignoredSig = "0:0:0"; this.untrackedSig = "0:0:0"; this.shown = null; this.untrackedDirs = new Set(); this.listingCache = new Map();
    this.watchHandle = null; this.watchDebounce = null; this.watchPaths = new Set(); this.watched = null; this.watchFailed = null; this.needsRefreshOnShow = false;
    this.branch = null; this.paneBusy = {}; this.wasPaused = paused(); this.pendingScan = null;
    this.selected = new Set(); this.anchor = null; this.cursor = null; this.order = []; this.press = null; this.drop = null;
    this.pasting = false; this.pendingSelect = null; this.pasteTask = null; this.refocusTask = null;
    this.undo = new UndoStack(); this.undoing = false; this.undoReqTask = null;
    this.closed = false; this.clipSeq = 0;
    this.transfer = null; this.transferShowTimer = null; this.transferTickTimer = null;
    this.lastPasteNonce = shared("herdr-ade.filesPaste")?.nonce ?? null;
    this.lastUndoNonce = shared("herdr-ade.fileUndo")?.nonce ?? null;
    this.h = cx.focus_handle();
    this.treeScroll = ScrollHandle.new();
    if (this.isVisible()) this.refresh(cx);
    else this.needsRefreshOnShow = true;
    // The timer is the backstop: it re-reads the root and the Git marks, while
    // watchFolder reloads only the folders its changed paths reach. Without a
    // live watch (WSL and SSH spaces) the timer is the only trigger, so it runs
    // the full pass the old poll did.
    this.pollTask = poll(cx, (cx) => {
      if (!this.isVisible()) { this.needsRefreshOnShow = true; return; }
      this.refresh(cx, this.watchHandle ? rootScope() : allScope());
    });
  }

  isVisible() {
    if (this.visibilityCheck) return Boolean(this.visibilityCheck());
    const panel = find(layout(), "panel");
    return !panel || !panel.hidden;
  }

  onHide() {
    this.refocusTask?.cancel?.();
    this.refocusTask = null;
    this.press = null;
    this.drop = null;
    this.stopWatch();
    this.needsRefreshOnShow = true;
  }

  stopWatch() {
    this.watchDebounce?.cancel?.();
    this.watchDebounce = null;
    this.watchPaths?.clear();
    this.watchHandle?.cancel?.();
    this.watchHandle = null;
    this.watched = null;
  }

  close() {
    this.closed = true;
    this.pollTask?.cancel?.();
    this.pollTask = null;
    this.pasteTask?.cancel?.();
    this.pasteTask = null;
    this.undoReqTask?.cancel?.();
    this.undoReqTask = null;
    this.refocusTask?.cancel?.();
    this.refocusTask = null;
    this.clearTransferTimers();
    this.transfer = null;
    this.pasting = false;
    this.undoing = false;
    this.stopWatch();
    this.h?.release?.();
    this.treeScroll?.release?.();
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

  invalidateAndRefresh(cx, paths) {
    if (this.context?.gitTop) invalidate(this.context.gitTop, this.on);
    else if (this.root) invalidate(this.root, this.on);
    else invalidate();
    if (paths?.length) this.refresh(cx, pathsScope(paths));
    else this.refresh(cx);
  }

  // React to CLI file and Git changes (local, WSL and SSH) without waiting for
  // the poll: live branch switches, finished terminal commands, and refocus.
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
    if (changed) this.invalidateAndRefresh(cx);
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
          if (!this.current(context) || this.watched !== root) break;
          if (!batch?.length) { this.watched = null; break; }
          for (const path of batch) this.watchPaths.add(path);
          this.watchDebounce?.cancel?.();
          this.watchDebounce = cx.timer.after(WATCH_DEBOUNCE_MS, (nextCx) => {
            this.watchDebounce = null;
            const paths = [...this.watchPaths];
            this.watchPaths.clear();
            if (!paths.length || !this.current(context)) return;
            if (!this.isVisible()) {
              if (this.context?.gitTop) invalidate(this.context.gitTop, this.on);
              else invalidate();
              this.needsRefreshOnShow = true;
              return;
            }
            this.invalidateAndRefresh(nextCx, paths);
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

  current(context) {
    return this.context === context && key() === context.key;
  }

  applyEntries(path, entries, context) {
    if (!this.current(context) || (path && !this.folders.has(path))) return;
    const used = [...this.entries.entries()].filter(([p]) => p !== path).reduce((n, [, e]) => n + e.length, 0);
    const next = entries.slice(0, Math.max(0, Math.min(PER_FOLDER, TOTAL - used))).sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
    const signature = entriesSignature(next);
    if (this.entrySigs.get(path) !== signature) this.entryRev++;
    this.entrySigs.set(path, signature);
    this.entries.set(path, next);
    if (entries.length > PER_FOLDER || used + entries.length > TOTAL) this.capped.add(path);
    else this.capped.delete(path);
    this.limited = this.capped.size > 0;
  }

  async loadFolder(path, context) {
    const { on, cwd: root } = context;
    const entries = await directory(path ? `${root}/${path}` : root, on);
    this.applyEntries(path, entries, context);
  }

  // The expanded folders a watch batch reaches: root for a root-level entry,
  // every expanded ancestor for a deeper one. null means refresh everything.
  affected(paths) {
    const root = this.normRoot ?? "";
    const windows = window()?.platform === "windows";
    const fold = (path) => (windows ? path.toLowerCase() : path);
    const base = fold(root);
    const known = windows ? new Map([...this.folders].map((folder) => [folder.toLowerCase(), folder])) : null;
    const rootDirs = new Set((this.entries.get("") ?? []).filter((entry) => entry.dir).map((entry) => fold(entry.name)));
    const reload = new Set();
    for (const raw of paths) {
      const path = normPath(raw);
      if (!path) return null;
      const cmp = fold(path);
      if (cmp === base) return null;
      if (base ? !cmp.startsWith(base + "/") : !cmp.startsWith("/")) return null;
      const rel = path.slice(root ? root.length + 1 : 1);
      if (!rel.includes("/")) { reload.add(""); continue; }
      // A new first-level folder can arrive as a child path only; the root row is new.
      if (!rootDirs.has(fold(rel.slice(0, rel.indexOf("/"))))) reload.add("");
      for (let at = rel.lastIndexOf("/"); at > 0; at = rel.lastIndexOf("/", at - 1)) {
        const folder = rel.slice(0, at);
        const match = known ? known.get(folder.toLowerCase()) : (this.folders.has(folder) ? folder : undefined);
        if (match !== undefined) reload.add(match);
      }
    }
    return reload;
  }

  // One Git listing per checkout and host for a minute: these change far less
  // often than a poll. `keep` decides which entries matter: every ignored path,
  // or only the folders Git collapses because nothing inside them is tracked.
  async readListing(kind, root, on, args, keep) {
    const cacheKey = `${kind}\u0000${on ?? ""}\u0000${root}`;
    const hit = this.listingCache.get(cacheKey);
    if (hit && Date.now() - hit.at < LISTING_TTL_MS) return hit;
    const r = await exec("git", [...READ, ...args], { cwd: root, on }).catch(() => null);
    const set = new Set();
    if (r?.code === 0) {
      const rootNorm = normPath(root);
      for (const p of r.stdout.split("\0").filter(Boolean).slice(0, TOTAL)) {
        if (keep(p)) set.add(`${rootNorm}/${p.replace(/\/$/, "")}`);
      }
    }
    if (r?.code !== 0) return { set, sig: setSignature(set) };
    const entry = { at: Date.now(), set, sig: setSignature(set) };
    this.listingCache.delete(cacheKey);
    this.listingCache.set(cacheKey, entry);
    if (this.listingCache.size > MAX_LISTING_ROOTS) this.listingCache.delete(this.listingCache.keys().next().value);
    return entry;
  }

  // What the last redraw showed, in cheap pieces: the loader bumps entryRev
  // only when a folder's rows really changed, and the signatures cover marks
  // and the dimmed/dirty membership without comparing every row.
  viewSnapshot() {
    return JSON.stringify([
      this.entries.size, this.entryRev, [...this.folders].sort().join("\u0000"),
      this.markSig, this.dirtySig, this.ignoredSig, this.untrackedSig,
      this.error ?? "", Boolean(this.limited), Boolean(this.loading && !this.entries.get("")?.length),
    ]);
  }

  notifyIfChanged(cx) {
    const snapshot = this.viewSnapshot();
    if (snapshot === this.shown) return false;
    this.shown = snapshot;
    cx.notify();
    return true;
  }

  queue(scope) {
    this.pendingScan = this.pendingScan ? mergeScopes(this.pendingScan, scope) : scope;
  }

  refresh(cx, scope = allScope()) {
    const { cwd, on } = location(), next = key();
    const { space, branch } = here();
    if (next !== this.context?.key) {
      this.stopWatch();
      if (this.context) {
        this.saved.delete(this.context.key);
        this.saved.set(this.context.key, { folders: this.folders, undo: this.undo });
        if (this.saved.size > MAX_SAVED_CONTEXTS) this.saved.delete(this.saved.keys().next().value);
      }
      const saved = this.saved.get(next);
      this.context = { key: next, cwd, on, gitTop: undefined }; this.root = cwd; this.normRoot = normPath(cwd); this.on = on; this.entries = new Map(); this.folders = new Set(saved?.folders); this.undo = saved?.undo ?? new UndoStack();
      this.watchFailed = null;
      this.branch = branch; this.paneBusy = this.snapshotPanes(space); this.pendingScan = null;
      this.pending = new Set(); this.marks = {}; this.dirty = new Set(); this.ignored = new Set(); this.error = null;
      this.capped = new Set(); this.limited = false;
      this.entryRev = 0; this.entrySigs = new Map(); this.markSig = "0:0:0"; this.dirtySig = "0:0:0"; this.ignoredSig = "0:0:0"; this.untrackedSig = "0:0:0"; this.shown = null; this.untrackedDirs = new Set();
      this.selected = new Set(); this.anchor = null; this.cursor = null; this.order = []; this.press = null; this.drop = null; this.pendingSelect = null;
      this.loading = false;
      scope = allScope();
    } else {
      this.branch = branch;
    }
    if (!cwd) return;
    if (this.loading) { this.queue(scope); return; }
    const context = this.context;
    let full = Boolean(scope.all), folders = null;
    if (!full) {
      const list = new Set();
      if (scope.root) list.add("");
      if (scope.paths?.size) {
        const reached = this.affected(scope.paths);
        if (reached === null) full = true;
        else for (const folder of reached) list.add(folder);
      }
      if (!full) folders = [...list];
    }
    if (full) { this.capped.clear(); this.limited = false; }
    this.loading = true;
    cx.spawn(async (cx) => {
      try {
        const list = folders ?? ["", ...this.folders];
        const foldersTask = (async () => {
          if (!on && window()?.platform === "windows" && list.length > 1) {
            const absFor = (rel) => (rel ? `${cwd}/${rel}` : cwd);
            const chunks = chunkArgs(list.map((rel) => ({ rel, abs: absFor(rel) })).map((x) => x.abs), 20, 20_000);
            let idx = 0;
            for (const absChunk of chunks) {
              if (!this.current(context)) return;
              const chunk = list.slice(idx, idx + absChunk.length);
              idx += absChunk.length;
              const results = await windowsDirectories(chunk, cwd, on);
              for (let j = 0; j < chunk.length; j++) {
                if (results[j] === null) {
                  const gone = chunk[j];
                  this.folders.delete(gone);
                  if (this.entries.delete(gone)) this.entryRev++;
                  this.entrySigs.delete(gone);
                  this.capped.delete(gone);
                  this.limited = this.capped.size > 0;
                } else {
                  this.applyEntries(chunk[j], results[j], context);
                }
              }
            }
          } else {
            for (let i = 0; i < list.length; i += 6) {
              if (!this.current(context)) return;
              await Promise.all(list.slice(i, i + 6).map((path) => this.loadFolder(path, context)));
            }
          }
          if (!this.current(context)) return;
          this.error = null;
          this.watch(cwd, cx);
          this.notifyIfChanged(cx);
        })();
        const gitTask = (async () => {
          if (context.gitTop === undefined) {
            const repo = await repoOf(cwd, on).catch(() => null);
            context.gitTop = repo?.top ?? null;
          }
          const marks = {}, dirty = new Set();
          let ignored = new Set(), ignoredSig = "0:0:0", untrackedDirs = new Set(), untrackedSig = "0:0:0";
          if (context.gitTop) {
            const root = context.gitTop, rootNorm = normPath(root);
            const [ign, dirs, status] = await Promise.all([
              this.readListing("ignored", root, on, ["ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z"], () => true),
              this.readListing("untracked", root, on, ["ls-files", "--others", "--exclude-standard", "--directory", "-z"], (path) => path.endsWith("/")),
              readStatus(root, on).catch(() => null),
            ]);
            ignored = ign.set; ignoredSig = ign.sig;
            untrackedDirs = dirs.set; untrackedSig = dirs.sig;
            // The same scan the Source Control panel and the top bar read.
            if (status) {
              const entries = [
                ...status.conflicts.map((f) => [f.path, "C"]),
                ...status.staged.map((f) => [f.path, f.status === "A" ? "A" : f.status === "D" ? "D" : "M"]),
                ...status.unstaged.map((f) => [f.path, f.status === "D" ? "D" : "M"]),
                ...status.untracked.map((f) => [f.path, "U"]),
              ];
              for (const [name, mark] of entries.slice(0, TOTAL)) {
                const path = `${rootNorm}/${name}`;
                marks[path] = mark;
                for (let at = path.lastIndexOf("/"); at > rootNorm.length; at = path.lastIndexOf("/", at - 1)) dirty.add(path.slice(0, at));
              }
            }
          }
          if (!this.current(context)) return;
          this.marks = marks; this.markSig = markSignature(marks);
          this.dirty = dirty; this.dirtySig = setSignature(dirty);
          this.ignored = ignored; this.ignoredSig = ignoredSig;
          this.untrackedDirs = untrackedDirs; this.untrackedSig = untrackedSig;
        })();
        await Promise.all([foldersTask, gitTask]);
      } catch (e) { if (this.current(context)) this.error = String(e); }
      finally {
        if (this.context === context) {
          this.loading = false;
          let appliedSelection = false;
          if (this.pendingSelect?.length) {
            const windows = localWindows(this.on);
            const rawRoot = String(this.root).replace(/\\/g, "/").replace(/\/+$/, "");
            const cmpRoot = windows ? rawRoot.toLowerCase() : rawRoot;
            const loaded = [];
            for (const abs of this.pendingSelect) {
              const rawAbs = String(abs).replace(/\\/g, "/");
              const cmpAbs = windows ? rawAbs.toLowerCase() : rawAbs;
              if (!cmpAbs.startsWith(cmpRoot + "/")) continue;
              const rel = rawAbs.slice(rawRoot.length + 1), slash = rel.lastIndexOf("/");
              const folder = slash < 0 ? "" : rel.slice(0, slash), name = slash < 0 ? rel : rel.slice(slash + 1);
              if ((this.entries.get(folder) ?? []).some((e) => e.name === name)) {
                loaded.push(`${this.root.replace(/[\\/]+$/, "")}/${rel}`);
              }
            }
            if (loaded.length) {
              this.selected = new Set(loaded);
              this.anchor = loaded[0];
              this.cursor = loaded[0];
              this.pendingSelect = null;
              appliedSelection = true;
            } else if (this.entries.get("") && !this.pendingScan) {
              this.pendingSelect = null;
            }
          }
          this.pruneSelection();
          const pending = this.pendingScan;
          this.pendingScan = null;
          if (!this.notifyIfChanged(cx) && appliedSelection) cx.notify();
          if (pending) this.refresh(cx, pending);
        }
      }
    });
  }

  // Paths dropped from outside the app are absolute on the machine that owns
  // Explorer, so a Windows path heading into a WSL or SSH space is translated
  // first; one that cannot be is left out.
  async dropPaths(paths) {
    if (!this.on) return paths;
    const out = [];
    for (const path of paths) {
      if (!/^[A-Za-z]:[\\/]/.test(path) && !path.startsWith("\\\\")) { out.push(path); continue; }
      const r = await exec("wslpath", ["-u", path], { on: this.on }).catch(() => null);
      if (r?.code === 0 && r.stdout.trim()) out.push(r.stdout.trim());
    }
    return out;
  }

  // A drop copies into a folder: the row's own folder, a file row's parent, or
  // the space root for the empty part of the tree. Names already there are
  // skipped by the same batch copy the menu uses.
  isBusy() {
    return Boolean(this.pasting || this.undoing || this.transfer);
  }

  // `tab.new` / `tab.select` move focus to the main pane in Herdr even when
  // EditorPart skips `state.focus()`, so pull focus back to the tree after opening.
  keepFocus(cx) {
    if (this.isVisible()) this.h?.focus();
    this.refocusTask?.cancel?.();
    this.refocusTask = cx.timer?.after?.(40, () => {
      this.refocusTask = null;
      if (this.isVisible()) this.h?.focus();
    }) ?? null;
  }

  openPreview(abs, on, root, cx) {
    const context = this.context, started = Date.now();
    this.keepFocus(cx);
    cx.spawn(async (cx) => {
      await openFile(cx, { path: abs, on, root, autoFocus: false });
      if (Date.now() - started < 150 && this.current(context) && this.isVisible()) this.h?.focus();
    });
  }

  clearTransferTimers() {
    this.transferShowTimer?.cancel?.();
    this.transferShowTimer = null;
    this.transferTickTimer?.cancel?.();
    this.transferTickTimer = null;
  }

  startTransfer(verb, total, cx, { cancellable = true } = {}) {
    this.clearTransferTimers();
    const state = { verb, total: Math.max(1, total || 1), index: 1, name: "", leg: null, phase: "transfer", cancellable, startedAt: Date.now(), stop: false, shown: false, elapsed: 0 };
    this.transfer = state;
    this.transferShowTimer = cx.timer.after(250, (nextCx) => {
      this.transferShowTimer = null;
      if (this.transfer !== state) return;
      state.shown = true;
      state.elapsed = Math.floor((Date.now() - state.startedAt) / 1000);
      nextCx.notify();
    });
    this.transferTickTimer = cx.timer.every(1000, (nextCx) => {
      if (this.transfer !== state) return;
      state.elapsed = Math.floor((Date.now() - state.startedAt) / 1000);
      if (state.shown) nextCx.notify();
    });
    return state;
  }

  updateTransfer(info, cx) {
    const state = this.transfer;
    if (!state || !info) return;
    if (info.index != null) state.index = info.index;
    if (info.total != null) state.total = Math.max(1, info.total);
    if (info.name !== undefined) state.name = info.name;
    if (info.leg !== undefined) state.leg = info.leg;
    if (info.phase) state.phase = info.phase;
    if (state.shown) cx.notify();
  }

  finishTransfer(state, cx) {
    if (!state || this.transfer !== state) return;
    const wasShown = Boolean(state.shown);
    this.clearTransferTimers();
    this.transfer = null;
    if (wasShown) cx.notify();
  }

  cancelTransfer(cx) {
    if (!this.transfer || !this.transfer.cancellable || this.transfer.phase === "finishing" || this.transfer.stop) return;
    this.transfer.stop = true;
    cx.notify();
  }

  expandTo(folder, destRoot, destOn) {
    const windows = localWindows(destOn);
    const rawFolder = String(folder).replace(/\\/g, "/").replace(/\/+$/, "");
    const rawRoot = String(destRoot).replace(/\\/g, "/").replace(/\/+$/, "");
    const cmpFolder = windows ? rawFolder.toLowerCase() : rawFolder;
    const cmpRoot = windows ? rawRoot.toLowerCase() : rawRoot;
    if (cmpFolder.startsWith(cmpRoot + "/")) {
      const parts = rawFolder.slice(rawRoot.length + 1).split("/").filter(Boolean);
      for (let i = 1; i <= parts.length; i++) this.folders.add(parts.slice(0, i).join("/"));
    }
  }

  dropInto(folder, event, cx) {
    const paths = Array.isArray(event?.paths) ? event.paths.filter(Boolean) : [];
    if (!paths.length || !folder || this.isBusy()) return;
    const destOn = this.on ?? null;
    const undo = this.undo;
    const tr = this.startTransfer("copy", paths.length, cx, { cancellable: false });
    cx.spawn(async (cx) => {
      try {
        const local = await this.dropPaths(paths);
        if (!local.length) {
          notify({ title: t("copiedMany", { done: 0, skipped: paths.length }), level: "error" });
          return;
        }
        const { done, skipped, failed = 0, items = [] } = await copyInto(local, folder, destOn, { detailed: true });
        if (items.length) {
          undo?.record({
            kind: "copy",
            srcOn: destOn,
            destOn,
            dest: folder,
            items: items.map((x) => ({ ...x, dir: false })),
          });
        }
        this.invalidateAndRefresh(cx);
        notify({ title: t("copiedMany", { done, skipped: skipped + paths.length - local.length }), timeout: 3000 });
        if (failed > 0) notify({ title: t("pasteFailed", { error: `${failed}` }), level: "error" });
      } catch (e) { notify({ title: String(e?.message ?? e), level: "error" }); }
      finally { this.finishTransfer(tr, cx); }
    });
  }

  // Selection is by absolute path, which is what the file operations take, and
  // in draw order, so a shift-click is a slice of `this.order`.
  select(abs, { toggle = false, range = false } = {}) {
    if (range && this.anchor) {
      const from = this.order.indexOf(this.anchor), to = this.order.indexOf(abs);
      if (from >= 0 && to >= 0) {
        this.selected = new Set(this.order.slice(Math.min(from, to), Math.max(from, to) + 1));
        this.cursor = abs;
        return;
      }
    }
    if (toggle) {
      if (this.selected.has(abs)) this.selected.delete(abs); else this.selected.add(abs);
      this.anchor = abs;
      this.cursor = abs;
      return;
    }
    this.selected = new Set([abs]); this.anchor = abs; this.cursor = abs;
  }

  // A dragged or pasted set cannot land inside itself or inside one of its own folders.
  canDrop(folder, paths = this.selected) {
    if (!folder) return false;
    const windows = localWindows(this.on);
    const fold = (p) => {
      const raw = String(p ?? "").replace(/\\/g, "/");
      const s = raw.length > 1 ? raw.replace(/\/+$/, "") : raw;
      return windows ? s.toLowerCase() : s;
    };
    const dest = fold(folder);
    for (const raw of paths) {
      const abs = fold(raw);
      if (!abs) continue;
      if (abs === dest || (abs === "/" ? dest.startsWith("/") : dest.startsWith(abs + "/"))) return false;
    }
    return true;
  }

  clipboard(mode) {
    if (!this.root || !this.selected.size) return;
    const items = distinctParents(
      [...this.selected].map((path) => ({ path, dir: Boolean(this.entryFor(path)?.dir) })),
      { windows: localWindows(this.on) },
    );
    if (!items.length) return;
    setShared("herdr-ade.fileClipboard", { items, on: this.on ?? null, mode, nonce: `${Date.now()}:${++this.clipSeq}` });
  }

  pasteFolder() {
    const abs = (this.cursor && this.selected.has(this.cursor)) ? this.cursor : [...this.selected][0];
    if (!abs) return this.root;
    const entry = this.entryFor(abs);
    if (!entry) return this.root;
    return entry.dir ? abs : (parentOf(abs) || this.root);
  }

  paste(folder, cx) {
    if (this.isBusy() || !folder) return;
    const clip = shared("herdr-ade.fileClipboard");
    if (!clip?.items?.length || (clip.mode !== "copy" && clip.mode !== "cut")) {
      notify({ title: t("nothingToPaste"), timeout: 3000 });
      return;
    }
    const srcOn = clip.on ?? null, destOn = this.on ?? null, destRoot = this.root;
    if (srcOn === destOn && !this.canDrop(folder, clip.items.map((x) => x.path))) {
      notify({ title: t("pasteIntoItself"), level: "error" });
      return;
    }
    const context = this.context, undo = this.undo;
    this.pasting = true;
    let tr = null;
    const opts = {
      onProgress: (info) => this.updateTransfer(info, cx),
      shouldStop: () => Boolean(this.closed || tr?.stop),
    };
    cx.spawn(async (cx) => {
      try {
        let result;
        if (srcOn === destOn) {
          tr = this.startTransfer(clip.mode === "cut" ? "move" : "copy", clip.items.length, cx);
          result = await transferPaths(clip.items, folder, clip.mode, destOn, opts);
        } else {
          const plan = await route(srcOn, destOn);
          if (plan?.kind === "refused") {
            notify({
              title: plan.code === "machineUnreachable"
                ? t("machineUnreachable", { machine: plan.detail })
                : t("pasteUnsupported"),
              level: "error",
            });
            return;
          }
          tr = this.startTransfer(clip.mode === "cut" ? "move" : "copy", clip.items.length, cx);
          result = await transfer(clip.items, folder, clip.mode, srcOn, destOn, plan, opts);
        }
        const { done = [], failed = [], pairs = [], unchanged = [], cancelled = false, permanentFallback = false, sourceError = null } = result;
        const cutCommitted = clip.mode === "cut" && !cancelled && failed.length === 0 && done.length > 0;
        const clipNonce = cutCommitted ? `${Date.now()}:${++this.clipSeq}` : null;
        if (srcOn === destOn) {
          if (pairs.length) {
            undo?.record(clip.mode === "cut"
              ? { kind: "move", on: destOn, items: pairs, fromCut: true, ...(clipNonce ? { clipNonce } : {}) }
              : { kind: "copy", srcOn, destOn, dest: folder, items: pairs });
          } else if (unchanged.length && !done.length && !failed.length) {
            notify({ title: t("cannotUndoNoop"), timeout: 2500 });
            return;
          }
        } else if (clip.mode === "copy" && pairs.length) {
          undo?.record({ kind: "copy", srcOn, destOn, dest: folder, items: pairs });
        } else if (cutCommitted) {
          undo?.record({ kind: "barrier", op: "crossCut" });
        } else if (clip.mode === "cut" && pairs.length) {
          // Partial or cancelled cross-machine cut leaves copies on dest with sources untouched.
          undo?.record({ kind: "copy", srcOn, destOn, dest: folder, items: pairs });
        }
        if (cutCommitted) {
          setShared("herdr-ade.fileClipboard", { items: done, on: destOn, mode: "copy", nonce: clipNonce });
        }
        if (permanentFallback) {
          notify({ title: t("sourcesDeletedPermanently"), level: "warning", timeout: 5000 });
        }
        if (sourceError) {
          notify({ title: t("cutSourceRemoveFailed", { error: sourceError }), level: "error" });
        }
        if (done.length && this.current(context)) {
          this.expandTo(folder, destRoot, destOn);
          this.pendingSelect = done.map((x) => x.path);
          this.invalidateAndRefresh(cx);
        }
        if (cancelled) {
          notify({ title: t("pasteCancelled", { done: done.length, total: clip.items.length }), timeout: 3000 });
          if (failed.length > 0) notify({ title: t("pasteFailed", { error: failed[0].error }), level: "error" });
        } else if (failed.length === 0 && done.length > 0) {
          notify({ title: t("pastedDone", { done: done.length }), timeout: 3000 });
        } else if (failed.length > 0) {
          notify({ title: t("pastedMany", { done: done.length, failed: failed.length }), timeout: 3000 });
          notify({ title: t("pasteFailed", { error: failed[0].error }), level: "error" });
        }
        if (!cancelled && done.length === 1 && !done[0].dir && this.current(context)) {
          this.openPreview(done[0].path, destOn, destRoot, cx);
        }
      } catch (e) {
        notify({ title: t("pasteFailed", { error: String(e?.message ?? e) }), level: "error" });
      } finally {
        this.pasting = false;
        this.finishTransfer(tr, cx);
      }
    });
  }

  hasDirtyPath(items, on) {
    const dirtyMap = shared("herdr-ade.dirty") ?? {};
    const machine = on ?? null;
    const prefix = `${machine ?? ""}:`;
    const windows = localWindows(machine);
    const fold = (p) => {
      const s = String(p ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
      return windows ? s.toLowerCase() : s;
    };
    const keys = Object.keys(dirtyMap).filter((k) => dirtyMap[k] && k.startsWith(prefix));
    if (!keys.length) return false;
    return items.some((it) => {
      if (dirtyMap[fileKey(it.to, machine)]) return true;
      const target = fold(it.to);
      return keys.some((k) => {
        const p = fold(k.slice(prefix.length));
        return p === target || (Boolean(it.dir) && p.startsWith(target + "/"));
      });
    });
  }

  performUndo(cx) {
    if (!this.isVisible() || this.isBusy() || !this.root) return;
    const undo = this.undo;
    const entry = undo.peekUndo();
    if (!entry) { notify({ title: t("nothingToUndo"), timeout: 2500 }); return; }
    undo.popUndo();
    if (entry.kind === "barrier") {
      notify({ title: t(entry.op === "crossCut" ? "cannotUndoCrossCut" : entry.op === "create" ? "cannotUndoCreate" : "cannotUndoDelete"), timeout: 3000 });
      return;
    }
    const context = this.context;
    this.undoing = true;
    cx.spawn(async (cx) => {
      try {
        if (entry.kind === "move") {
          const reverted = [], errors = [];
          for (const it of entry.items) {
            if (!(await pathExists(it.to, entry.on))) { errors.push(t("undoMissing")); continue; }
            try { await rename(it.to, it.from, entry.on); reverted.push(it); }
            catch (e) { errors.push(String(e?.message ?? e)); }
          }
          if (reverted.length) {
            undo.pushRedo({ ...entry, items: reverted });
            if (entry.fromCut && entry.clipNonce && shared("herdr-ade.fileClipboard")?.nonce === entry.clipNonce) {
              setShared("herdr-ade.fileClipboard", { items: reverted.map((x) => ({ path: x.from, dir: x.dir })), on: entry.on, mode: "cut", nonce: `${Date.now()}:${++this.clipSeq}` });
            }
            if (this.current(context) && (this.on ?? null) === (entry.on ?? null)) {
              if (this.isVisible()) {
                for (const it of reverted) this.expandTo(parentOf(it.from) || this.root, this.root, this.on);
                this.pendingSelect = reverted.map((x) => x.from);
                this.invalidateAndRefresh(cx);
                this.h?.focus();
              } else {
                invalidate(this.context?.gitTop || this.root, this.on);
                this.needsRefreshOnShow = true;
              }
            }
            notify({ title: t("undidMove", { count: reverted.length }), timeout: 3000 });
          }
          if (errors.length) notify({ title: t("undoFailed", { error: errors[0] }), level: "error" });
        } else if (entry.kind === "copy") {
          if (this.hasDirtyPath(entry.items, entry.destOn)) {
            undo.pushUndo(entry);
            notify({ title: t("undoDirtyOpen"), level: "error" });
            return;
          }
          const present = [], missing = [];
          for (const it of entry.items) {
            if (await pathExists(it.to, entry.destOn)) present.push(it);
            else missing.push(it);
          }
          if (!present.length) {
            notify({ title: t("undoFailed", { error: t("undoMissing") }), level: "error" });
            return;
          }
          try {
            await removeMany(present.map((x) => x.to), entry.destOn);
          } catch (e) {
            undo.pushUndo(entry);
            const msg = String(e?.message ?? e);
            notify({ title: /trash is unavailable/i.test(msg) ? t("undoTrashUnavailable") : t("undoFailed", { error: msg }), level: "error" });
            return;
          }
          undo.pushRedo({ ...entry, items: present });
          if (this.current(context) && (this.on ?? null) === (entry.destOn ?? null)) {
            if (this.isVisible()) {
              this.invalidateAndRefresh(cx);
              this.h?.focus();
            } else {
              invalidate(this.context?.gitTop || this.root, this.on);
              this.needsRefreshOnShow = true;
            }
          }
          notify({ title: t("undidCopy", { count: present.length }), timeout: 3000 });
          if (missing.length) notify({ title: t("undoFailed", { error: t("undoMissingMany", { count: missing.length }) }), level: "error" });
        }
      } catch (e) {
        notify({ title: t("undoFailed", { error: String(e?.message ?? e) }), level: "error" });
      } finally {
        this.undoing = false;
      }
    });
  }

  performRedo(cx) {
    if (!this.isVisible() || this.isBusy() || !this.root) return;
    const undo = this.undo;
    const entry = undo.peekRedo();
    if (!entry) { notify({ title: t("nothingToRedo"), timeout: 2500 }); return; }
    undo.popRedo();
    const context = this.context;
    this.undoing = true;
    let tr = null;
    cx.spawn(async (cx) => {
      try {
        if (entry.kind === "move") {
          const redone = [], errors = [];
          for (const it of entry.items) {
            if (!(await pathExists(it.from, entry.on))) { errors.push(t("undoMissing")); continue; }
            try { await rename(it.from, it.to, entry.on); redone.push(it); }
            catch (e) { errors.push(String(e?.message ?? e)); }
          }
          if (redone.length) {
            undo.pushUndo({ ...entry, items: redone });
            if (this.current(context) && (this.on ?? null) === (entry.on ?? null)) {
              if (this.isVisible()) {
                for (const it of redone) this.expandTo(parentOf(it.to) || this.root, this.root, this.on);
                this.pendingSelect = redone.map((x) => x.to);
                this.invalidateAndRefresh(cx);
                this.h?.focus();
              } else {
                invalidate(this.context?.gitTop || this.root, this.on);
                this.needsRefreshOnShow = true;
              }
            }
            notify({ title: t("redidMove", { count: redone.length }), timeout: 3000 });
          }
          if (errors.length) notify({ title: t("redoFailed", { error: errors[0] }), level: "error" });
        } else if (entry.kind === "copy") {
          if ((entry.srcOn ?? null) === (entry.destOn ?? null)) {
            const redone = [], errors = [];
            for (const it of entry.items) {
              if (!(await pathExists(it.from, entry.srcOn))) { errors.push(t("undoMissing")); continue; }
              try { await duplicatePath(it.from, it.to, entry.destOn); redone.push(it); }
              catch (e) { errors.push(String(e?.message ?? e)); }
            }
            if (redone.length) {
              undo.pushUndo({ ...entry, items: redone });
              if (this.current(context) && (this.on ?? null) === (entry.destOn ?? null)) {
                if (this.isVisible()) {
                  for (const it of redone) this.expandTo(parentOf(it.to) || this.root, this.root, this.on);
                  this.pendingSelect = redone.map((x) => x.to);
                  this.invalidateAndRefresh(cx);
                  this.h?.focus();
                } else {
                  invalidate(this.context?.gitTop || this.root, this.on);
                  this.needsRefreshOnShow = true;
                }
              }
              notify({ title: t("redidCopy", { count: redone.length }), timeout: 3000 });
            }
            if (errors.length) notify({ title: t("redoFailed", { error: errors[0] }), level: "error" });
          } else {
            const plan = await route(entry.srcOn, entry.destOn);
            if (plan?.kind === "refused") {
              undo.pushRedo(entry);
              notify({
                title: plan.code === "machineUnreachable"
                  ? t("machineUnreachable", { machine: plan.detail })
                  : t("pasteUnsupported"),
                level: "error",
              });
              return;
            }
            const srcItems = entry.items.map((x) => ({ path: x.from, dir: x.dir }));
            tr = this.startTransfer("copy", srcItems.length, cx);
            const res = await transfer(srcItems, entry.dest, "copy", entry.srcOn, entry.destOn, plan, {
              onProgress: (info) => this.updateTransfer(info, cx),
              shouldStop: () => Boolean(this.closed || tr?.stop),
            });
            if (res.pairs?.length) {
              undo.pushUndo({ kind: "copy", srcOn: entry.srcOn, destOn: entry.destOn, dest: entry.dest, items: res.pairs });
              if (this.current(context) && (this.on ?? null) === (entry.destOn ?? null)) {
                if (this.isVisible()) {
                  this.expandTo(entry.dest, this.root, this.on);
                  this.pendingSelect = res.pairs.map((x) => x.to);
                  this.invalidateAndRefresh(cx);
                  this.h?.focus();
                } else {
                  invalidate(this.context?.gitTop || this.root, this.on);
                  this.needsRefreshOnShow = true;
                }
              }
            }
            if (res.cancelled) {
              notify({ title: t("pasteCancelled", { done: res.done.length, total: srcItems.length }), timeout: 3000 });
            } else if (res.failed.length === 0 && res.done.length > 0) {
              notify({ title: t("redidCopy", { count: res.done.length }), timeout: 3000 });
            }
            if (res.failed.length > 0) {
              notify({ title: t("redoFailed", { error: res.failed[0].error }), level: "error" });
            }
          }
        }
      } catch (e) {
        notify({ title: t("redoFailed", { error: String(e?.message ?? e) }), level: "error" });
      } finally {
        this.undoing = false;
        this.finishTransfer(tr, cx);
      }
    });
  }

  beginPress(entry, path, abs, event, cx) {
    this.h?.focus();
    const m = event?.modifiers ?? {};
    if (m.platform || m.control) { this.select(abs, { toggle: true }); this.press = null; cx.notify(); return; }
    if (m.shift) { this.select(abs, { range: true }); this.press = null; cx.notify(); return; }
    const wasMulti = this.selected.has(abs) && this.selected.size > 1;
    if (!this.selected.has(abs)) this.select(abs);
    this.press = { path, abs, dir: Boolean(entry.dir), wasMulti, x: event?.position?.x ?? 0, y: event?.position?.y ?? 0, moved: false };
    cx.notify();
  }

  // A move past DRAG_PX turns the press into a drag; the folder under the
  // pointer is the drop target and gets the highlight.
  overRow(entry, abs, event, cx) {
    const press = this.press;
    if (!press) return;
    if (event?.pressed_button !== undefined && event.pressed_button !== "left") {
      this.cancelPress(cx);
      return;
    }
    const dx = (event?.position?.x ?? 0) - press.x, dy = (event?.position?.y ?? 0) - press.y;
    if (!press.moved) {
      if (dx * dx + dy * dy < DRAG_PX * DRAG_PX) return;
      press.moved = true;
    }
    const drop = entry.dir && this.canDrop(abs) ? abs : null;
    if (drop !== this.drop) { this.drop = drop; cx.notify(); }
  }

  endPress(entry, path, abs, cx) {
    const press = this.press, drop = this.drop;
    this.press = null; this.drop = null;
    if (!press) return;
    if (press.moved) {
      if (drop && drop !== press.abs) this.moveSelection(drop, cx);
      else cx.notify();
      return;
    }
    if (press.wasMulti) { this.select(abs); cx.notify(); }
    if (entry.dir) this.toggle(path, cx);
    else this.openPreview(abs, this.on, this.root, cx);
  }

  // A release outside any row, or on empty space, drops the drag.
  cancelPress(cx) {
    if (!this.press && !this.drop) return;
    this.press = null; this.drop = null;
    cx.notify();
  }

  moveSelection(folder, cx) {
    if (this.isBusy()) return;
    const raw = [...this.selected].filter((abs) => abs !== folder);
    if (!raw.length) return;
    const on = this.on ?? null, undo = this.undo;
    const deduped = distinctParents(raw.map((path) => ({ path, dir: Boolean(this.entryFor(path)?.dir) })), { windows: localWindows(on) });
    const dirMap = new Map(deduped.map((x) => [x.path, Boolean(x.dir)]));
    const paths = deduped.map((x) => x.path);
    const tr = this.startTransfer("move", paths.length, cx, { cancellable: false });
    cx.spawn(async (cx) => {
      try {
        const { done, skipped, failed = 0, items = [] } = await movePaths(paths, folder, on, { detailed: true });
        if (items.length) {
          undo?.record({ kind: "move", on, items: items.map((x) => ({ ...x, dir: dirMap.get(x.from) ?? false })) });
        }
        this.selected = new Set();
        this.anchor = null;
        this.cursor = null;
        this.invalidateAndRefresh(cx);
        notify({ title: t("movedMany", { done, skipped }), timeout: 3000 });
        if (failed > 0) notify({ title: t("pasteFailed", { error: `${failed}` }), level: "error" });
      } catch (e) { notify({ title: String(e?.message ?? e), level: "error" }); }
      finally { this.finishTransfer(tr, cx); }
    });
  }

  // A changed folder can remove rows: a selected path that no longer sits in a
  // loaded folder leaves the selection.
  pruneSelection() {
    if (!this.selected.size || !this.entries.get("")) return;
    const base = `${this.root}/`;
    for (const abs of [...this.selected]) {
      if (!abs.startsWith(base)) { this.selected.delete(abs); continue; }
      const rel = abs.slice(base.length), slash = rel.lastIndexOf("/");
      const folder = slash < 0 ? "" : rel.slice(0, slash), name = slash < 0 ? rel : rel.slice(slash + 1);
      if (!(this.entries.get(folder) ?? []).some((e) => e.name === name)) this.selected.delete(abs);
    }
    if (this.anchor && !this.selected.has(this.anchor)) this.anchor = null;
    if (this.cursor && !this.selected.has(this.cursor)) this.cursor = null;
  }

  toggle(path, cx) {
    if (this.folders.has(path)) {
      for (const folder of [...this.folders]) if (folder === path || folder.startsWith(path + "/")) {
        this.folders.delete(folder);
        this.entries.delete(folder);
        this.entrySigs.delete(folder);
        this.capped.delete(folder);
      }
      this.limited = this.capped.size > 0;
      this.pruneSelection();
    } else {
      this.folders.add(path);
      if (!this.entries.has(path) && !this.pending.has(path)) {
        const context = this.context;
        this.pending.add(path);
        cx.spawn(async (cx) => {
          try { await this.loadFolder(path, context); }
          catch (e) { if (this.current(context)) this.error = String(e); }
          finally { if (this.context === context) this.pending.delete(path); this.notifyIfChanged(cx); }
        });
      }
    }
    this.notifyIfChanged(cx);
  }

  isIgnored(abs) {
    if (!this.ignored.size) return false;
    const minLen = this.normRoot?.length ?? 0;
    for (let p = abs; p.length > minLen;) {
      if (this.ignored.has(p)) return true;
      const slash = p.lastIndexOf("/");
      if (slash <= minLen) break;
      p = p.slice(0, slash);
    }
    return false;
  }

  menu(entry, path) {
    const activeSpace = spaces().find((s) => s.active)?.id;
    const selected = [...this.selected];
    const selectedItems = selected.map((p) => ({ path: p, dir: Boolean(this.entryFor(p)?.dir) }));
    const height = selected.length > 1 ? 248 : entry.dir ? 415 : 445;
    openOverlay({ mod: "herdr-ade", kind: "popup", width: 240, height, props: { part: "fileMenu", path: `${this.root}/${path}`, dir: entry.dir, root: this.root, on: this.on, space: activeSpace, selected, selectedItems } });
  }

  // Right-click on the empty space below the tree: new file, folder, or paste in the root.
  rootMenu() {
    if (!this.root) return;
    openOverlay({ mod: "herdr-ade", kind: "popup", width: 240, height: 141, props: { part: "fileMenu", blank: true, root: this.root, on: this.on } });
  }

  // The tree holds the keyboard after a click, so Delete (Backspace on a Mac
  // keyboard) deletes the selection instead of reaching the terminal, and the
  // arrows move inside the tree.
  key(e, cx) {
    const m = e.modifiers ?? {};
    const k = e.key?.toLowerCase?.();
    if ((m.platform || m.control) && !m.alt) {
      if ((k === "z" && m.shift) || (k === "y" && !m.shift)) {
        if (!this.root) return;
        cx.stop_propagation();
        if (!this.isBusy()) this.performRedo(cx);
        return;
      }
      if (k === "z" && !m.shift) {
        if (!this.root) return;
        cx.stop_propagation();
        if (!this.isBusy()) this.performUndo(cx);
        return;
      }
      if (!m.shift && (k === "c" || k === "x" || k === "v")) {
        if (!this.root) return;
        cx.stop_propagation();
        if (this.isBusy()) return;
        if (k === "c") this.clipboard("copy");
        else if (k === "x") this.clipboard("cut");
        else this.paste(this.pasteFolder(), cx);
        return;
      }
    }
    if (e.key === "delete" || e.key === "backspace") {
      if (m.platform || m.control || m.alt || this.loading || this.isBusy() || !this.root || !this.selected.size) return;
      cx.stop_propagation();
      this.openDeleteDialog();
      return;
    }
    if (this.nav(e, cx)) cx.stop_propagation();
  }

  // The row path inside the root: what `folders` and `toggle` take.
  relOf(abs) { const base = `${this.root}/`; return abs.startsWith(base) ? abs.slice(base.length) : null; }

  // The rows the last frame drew, so an open folder's children are simply the
  // next rows (row index in `order` is the tree's direct child index). Up and
  // Down wrap (Shift+Up/Down extend the range without wrapping). Left closes or
  // steps out to the parent; Right opens or steps into the first child. Only
  // the highlight and the scroll move: a row opens on Enter, not by passing over.
  nav(e, cx) {
    const m = e.modifiers ?? {};
    if (m.platform || m.control || m.alt) return false;
    const order = this.order, n = order.length;
    if (!n) return false;
    const at = [this.cursor, this.anchor, ...this.selected].map((p) => (p ? order.indexOf(p) : -1)).find((i) => i >= 0) ?? -1;
    const go = (index, range = false) => {
      if (range && this.anchor) this.select(order[index], { range: true });
      else this.select(order[index]);
      this.treeScroll?.scroll_to_item?.(index);
      cx.notify();
      return true;
    };
    if (e.key === "down") {
      if (m.shift) return go(at < 0 ? 0 : Math.min(n - 1, at + 1), true);
      return go(at < 0 ? 0 : (at + 1) % n);
    }
    if (e.key === "up") {
      if (m.shift) return go(at < 0 ? n - 1 : Math.max(0, at - 1), true);
      return go(at < 0 ? n - 1 : (at + n - 1) % n);
    }
    if (m.shift) return false;
    // No row under the highlight yet: the first press lands on an end of the list.
    if (at < 0) return e.key === "right" ? go(0) : e.key === "left" ? go(n - 1) : false;
    const abs = order[at], path = this.relOf(abs), entry = this.entryFor(abs);
    const open = Boolean(path && entry?.dir && this.folders.has(path));
    if (e.key === "right") {
      if (!entry?.dir) return false;
      if (!open) { this.toggle(path, cx); return true; }
      return order[at + 1]?.startsWith(`${abs}/`) ? go(at + 1) : false;
    }
    if (e.key === "left") {
      // Keep the highlight on the folder, not on a child the close hides.
      if (open) { this.select(abs); this.toggle(path, cx); return true; }
      const slash = path?.lastIndexOf("/") ?? -1;
      if (slash < 0) return false;
      const parent = order.indexOf(`${this.root}/${path.slice(0, slash)}`);
      return at > 0 && parent >= 0 ? go(parent) : false;
    }
    if (e.key === "enter" || e.key === "return") {
      if (entry?.dir) { this.toggle(path, cx); return true; }
      this.openPreview(abs, this.on, this.root, cx);
      return true;
    }
    return false;
  }

  // The confirm dialog for the selection: Delete, shift-delete and the row menu.
  openDeleteDialog() {
    const raw = [...this.selected];
    if (!raw.length) return;
    const paths = distinctParents(raw.map((path) => ({ path, dir: false })), { windows: localWindows(this.on) }).map((x) => x.path);
    const only = paths.length === 1 ? this.entryFor(paths[0]) : null;
    openOverlay({ mod: "herdr-ade", kind: "dialog", width: 440, height: 220, props: { part: "fileDelete", root: this.root, on: this.on, paths, dir: Boolean(only?.dir) } });
  }

  // The row for an absolute path, when its folder is loaded.
  entryFor(abs) {
    const base = `${this.root}/`;
    if (!abs.startsWith(base)) return null;
    const rel = abs.slice(base.length), slash = rel.lastIndexOf("/");
    const folder = slash < 0 ? "" : rel.slice(0, slash);
    return (this.entries.get(folder) ?? []).find((e) => e.name === (slash < 0 ? rel : rel.slice(slash + 1)));
  }

  rows(prefix, depth, out, th, dark = Boolean(settings().dark)) {
    if (out.length >= TOTAL || depth > 40) return out;
    for (const entry of this.entries.get(prefix) ?? []) {
      if (out.length >= TOTAL) break;
      const path = prefix ? `${prefix}/${entry.name}` : entry.name, open = this.folders.has(path);
      const abs = `${this.root}/${path}`, norm = `${this.normRoot}/${path}`;
      const mark = this.marks[norm], changed = entry.dir && this.dirty.has(norm), ignored = this.isIgnored(norm);
      // A folder Git collapsed as wholly untracked, or a file status calls "?",
      // reads as new work and is dimmed the way ignored entries are.
      const untracked = entry.dir ? this.untrackedDirs.has(norm) : mark === "U";
      this.order.push(abs);
      out.push(h_flex().id(`file-${path}`).h(24).flex_none().mx(space.sm).pl(space.sm + depth * 12).pr(space.md).gap(space.sm).items_center().rounded(radius.control).cursor_pointer()
        .when(ignored || untracked, (el) => el.opacity(0.5))
        .when(this.selected.has(abs), (el) => el.bg(th.selected))
        .when(this.drop === abs, (el) => el.bg(th.accent))
        .text_color(mark ? markColor(mark, th) : th.muted).hover((s) => s.bg(this.selected.has(abs) ? th.selected : th.hover).text_color(mark ? markColor(mark, th) : th.foreground))
        // The press must reach the app: it is what focuses this block, and the
        // block holding the keyboard is what brings Delete to the tree.
        .on_mouse_down("left", (e, cx) => { this.rowHit = true; this.beginPress(entry, path, abs, e, cx); })
        .on_mouse_up("left", (_e, cx) => { cx.stop_propagation(); this.endPress(entry, path, abs, cx); })
        .on_mouse_move((e, cx) => this.overRow(entry, abs, e, cx))
        .on_drop((e, cx) => { cx.stop_propagation(); this.dropInto(entry.dir ? abs : abs.replace(/[\\/][^\\/]*$/, ""), e, cx); })
        .drag_paths([abs], { on: this.on })
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); if (!this.selected.has(abs)) this.select(abs); this.menu(entry, path); })
        .child(entry.dir ? icon(open ? "chevron-down" : "chevron-right", iconSize.inline).text_color(th.dim) : div().w(iconSize.inline).flex_none())
        .child(image(fileIcon(path, entry.dir, open, dark)).size(16).flex_none())
        .child(div().flex_1().min_w(0).truncate().child(entry.name))
        .when(changed, (el) => el.child(div().size(6).flex_none().rounded(3).bg(th.ansi4)))
        .when(Boolean(mark), (el) => el.child(div().w(12).flex_none().text_right().text_size(type.meta).font_semibold().child(mark))));
      if (entry.dir && open) this.rows(path, depth + 1, out, th, dark);
    }
    return out;
  }

  render(cx) {
    const asked = shared("herdr-ade.filesRefresh");
    const undoReq = shared("herdr-ade.fileUndo");
    if (undoReq?.nonce && undoReq.nonce !== this.lastUndoNonce) {
      this.lastUndoNonce = undoReq.nonce;
      this.undoReqTask?.cancel?.();
      this.undoReqTask = cx.timer.after(0, () => {
        this.undoReqTask = null;
        if (shared("herdr-ade.fileUndo")?.nonce === undoReq.nonce) setShared("herdr-ade.fileUndo", null);
        if (undoReq.record) this.undo?.record(undoReq.record);
      });
    }
    if (!this.isVisible()) {
      if (this.watchHandle) this.stopWatch();
      if (!this.context || key() !== this.context?.key) this.needsRefreshOnShow = true;
      if (asked && asked !== this.asked) {
        this.asked = asked;
        if (this.context?.gitTop) invalidate(this.context.gitTop, this.on);
        else if (this.root) invalidate(this.root, this.on);
        this.needsRefreshOnShow = true;
      }
      return div();
    }
    if (!this.context || key() !== this.context?.key) {
      this.needsRefreshOnShow = false;
      this.refresh(cx);
    } else if (this.needsRefreshOnShow) {
      this.needsRefreshOnShow = false;
      this.refresh(cx, this.watchHandle ? rootScope() : allScope());
    } else {
      this.detectExternalChanges(cx);
    }
    // File operations (menu, dialogs) ask for a refresh or paste through shared state.
    if (asked && asked !== this.asked) { this.asked = asked; this.invalidateAndRefresh(cx); }
    const pasteReq = shared("herdr-ade.filesPaste");
    if (pasteReq?.nonce && pasteReq.nonce !== this.lastPasteNonce) {
      this.lastPasteNonce = pasteReq.nonce;
      this.pasteTask?.cancel?.();
      this.pasteTask = cx.timer.after(0, (nextCx) => {
        this.pasteTask = null;
        if (shared("herdr-ade.filesPaste")?.nonce === pasteReq.nonce) setShared("herdr-ade.filesPaste", null);
        if (pasteReq.folder && pasteReq.root === this.root && (pasteReq.on ?? null) === (this.on ?? null)) {
          if (this.isVisible()) this.h?.focus();
          this.paste(pasteReq.folder, nextCx);
        }
      });
    }
    const th = theme(), dark = Boolean(settings().dark);
    shared("herdr-ade.locale");
    this.order = [];
    return v_flex().id("files").size_full().min_h(0).bg(th.background).text_color(th.foreground).text_size(type.body)
      .child(div().flex_1().min_w(0).min_h(0).relative()
        .child(v_flex().id("files-tree").absolute().inset_0().overflow_y_scroll().py(space.sm).track_scroll(this.treeScroll).children(this.rows("", 0, [], th, dark))
          .track_focus(this.h).tab_stop(true).on_key_down((e, cx) => this.key(e, cx))
          .on_mouse_down("left", (_e, cx) => {
            this.h?.focus();
            // A row's press arrives here too; only the empty space clears.
            if (this.rowHit) this.rowHit = false;
            else { this.selected = new Set(); this.anchor = null; this.cursor = null; cx.notify(); }
          })
          .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.rootMenu(); })
          .on_mouse_up("left", (_e, cx) => this.cancelPress(cx))
          .on_drop((e, cx) => this.dropInto(this.root, e, cx))
          .when(Boolean(this.error) || !this.entries.get("")?.length, (el) => el.child(div().p(space.xl).text_size(type.body).text_color(th.dim).child(this.error || (this.loading ? t("filesLoading") : this.root ? t("filesEmpty") : t("noFolder")))))
          .when(this.limited, (el) => el.child(div().p(space.xl).text_size(type.meta).text_color(th.dim).child(t("filesLimited")))))
        .child(Scrollbar.vertical("files-tree").absolute().inset_0()))
      .when(Boolean(this.transfer?.shown), (el) => el.child(this.renderTransferBar(th)));
  }

  renderTransferBar(th) {
    const tr = this.transfer;
    const filled = tr.phase === "finishing" ? 1
      : tr.total > 1 ? Math.max(0.08, Math.min(1, ((tr.index - 1) + (tr.leg ? (tr.leg[0] - 1) / tr.leg[1] : 0)) / tr.total))
        : tr.leg ? (tr.leg[0] === 1 ? 0.25 : 0.75) : 1;
    const status = tr.phase === "finishing"
      ? t("transferFinishing")
      : `${t(tr.verb === "move" ? "transferMoving" : "transferCopying", { index: tr.index, total: tr.total })}${tr.leg ? ` · ${t("transferLeg", { leg: tr.leg[0], legs: tr.leg[1] })}` : ""}${tr.name ? ` · ${tr.name}` : ""}`;
    const elapsed = `${Math.floor(tr.elapsed / 60)}:${String(tr.elapsed % 60).padStart(2, "0")}`;
    return v_flex().id("files-transfer").h(28).flex_none().bg(th.chrome)
      .child(h_flex().id("files-transfer-bar").w_full().h(2).flex_none().bg(th.border)
        .child(div().h(2).flex_grow(filled).bg(th.accent).when(tr.total <= 1 && !tr.leg && tr.phase !== "finishing", (el) => el.opacity(0.65)))
        .when(filled < 1, (el) => el.child(div().h(2).flex_grow(1 - filled))))
      .child(h_flex().h(26).px(space.md).gap(space.sm).items_center().text_size(type.meta)
        .child(div().flex_1().min_w(0).truncate().text_color(th.muted).child(status))
        .child(div().flex_none().text_color(th.dim).child(elapsed))
        .when(tr.cancellable && tr.phase !== "finishing", (el) => el.child(
          div().id("files-transfer-stop").size(18).flex_none().flex().items_center().justify_center().rounded(radius.control)
            .text_color(tr.stop ? th.dim : th.muted).accessibility_label(t("stopAfterCurrent")).tooltip(t("stopAfterCurrent"))
            .when(!tr.stop, (b) => b.cursor_pointer().hover((s) => s.bg(th.hover).text_color(th.foreground)).on_click((_e, cx) => { cx.stop_propagation(); this.cancelTransfer(cx); }))
            .child(icon("x", iconSize.inline)),
        )));
  }
}
