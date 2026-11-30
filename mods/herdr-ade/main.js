// herdr-ade for Herdr: one mod, many parts. Herdr won't let a mod import from
// another mod's folder, so all IDE parts (Files, Source Control, Search,
// Editor, Diff, Review, Finder, FileMenu, DrawerTabs, and the 0px Host) live
// here and the layout picks a part with `props.part`.
import { View, div } from "gpui-kit";
import { props, nextCommand, run, setShared, checking, openOverlay, layout, window } from "herdr";
import { resolveLocale } from "./lib/i18n.js";
import { here } from "./lib/git.js";
import { openDiffTab, pruneEditors } from "./lib/editor.js";
import { pruneImageCache } from "./lib/images.js";
import { find } from "./lib/ui.js";
import { Diff } from "./parts/diff.js";
import { Review } from "./parts/review.js";
import { EditorPart } from "./parts/editor.js";
import { FileMenu, FilePrompt, FileDelete, Unsaved } from "./parts/fileMenu.js";
import { Finder } from "./parts/finder.js";
import { Files } from "./parts/files.js";
import { Scm } from "./parts/scm.js";
import { Search } from "./parts/search.js";
import { DrawerTabs } from "./parts/drawerTabs.js";

// Invisible 0px host block kept mounted so global herdr-ade commands (Find,
// Diff, Search, Agents), locale detection, and tab pruning keep working even
// when the right panel is hidden.
class Host {
  static COMMANDS = ["newTerminal", "focusSidebar", "find", "diff", "search", "agents"];

  init(_p, cx) {
    if (cx.spawn && !checking()) {
      cx.spawn(async () => { await resolveLocale(); });
      cx.spawn(async () => { await pruneImageCache(); });
    }
    if (!checking()) cx.timer?.every?.(5000, () => { if (window()?.visible !== false) pruneEditors(); });
  }

  command(name) {
    if (name === "newTerminal") {
      const { space, cwd } = here();
      run("tab.new", { ...(space?.id ? { space: space.id } : {}), ...(cwd ? { folder: cwd } : {}) });
    } else if (name === "focusSidebar") {
      run("layout.show", { id: "sidebar" });
    } else if (name === "find") {
      const { space, cwd, on } = here();
      if (cwd) openOverlay({ mod: "herdr-ade", kind: "dialog", width: 640, height: 0.6, props: { part: "finder", space: space?.id, cwd, on } });
    } else if (name === "diff") {
      const { space, cwd, on } = here();
      if (!openDiffTab({ space: space?.id, root: cwd, on })) {
        openOverlay({ mod: "herdr-ade", kind: "dialog", width: 0.92, height: 0.88, props: { part: "diff", tab: "changes" } });
      }
    } else if (name === "search") {
      run("layout.show", { id: "panel" });
      run("layout.select", { stack: "panel-body", child: "search" });
      setShared("herdr-ade.command", { name: "search", nonce: `${Date.now()}:${++commandSeq}` });
    } else if (name === "agents") {
      run("layout.toggle", { id: "agents" });
    }
  }

  render() {
    return div();
  }
}

export const PARTS = {
  host: Host,
  diff: Diff,
  review: Review,
  editor: EditorPart,
  fileMenu: FileMenu,
  filePrompt: FilePrompt,
  fileDelete: FileDelete,
  unsaved: Unsaved,
  finder: Finder,
  files: Files,
  scm: Scm,
  search: Search,
  drawerTabs: DrawerTabs,
};

// Commands a right-panel tab owns: pressing the key (or picking the palette entry)
// from anywhere shows the right panel and selects that tab.
export const TAB_COMMANDS = { search: "search" };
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
    // part handles the ones it knows (COMMANDS in its class). A command that
    // belongs to a panel on another tab is never delivered with that panel hidden,
    // so this shows the tab and hands the command over instead.
    // `check` loads the mod once and throws it away; a loop awaiting the next key
    // would be a stranded task and would report as one.
    if (cx.spawn && !checking()) cx.spawn(async (cx) => {
      for (;;) {
        const name = await nextCommand();
        if (this.part.constructor.COMMANDS?.includes(name)) {
          this.part.command?.(name, cx);
        } else if (TAB_COMMANDS[name] && !find(layout(), "ade-host")) {
          run("layout.show", { id: "panel" });
          run("layout.select", { stack: "panel-body", child: TAB_COMMANDS[name] });
          setShared("herdr-ade.command", { name, nonce: `${Date.now()}:${++commandSeq}` });
        }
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
