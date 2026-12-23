// Right-panel container: composes DrawerTabs and the active panel (Files, Source Control,
// or Search) in one QuickJS VM so all three share one repoCache, lazy-init on demand,
// stop watchers immediately when hidden, and evict idle Search results after 60s.
import { div } from "gpui-kit";
import { v_flex } from "gpui-base";
import { layout, run, shared, setShared, spaces, theme, checking } from "herdr";
import { find } from "../lib/ui.js";
import { DrawerTabs } from "./drawerTabs.js";
import { Files } from "./files.js";
import { Scm } from "./scm.js";
import { Search } from "./search.js";

const VALID_TABS = ["files", "scm", "search"];
const STORAGE_KEY = "herdr-ade.panelTabs";
const SEARCH_CLEAR_MS = 60_000;
const CLEANUP_MS = 15_000;
const PART_CLASSES = { files: Files, scm: Scm, search: Search };

function loadStoredTabs() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed = JSON.parse(raw ?? "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export class Drawer {
  static COMMANDS = ["focus", "deleteSelected"];

  init(_p, cx) {
    this.children = {};
    this.tabsBySpace = loadStoredTabs();
    const live = spaces();
    const activeSpace = live.find((s) => s.active);
    this.space = activeSpace?.id ?? null;
    const enabled = this.enabledTabs();
    const initial = this.space ? this.tabsBySpace[this.space] : null;
    this.activeTab = initial && enabled.includes(initial) ? initial : (enabled.includes("scm") ? "scm" : enabled[0]);
    const bootCmd = shared("herdr-ade.command");
    const staleBootCmd = bootCmd && (!bootCmd.at || Date.now() - bootCmd.at > 2000);
    this.lastCommandNonce = staleBootCmd ? bootCmd.nonce : null;
    this.panelHiddenAt = null;
    this.searchHiddenAt = null;
    this.pendingInit = null;
    this.pendingFocusTab = null;
    this.focusTabTask = null;
    this.clearCommandTask = null;
    this.wasPanelVisible = this.isPanelVisible();
    this.tabs = new DrawerTabs();
    this.tabs.init({ activeTab: () => this.activeTab, onSelect: (id, cx) => this.select(id, cx) }, cx);
    if (this.wasPanelVisible) this.ensureChild(this.activeTab, cx);
    else this.panelHiddenAt = Date.now();
    if (!checking()) {
      this.cleanupTask = cx.timer.every(CLEANUP_MS, () => this.tickCleanup());
    }
  }

  enabledTabs() {
    const configured = shared("workspace.panels");
    if (!Array.isArray(configured)) return VALID_TABS;
    const valid = configured.filter((id) => VALID_TABS.includes(id));
    return valid.length ? valid : VALID_TABS;
  }

  isPanelVisible() {
    const panel = find(layout(), "panel");
    return !panel || !panel.hidden;
  }

  isTabVisible(id) {
    return this.isPanelVisible() && this.activeTab === id;
  }

  ensureChild(id, cx) {
    if (this.children[id]) return this.children[id];
    const Part = PART_CLASSES[id];
    if (!Part) return null;
    const child = new Part();
    child.init({ isVisible: () => this.isTabVisible(id) }, cx);
    this.children[id] = child;
    return child;
  }

  scheduleChildInit(cx) {
    if (this.pendingInit) return;
    this.pendingInit = cx.timer.after(0, (nextCx) => {
      this.pendingInit = null;
      const focusTab = this.pendingFocusTab;
      this.pendingFocusTab = null;
      if (!this.isPanelVisible()) return;
      const child = this.ensureChild(this.activeTab, nextCx);
      if (focusTab && this.activeTab === focusTab) {
        if (focusTab === "search") child?.focusInput?.(nextCx);
        else this.scheduleTabFocus(focusTab, nextCx);
      }
      nextCx.notify();
    });
  }

  scheduleTabFocus(target, cx) {
    this.focusTabTask?.cancel?.();
    this.focusTabTask = cx.timer.after(30, (nextCx) => {
      this.focusTabTask = null;
      if (!this.isTabVisible(target)) return;
      this.children[target]?.command?.("focus", nextCx);
      nextCx.notify();
    });
  }

  saveSpaceTab(spaceId, tab) {
    if (!spaceId) return;
    const live = spaces();
    if (live.length) {
      const liveIds = new Set(live.map((s) => s.id));
      for (const id of Object.keys(this.tabsBySpace)) {
        if (!liveIds.has(id)) delete this.tabsBySpace[id];
      }
    }
    this.tabsBySpace[spaceId] = tab;
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(this.tabsBySpace)); } catch {}
  }

  select(id, cx) {
    if (!VALID_TABS.includes(id)) return;
    const prev = this.activeTab;
    if (prev !== id) {
      this.pendingFocusTab = null;
      this.focusTabTask?.cancel?.();
      this.focusTabTask = null;
      this.children[prev]?.onHide?.();
      if (prev === "search") this.searchHiddenAt = Date.now();
      this.activeTab = id;
      if (id === "search") this.searchHiddenAt = null;
    }
    const spaceId = spaces().find((s) => s.active)?.id ?? this.space;
    if (spaceId) {
      this.space = spaceId;
      this.saveSpaceTab(spaceId, id);
    }
    this.ensureChild(id, cx);
    if (find(layout(), "panel")?.hidden) run("layout.show", { id: "panel" });
  }

  syncSpaceTab() {
    const space = spaces().find((s) => s.active);
    if (!space || space.id === this.space) return;
    this.space = space.id;
    const enabled = this.enabledTabs();
    const stored = this.tabsBySpace[space.id];
    if (stored && enabled.includes(stored)) {
      if (stored !== this.activeTab) {
        this.children[this.activeTab]?.onHide?.();
        if (this.activeTab === "search") this.searchHiddenAt = Date.now();
        this.activeTab = stored;
        if (stored === "search") this.searchHiddenAt = null;
      }
      return;
    }
    this.saveSpaceTab(space.id, this.activeTab);
  }

  takeCommand(cx) {
    const pending = shared("herdr-ade.command");
    if (!pending || !VALID_TABS.includes(pending.name) || pending.nonce === this.lastCommandNonce) return;
    const target = pending.name;
    const nonce = pending.nonce;
    this.lastCommandNonce = nonce;
    if (this.activeTab !== target) {
      this.children[this.activeTab]?.onHide?.();
      if (this.activeTab === "search") this.searchHiddenAt = Date.now();
      this.activeTab = target;
      if (target === "search") this.searchHiddenAt = null;
      const spaceId = spaces().find((s) => s.active)?.id ?? this.space;
      if (spaceId) {
        this.space = spaceId;
        this.saveSpaceTab(spaceId, target);
      }
    }
    const child = this.children[target];
    if (child) {
      if (target === "search") child.takeCommand?.(cx);
      else this.scheduleTabFocus(target, cx);
    } else {
      this.pendingFocusTab = target;
      this.scheduleChildInit(cx);
    }
    // Clear the persisted handoff key outside render so future reloads stay on the remembered tab.
    this.clearCommandTask?.cancel?.();
    this.clearCommandTask = cx.timer.after(0, () => {
      this.clearCommandTask = null;
      if (shared("herdr-ade.command")?.nonce === nonce) setShared("herdr-ade.command", null);
    });
  }

  command(name, cx) {
    if (!this.isPanelVisible()) return;
    if (name === "focus" && this.activeTab === "search") {
      this.ensureChild("search", cx)?.input?.focus?.();
      return;
    }
    this.ensureChild(this.activeTab, cx)?.command?.(name, cx);
  }

  tickCleanup(now = Date.now()) {
    const visible = this.isPanelVisible();
    if (!visible) {
      if (this.wasPanelVisible) {
        this.pendingFocusTab = null;
        this.focusTabTask?.cancel?.();
        this.focusTabTask = null;
        this.children[this.activeTab]?.onHide?.();
        this.wasPanelVisible = false;
      }
      this.panelHiddenAt ??= now;
      if (this.activeTab === "search") this.searchHiddenAt ??= this.panelHiddenAt;
    } else {
      this.panelHiddenAt = null;
      this.wasPanelVisible = true;
      if (this.activeTab !== "search" && this.children.search && this.searchHiddenAt === null) {
        this.searchHiddenAt = now;
      }
    }
    if (this.children.search && this.searchHiddenAt !== null && now - this.searchHiddenAt >= SEARCH_CLEAR_MS) {
      const s = this.children.search;
      if (s.groups?.length || s.hits || s.error) s.clearResults();
    }
  }

  render(cx) {
    if (!this.isPanelVisible()) {
      if (this.wasPanelVisible) {
        this.pendingFocusTab = null;
        this.focusTabTask?.cancel?.();
        this.focusTabTask = null;
        this.children[this.activeTab]?.onHide?.();
        this.wasPanelVisible = false;
      }
      this.panelHiddenAt ??= Date.now();
      if (this.activeTab === "search") this.searchHiddenAt ??= this.panelHiddenAt;
      return div();
    }
    this.panelHiddenAt = null;
    this.wasPanelVisible = true;
    this.syncSpaceTab();
    this.takeCommand(cx);
    if (this.activeTab === "search") this.searchHiddenAt = null;
    else if (this.children.search && this.searchHiddenAt === null) this.searchHiddenAt = Date.now();
    const child = this.children[this.activeTab];
    if (!child) this.scheduleChildInit(cx);
    const th = theme();
    return v_flex().id("drawer").size_full().min_h(0).bg(th.chrome)
      .child(div().id("drawer-header").h(42).flex_none().child(this.tabs.render(cx)))
      .child(div().id("panel-body").flex_1().min_h(0).child(child ? child.render(cx) : div()));
  }

  async close(cx) {
    this.pendingInit?.cancel?.();
    this.pendingInit = null;
    this.pendingFocusTab = null;
    this.focusTabTask?.cancel?.();
    this.focusTabTask = null;
    this.clearCommandTask?.cancel?.();
    this.clearCommandTask = null;
    this.cleanupTask?.cancel?.();
    this.cleanupTask = null;
    await this.tabs?.close?.(cx);
    for (const child of Object.values(this.children)) await child?.close?.(cx);
    this.children = {};
  }
}
