// herdr-ade for Herdr: one mod, many parts. Herdr won't let a mod import from
// another mod's folder, so all IDE parts (Files, Source Control, Search,
// Editor, Diff, Review, Finder, FileMenu, DrawerTabs, and the 0px Host) live
// here and the layout picks a part with `props.part`.
import { View, div } from "gpui-kit";
import { props, nextCommand, run, setShared, shared, checking, openOverlay, closeOverlay, window, spaces, panes, focused } from "herdr";
import { resolveLocale } from "./lib/i18n.js";
import { here, repoOf } from "./lib/git.js";
import { openDiffTab, openFile, pruneEditors, editorTabs, diffTabs, fileKey } from "./lib/editor.js";
import { NavHistory, navEntryKey } from "./lib/navHistory.js";
import { pruneImageCache } from "./lib/images.js";
import { Diff } from "./parts/diff.js";
import { Review } from "./parts/review.js";
import { EditorPart } from "./parts/editor.js";
import { FileMenu, FilePrompt, FileDelete, Unsaved } from "./parts/fileMenu.js";
import { Finder } from "./parts/finder.js";
import { Drawer } from "./parts/drawer.js";
import { Brand } from "./parts/brand.js";

// Invisible 0px host block kept mounted so global herdr-ade commands (Find,
// Diff, Search), locale detection, and tab pruning keep working even
// when the right panel is hidden.
class Host {
  static COMMANDS = ["newTerminal", "focusSidebar", "find", "diff", "files", "search", "scm", "navBack", "navForward"];

  init(_p, cx) {
    this.nav = new NavHistory();
    this.suppressFromKey = null;
    this.suppressTarget = null;
    this.suppressUntil = 0;
    this.suppressReopening = false;
    this.suppressKnownTabs = null;
    this.finderOverlayId = null;
    if (!checking()) {
      // Clear persisted one-shot handoff keys so restarts/layout switches never
      // replay a stale search/scm command or think a closed Finder is still open.
      if (shared("herdr-ade.command") != null) setShared("herdr-ade.command", null);
      if (shared("herdr-ade.finderOpen") != null) setShared("herdr-ade.finderOpen", null);
      if (shared("herdr-ade.filesPaste") != null) setShared("herdr-ade.filesPaste", null);
      if (shared("herdr-ade.fileUndo") != null) setShared("herdr-ade.fileUndo", null);
    }
    if (cx.spawn && !checking()) {
      cx.spawn(async () => { await resolveLocale(); });
      cx.spawn(async () => { await pruneImageCache(); });
    }
    this.lastLiveTabsSig = null;
    if (!checking()) this.pruneTimer = cx.timer?.every?.(30_000, () => {
      const w = window();
      if (w?.active === false || w?.visible === false) return;
      const sig = spaces().flatMap((s) => (s.tabs ?? []).map((t) => t.id)).join(",");
      if (sig === this.lastLiveTabsSig) return;
      this.lastLiveTabsSig = sig;
      pruneEditors();
    });
  }

  close() {
    this.pruneTimer?.cancel?.();
    this.pruneTimer = null;
  }

  currentLocation() {
    const allSpaces = spaces();
    const allPanes = panes();
    const focus = focused();
    // Prefer the space/tab marked active: `focused()` can lag on mod tabs
    // (editor/diff) or keep pointing at the last focused terminal pane.
    const sp = allSpaces.find((s) => s.active)
      ?? (focus?.space ? allSpaces.find((s) => s.id === focus.space) : null)
      ?? null;
    const tab = (sp?.tabs ?? []).find((t) => t.active)
      ?? (focus?.tab ? (sp?.tabs ?? []).find((t) => t.id === focus.tab) : null)
      ?? null;
    // Only attach a pane id when it actually belongs to this tab AND the tab
    // has multiple split panes; otherwise `tab.select` is the exact target and
    // a stale cross-tab pane id can never bounce focus back to another tab.
    let pane = null;
    if (tab && focus?.pane) {
      const tabPanes = allPanes.filter((p) => p.tab === tab.id);
      if (tabPanes.length > 1 && tabPanes.some((p) => p.pane === focus.pane)) {
        pane = focus.pane;
      }
    } else if (!tab && focus?.pane) {
      pane = focus.pane;
    }
    if (!tab && !pane) return null;
    const ed = tab ? editorTabs()[tab.id] : null;
    if (ed?.path) {
      const jump = shared("herdr-ade.editorJump")?.[fileKey(ed.path, ed.on ?? null)];
      return {
        space: sp?.id ?? ed.space ?? null,
        tab: tab.id,
        pane,
        path: ed.path,
        root: ed.root ?? sp?.folder ?? null,
        on: ed.on ?? sp?.on ?? null,
        line: jump?.line ?? null,
        column: jump?.column ?? null,
      };
    }
    const df = tab ? diffTabs()[tab.id] : null;
    if (df) {
      return {
        space: sp?.id ?? df.space ?? null,
        tab: tab.id,
        pane,
        root: df.root ?? sp?.folder ?? null,
        on: df.on ?? sp?.on ?? null,
      };
    }
    return { space: sp?.id ?? null, tab: tab?.id ?? null, pane };
  }

  recordCurrent() {
    const entry = this.currentLocation();
    if (!entry) return;
    if (this.suppressTarget && Date.now() < this.suppressUntil) {
      const entryKey = navEntryKey(entry);
      const sameTarget = entryKey === navEntryKey(this.suppressTarget)
        || Boolean(this.suppressTarget.tab && entry.tab === this.suppressTarget.tab && !this.suppressTarget.pane)
        || Boolean(this.suppressTarget.path && entry.path === this.suppressTarget.path && (entry.on ?? null) === (this.suppressTarget.on ?? null));
      if (sameTarget) {
        if (this.suppressTarget.path && entry.tab) {
          this.suppressTarget.tab = entry.tab;
          this.suppressTarget.space = entry.space ?? this.suppressTarget.space;
          this.suppressTarget.pane = entry.pane ?? null;
        }
        if (entry.path && !this.suppressTarget.path) this.suppressTarget.path = entry.path;
        this.suppressTarget = null;
        this.suppressFromKey = null;
        this.suppressUntil = 0;
        this.suppressReopening = false;
        this.suppressKnownTabs = null;
        return;
      }
      // Still on the previous tab waiting for `tab.select` to land: ignore.
      if (entryKey === this.suppressFromKey) return;
      // Waiting for a newly reopened editor tab to receive its metadata.
      if (this.suppressReopening && entry.tab && !entry.path && !this.suppressKnownTabs?.has(entry.tab)) return;
      // Landed on a brand new user-selected location: stop suppressing and record it.
    }
    this.suppressTarget = null;
    this.suppressFromKey = null;
    this.suppressUntil = 0;
    this.suppressReopening = false;
    this.suppressKnownTabs = null;
    this.nav.push(entry);
  }

  navigate(dir, cx) {
    const suppressing = Boolean(this.suppressTarget && Date.now() < this.suppressUntil);
    if (!suppressing) this.recordCurrent();
    const allSpaces = spaces();
    const allPanes = panes();
    const liveSpaces = new Set(allSpaces.map((s) => s.id));
    const liveTabs = new Set(allSpaces.flatMap((s) => (s.tabs ?? []).map((t) => t.id)));
    const paneTab = new Map(allPanes.map((p) => [p.pane, p.tab]));
    const isLive = (entry) => Boolean(
      (entry.tab && liveTabs.has(entry.tab) && (!entry.pane || paneTab.get(entry.pane) === entry.tab))
      || (!entry.tab && entry.pane && paneTab.has(entry.pane)),
    );
    const fromKey = navEntryKey(this.nav.current());
    const target = this.nav.step(dir, isLive, fromKey);
    if (!target) return false;
    this.suppressFromKey = fromKey;
    this.suppressTarget = target;
    this.suppressUntil = Date.now() + 600;
    this.suppressReopening = false;
    this.suppressKnownTabs = null;
    const activeSpace = allSpaces.find((s) => s.active)?.id ?? null;
    if (target.space && liveSpaces.has(target.space) && target.space !== activeSpace) {
      run("space.select", { id: target.space });
    }
    if (target.tab && liveTabs.has(target.tab)) {
      run("tab.select", { id: target.tab });
      if (target.pane && paneTab.get(target.pane) === target.tab) run("pane.focus", { pane: target.pane });
      return true;
    }
    if (target.pane && paneTab.has(target.pane)) {
      run("pane.focus", { pane: target.pane });
      return true;
    }
    if (target.path) {
      this.suppressReopening = true;
      this.suppressKnownTabs = liveTabs;
      openFile(cx, {
        space: target.space && liveSpaces.has(target.space) ? target.space : null,
        path: target.path,
        on: target.on,
        root: target.root,
        line: target.line,
        column: target.column,
      });
      return true;
    }
    return false;
  }

  command(name, cx) {
    if (name === "newTerminal") {
      const { space, cwd } = here();
      run("tab.new", { ...(space?.id ? { space: space.id } : {}), ...(cwd ? { folder: cwd } : {}) });
    } else if (name === "focusSidebar") {
      run("layout.show", { id: "sidebar" });
    } else if (name === "find") {
      if (this.finderOverlayId && shared("herdr-ade.finderOpen") === this.finderOverlayId) {
        const openId = this.finderOverlayId;
        this.finderOverlayId = null;
        setShared("herdr-ade.finderOpen", null);
        closeOverlay(openId);
        return;
      }
      const { space, cwd, on } = here();
      if (cwd) {
        const id = openOverlay({ mod: "herdr-ade", kind: "dialog", width: 920, height: 0.65, props: { part: "finder", space: space?.id, cwd, on } });
        this.finderOverlayId = id;
        setShared("herdr-ade.finderOpen", id);
      }
    } else if (name === "diff") {
      const { space, cwd, on } = here();
      cx.spawn(async () => {
        // Git pathspecs are relative to the folder a command runs in, so a
        // terminal parked in a subfolder would diff nothing: open the checkout's root.
        const repo = cwd ? await repoOf(cwd, on).catch(() => null) : null;
        const opened = repo ? openDiffTab({ space: space?.id, root: repo.top, on }) : null;
        if (!opened) {
          openOverlay({ mod: "herdr-ade", kind: "dialog", width: 0.92, height: 0.88, props: { part: "diff", tab: "changes" } });
        }
      });
    } else if (name === "files" || name === "search" || name === "scm") {
      run("layout.show", { id: "panel" });
      const now = Date.now();
      setShared("herdr-ade.command", { name, nonce: `${now}:${++commandSeq}`, at: now });
    } else if (name === "navBack") {
      this.navigate(-1, cx);
    } else if (name === "navForward") {
      this.navigate(1, cx);
    }
  }

  render() {
    this.recordCurrent();
    return div();
  }
}

export const PARTS = {
  host: Host,
  brand: Brand,
  diff: Diff,
  review: Review,
  editor: EditorPart,
  fileMenu: FileMenu,
  filePrompt: FilePrompt,
  fileDelete: FileDelete,
  unsaved: Unsaved,
  finder: Finder,
  drawer: Drawer,
};

let commandSeq = 0;

class Missing {
  constructor(name) { this.name = name; }
  render() { return div().p(8).child(`herdr-ade: unknown part "${this.name}"`); }
}

export default class HerdrAde extends View {
  init(_props, cx) {
    const p = props() ?? {};
    const Part = PARTS[p.part];
    this.part = Part ? new Part() : new Missing(p.part);
    this.part.init?.(p, cx);
    // Key commands ("herdr-ade.<name>" in keys.json) reach every shown copy; a
    // part handles the ones it knows (COMMANDS in its class). The 0 px ade-host is
    // always mounted, so Host.command is the one that receives the global commands.
    // `check` loads the mod once and throws it away; a loop awaiting the next key
    // would be a stranded task and would report as one.
    if (cx.spawn && !checking() && this.part.constructor.COMMANDS?.length) cx.spawn(async (cx) => {
      for (;;) {
        const name = await nextCommand();
        if (this.part.constructor.COMMANDS?.includes(name)) this.part.command?.(name, cx);
      }
    });
  }

  render(cx) {
    return this.part.render(cx);
  }

  async close(cx) {
    await this.part.close?.(cx);
  }
}
