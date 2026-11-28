// herdr-ade for Herdr: one mod, many parts. Herdr won't let a mod import from
// another mod's folder, so everything that shares code (i18n, git, herdr-ade.json)
// lives here and the layout picks a part with `props.part`.
import { View, div } from "gpui-kit";
import { props, nextCommand, run, setShared, checking } from "herdr";
import { Sidebar, SidebarHeader } from "./parts/sidebar.js";
import { Topbar } from "./parts/topbar.js";
import { Tabs } from "./parts/tabs.js";
import { Templates } from "./parts/templates.js";
import { Menu } from "./parts/menu.js";
import { Rename, RemoveProject } from "./parts/dialogs.js";
import { DeleteProfile } from "./parts/deleteProfile.js";
import { ProjectSettings } from "./parts/projectSettings.js";
import { Diff } from "./parts/diff.js";
import { Review } from "./parts/review.js";
import { Branches } from "./parts/branches.js";
import { OpenIn } from "./parts/openIn.js";
import { EditorPart } from "./parts/editor.js";
import { FileMenu, FilePrompt, FileDelete, Unsaved } from "./parts/fileMenu.js";
import { Finder } from "./parts/finder.js";
import { Files } from "./parts/files.js";
import { Changes } from "./parts/changes.js";
import { Scm } from "./parts/scm.js";
import { Search } from "./parts/search.js";
import { Agents } from "./parts/agents.js";
import { ActivityBar } from "./parts/activityBar.js";
import { DrawerTabs } from "./parts/drawerTabs.js";

export const PARTS = {
  header: SidebarHeader,
  sidebar: Sidebar,
  topbar: Topbar,
  tabs: Tabs,
  templates: Templates,
  menu: Menu,
  rename: Rename,
  removeProject: RemoveProject,
  deleteProfile: DeleteProfile,
  projectSettings: ProjectSettings,
  diff: Diff,
  review: Review,
  branches: Branches,
  openIn: OpenIn,
  editor: EditorPart,
  fileMenu: FileMenu,
  filePrompt: FilePrompt,
  fileDelete: FileDelete,
  unsaved: Unsaved,
  finder: Finder,
  files: Files,
  changes: Changes,
  scm: Scm,
  search: Search,
  agents: Agents,
  activityBar: ActivityBar,
  drawerTabs: DrawerTabs,
};

// Commands a panel tab owns: pressing the key (or picking the palette entry) from
// anywhere shows that tab. A part that is not shown cannot receive nextCommand().
export const TAB_COMMANDS = { search: "search", agents: "agents" };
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
    // so this shows the tab and hands the command over instead. The loop runs for
    // parts without commands too, or those keys would reach nobody.
    // `check` loads the mod once and throws it away; a loop awaiting the next key
    // would be a stranded task and would report as one.
    if (cx.spawn && !checking()) cx.spawn(async (cx) => {
      for (;;) {
        const name = await nextCommand();
        if (this.part.constructor.COMMANDS?.includes(name)) {
          this.part.command?.(name, cx);
        } else if (TAB_COMMANDS[name]) {
          run("layout.show", { id: "panel" });
          run("layout.select", { stack: "panel", child: TAB_COMMANDS[name] });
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
