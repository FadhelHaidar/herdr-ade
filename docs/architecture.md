# Architecture

Two halves make one window:
the **Orca shell** (13 mods adapted from `VladTemp27/herdr-orca`) draws the frame,
and the single **`herdr-ade`** mod fills it with the IDE (right panel, editor, diffs, finder, file menus, link handler, command host).

## The Shell: 13 Orca Mods

Only six of the thirteen mods are drawn by the layout.
The remaining mods are never mounted as a layout block.
`layouts/herdr-ade.json` names one of them, `my-menu`, only as its `terminal_menu`.
A different mod opens them as an overlay or a popup.
Thus an edit to one of them shows nothing until you open it.

**Drawn by the layout** (`better-sidebar` shows three times, once per `props.view`):

| Mod | Block | Function |
|---|---|---|
| `better-sidebar` | `spaces`, `sidebar-footer`, `panel-toggle` | Shows machines, folders, projects, worktrees, inline agents under their space, hover cards, notes, footer, and the right-panel toggle in the tab row |
| `my-tabs` | `tabs` | Shows pill tab bar, window controls, dirty dots, unsaved-close confirmation, worktree-space close, and a sidebar toggle while the sidebar is hidden |
| `my-pane` | pane `header` | Shows pane frames and headers: program icon, agent name, header actions |
| `t3-actions` | `actions` (108 px) | Shows run button and its menu |
| `my-status` | `status-commands`, `status` | Shows status bar: focused folder, branch, palette hint |
| `live-ports` | `live-ports` (64 px) | Shows port button and the popup list it opens |

**Opened on demand, never in the layout:**

| Mod | Opened By | As |
|---|---|---|
| `my-menu` | `better-sidebar` space context menu | popup |
| `my-new-menu` | the `+` in `my-tabs` | popup |
| `my-worktree` | `my-menu`, and `my-tabs` when it closes a linked worktree space | dialog |
| `new-worktree` | `better-sidebar` new-worktree button, `my-menu` | dialog |
| `new-project` | `my-new-menu` | `run("mod.open", …)` |
| `open-vscode` | `my-new-menu` | `run("mod.open", …)` |
| `project-settings` | `my-menu` → "Project settings…" | dialog |

They share state through `shared()`, never through imports.
See [`runtime.md`](runtime.md).
`project-settings` → `better-sidebar` / `new-worktree`, and `live-ports` → `my-status`, are the two important pairs.
The Orca mods are adapted from Herdr shipped `menu`, `new-menu`, `pane`, `tabs`, `worktree` and `workspace-status` mods (see each `mod.json` `cloned_from`).
Those shipped mods stay in the app home, unused.

## Dependencies That Do Not Ship Here

`mods/` in this checkout contains **only** the ADE mods.
Herdr shipped mods are in the app home and are called by name:

| Stock Mod | Called As | From |
|---|---|---|
| `workspace-chrome` | the 46 px `brand` block (`window_drag: true`) and 10 icon files | the layout, and each shell mod by `mods/workspace-chrome/*.svg` path |
| `confirm` | `openOverlay({ mod: "confirm", kind: "dialog", … })` | `t3-actions` (delete an action), `my-tabs` (close an unsaved tab) |
| `machine-add` | `run("mod.open", { name: "machine-add" })` | `better-sidebar` footer "Add machine" |

The icon paths are `spinner`, `chevron-down`, `plus`, `sidebar`, `settings`, `folder`, `folder-plus`, `branch`, `git-branch`, `file-text`.

`sync.sh` neither copies nor removes these files.
Herdr installs them.
Thus a home that never completed Herdr first run shows no brand and missing icons.
No file in this repo can correct that.

Three icon sets, three functions:

| Path | Source | Use |
|---|---|---|
| `mods/workspace-chrome/*.svg` | Herdr Desktop (stock) | Shell chrome: spinners, chevrons, brand sidebar/settings/folder glyphs |
| `mods/herdr-ade/icons/*.svg` | Lucide, ISC (`icons/LICENSE-Lucide.txt`) | The IDE mod buttons, through `ICON` in `lib/ui.js` |
| `mods/herdr-ade/icons/files/` | Material Icon Theme, MIT (`icons/files/LICENSE-material-icon-theme.txt`) | File-tree type icons, from the map in `lib/fileIcons.js` |

The `lib/fileIcons.js` header names the generator that made its map (`scripts/build-file-icons.mjs`).
That script is **not** in this checkout.
Thus edit the map by hand only when necessary and state it in the commit.

## The IDE Mod: `mods/herdr-ade/`

One multi-part ES module.
Herdr cannot import across mod folders, so all parts are here.
The layout selects one part with `props.part`.

```js
export const PARTS = { host: Host, diff: Diff, review: Review, editor: EditorPart,
                       fileMenu: FileMenu, filePrompt: FilePrompt, fileDelete: FileDelete,
                       unsaved: Unsaved, finder: Finder, files: Files, scm: Scm,
                       search: Search, drawerTabs: DrawerTabs }
```

| Part | Function |
|---|---|
| `host` | 0 px command host: locale detection, closed-tab removal, global command dispatch |
| `files` | Shows the file tree |
| `scm` | Shows Source Control rows, commit graph, commit box, sync row, and the dismissible action error strip |
| `search` | Shows project search field and grouped hits |
| `editor` | Shows a code/Markdown/SVG/image tab |
| `diff` | Shows the reusable main-panel Diff tab (Unified/Split, History, review) |
| `review` | Shows the diff-and-comment dialog, sends notes with `hc send` |
| `finder` | Shows quick file finder |
| `fileMenu`, `filePrompt`, `fileDelete`, `unsaved` | Show file CRUD menus and the unsaved-close prompt |
| `drawerTabs` | Shows the right panel mode bar |

`link.js` is the terminal `Ctrl+Click` handler (`kind: "file"`, pattern `.+`, from `mod.json`).
Commands are declared in the `mod.json` palette.
`Host.command` is the only dispatcher, a switch over `Host.COMMANDS`.
For `search` it shows the `panel` block, selects the `search` child, then hands `{ name, nonce }` on `shared("herdr-ade.command")`.

Libraries (`lib/`) that are not a UI:

| File | Function |
|---|---|
| `remoteFs.js` | The only read/write path for text and bytes. See [`remote-files.md`](remote-files.md) |
| `editor.js` | The only open-file entry point: `openFile`, `openEditor`, `openInSplit`, `openDiffTab` |
| `repoCache.js` | The only `git status` / `--numstat` scan |
| `scm.js` / `scmStatus.js` | Git writes and the two-sided read of each changed path |
| `graph.js` | The commit graph's `git log` read, its lane layout (`assignLanes`), and the local-only set behind the empty dots (`localOnly`) |
| `search.js` | `rg` / `git grep` parsing and the fallback decision |
| `changes.js`, `fileops.js`, `fileLink.js`, `fileIcons.js`, `images.js` | Change aggregation, CRUD, link parsing, icon map, image dimension parsing |
| `agents.js` | Pure agent grouping/selection (`groupAgents`, `agentOrder`, `pickAgent`) |
| `i18n.js` | `en` and `zh` strings |
| `gpui-kit` shims, `ui.js`, `os.js`, `powershell.js` | Drawing helpers, OS differences, Windows shell |

## Layout Geometry

`layouts/herdr-ade.json` is a `column root`:

```
body
├─ sidebar (268 px, divider 1 px, hover: accent) → brand 46 px, spaces, agents, footer 69 px
└─ work
   ├─ tabs-row (42 px) → tabs, actions 108 px, panel-toggle 36 px
   └─ work-body (divider 1 px, hover: accent)
      ├─ main-frame → main (flush pane: no padding, no radius, no border, border-coloured focus ring)
      └─ panel (368 px, resizable: false; min 220 when a narrow window squeezes it, flush to the window edge)
         → drawer-header 42 px, stack panel-body { files, scm, search }
status-row (28 px) → status-commands, live-ports 64 px, status 120 px
ade-host (0 px)    → part "host", always mounted
```

`keys.json` contains the source bindings.
`sync.sh` merges only the missing `layout:herdr-ade` / `mod:herdr-ade` entries into an app home.
It makes a backup of the existing file first.

## Rules That Keep It Coherent

- **One write path.** `lib/remoteFs.js` saves on this computer and on all other machines.
  A second path gives a second place for errors in Unicode, argv limits, mode preservation and conflict detection.
- **One editor-open entry point.** Files, Search hits, Source Control rows and terminal links all call `openFile`/`openEditor` (with `openInSplit` for a pane and `openDiffTab` for main-panel diffs).
  `herdr-ade.editorJump` uses one key per file, so two fast link clicks cannot overwrite each other.
- **One scan.** Panels read `readStatus`, `readDiffStat` or `readChangesCached`.
  No panel starts its own `git status`.
  Call `invalidate(root, on)` after a change instead.
  The poll is the backstop: Files and Source Control also scan at once after a CLI branch switch, a finished terminal command, a window refocus, or a local `watchFolder` event.
- **Staged-only commit, and `--` always.** `commitStaged` commits the index and nothing else: no pathspec, no `add`, and an empty index causes an error.
  All paths go after `--`, and `createBranch`/`deleteBranch` reject names that start with `-`.
  Thus a file name is never read as a revision or an option.
  Stage-all stays an explicit button.
- **Diffs open in the main panel.** Selection of a changed file in Source Control opens or reuses the full Diff tab.
  It does not put an inline diff in the 368 px right panel.
- **Locale parity.** Each key exists in both `en` and `zh` with identical `{placeholder}` names and no duplicate keys.
  `tests/i18n.test.mjs` fails the build if this is not true.
- **Always-mounted command host.** See [`runtime.md`](runtime.md).
- **Notices stay accurate.** When you add a file from a third party, add it to `NOTICE` or `mods/herdr-ade/NOTICE`.
  When you remove one, remove its entry if necessary.
