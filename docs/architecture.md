# Architecture

Two halves, one window: the **Orca shell** (13 mods adapted from
`VladTemp27/herdr-orca`) draws the frame, and the single **`herdr-ade`** mod fills
it with the IDE (right panel, editor, diffs, finder, file menus, link handler,
command host).

## The shell: 13 Orca mods

Only six of the thirteen are drawn by the layout. The rest are never in
`layouts/herdr-ade.json` at all: another mod opens them as an overlay or a popup,
so editing one and waiting for it to appear does nothing until you trigger it.

**Drawn by the layout** (`better-sidebar` appears four times, once per `props.view`):

| Mod | Block | What it draws |
|---|---|---|
| `better-sidebar` | `spaces`, `agents`, `sidebar-footer`, `panel-toggle` | machines, folders, projects, worktrees, inline agents, hover cards, notes, footer, and the right-panel toggle in the tab row |
| `my-tabs` | `tabs` | pill tab bar, window controls, dirty dots, unsaved-close confirmation, worktree-space close |
| `my-pane` | pane `header` | pane frames and headers: program icon, agent name, header actions |
| `t3-actions` | `actions` (108 px) | run button and its menu |
| `my-status` | `status-commands`, `status` | status bar: focused folder, branch, PR state |
| `live-ports` | `live-ports` (64 px) | port button and the popup list it opens |

**Opened on demand — never in the layout:**

| Mod | Opened by | As |
|---|---|---|
| `my-menu` | `better-sidebar` space context menu | popup |
| `my-new-menu` | the `+` in `my-tabs` | popup |
| `my-worktree` | `my-menu`, and `my-tabs` when closing a linked worktree space | dialog |
| `new-worktree` | `better-sidebar`'s new-worktree button, `my-menu` | dialog |
| `new-project` | `my-new-menu` | `run("mod.open", …)` |
| `open-vscode` | `my-new-menu` | `run("mod.open", …)` |
| `project-settings` | `my-menu` → "Project settings…" | dialog |

They share state through `shared()`, never through imports — see
[`runtime.md`](runtime.md). `project-settings` → `better-sidebar` /
`new-worktree`, and `live-ports` → `my-status`, are the two important pairs. The
Orca mods are adapted from Herdr's own shipped `menu`, `new-menu`, `pane`, `tabs`,
`worktree` and `workspace-status` mods (see each `mod.json`'s `cloned_from`), which
stay in the app home alongside them, unused.

## Dependencies that do not ship here

`mods/` in this checkout is **only** the ADE's own mods. Herdr's own shipped mods
live in the app home and are called by name:

| Stock mod | Called as | From |
|---|---|---|
| `workspace-chrome` | the 46 px `brand` block (`window_drag: true`) and 10 icon files | the layout, and every shell mod by `mods/workspace-chrome/*.svg` path |
| `confirm` | `openOverlay({ mod: "confirm", kind: "dialog", … })` | `t3-actions` (delete an action), `my-tabs` (close an unsaved tab) |
| `machine-add` | `run("mod.open", { name: "machine-add" })` | `better-sidebar`'s footer "Add machine" |

The icon paths are `spinner`, `chevron-down`, `plus`, `sidebar`, `settings`,
`folder`, `folder-plus`, `branch`, `git-branch`, `file-text`.

`sync.sh` neither copies nor prunes these — Herdr installs them, so a home that has
never been through Herdr's own first run renders no brand and missing icons.
Nothing in this repo can fix that for you.

Three icon sets, three jobs:

| Path | Source | Used for |
|---|---|---|
| `mods/workspace-chrome/*.svg` | Herdr Desktop (stock) | shell chrome: spinners, chevrons, the brand's sidebar/settings/folder glyphs |
| `mods/herdr-ade/icons/*.svg` | Lucide, ISC (`icons/LICENSE-Lucide.txt`) | the IDE mod's own buttons, via `ICON` in `lib/ui.js` |
| `mods/herdr-ade/icons/files/` | Material Icon Theme, MIT (`icons/files/LICENSE-material-icon-theme.txt`) | file-tree per-type icons, from the map in `lib/fileIcons.js` |

The `lib/fileIcons.js` header names the generator that produced its map
(`scripts/build-file-icons.mjs`); that script is **not** in this checkout, so edit
the map by hand sparingly and say so in the commit.

## The IDE mod: `mods/herdr-ade/`

One multi-part ES module. Herdr cannot import across mod folders, so every part
lives here and the layout picks one with `props.part`.

```js
export const PARTS = { host: Host, files: Files, scm: Scm, search: Search,
                       editor: EditorPart, diff: Diff, review: Review,
                       finder: Finder, fileMenu: FileMenu, drawerTabs: DrawerTabs }
```

| Part | Renders |
|---|---|
| `host` | 0 px command host: locale detection, closed-tab pruning, global command dispatch |
| `files` | the file tree |
| `scm` | Source Control rows, commit box, sync row |
| `search` | project search field and grouped hits |
| `editor` | a code/Markdown/SVG/image tab |
| `diff` | the reusable main-panel Diff tab (Unified/Split, History, review) |
| `review` | the diff-and-comment dialog, sending notes with `hc send` |
| `finder` | quick file finder |
| `fileMenu`, `filePrompt`, `fileDelete`, `unsaved` | file CRUD menus and the unsaved-close prompt |
| `drawerTabs` | the right panel's mode bar |

`link.js` is the terminal `Ctrl+Click` handler (`kind: "file"`, pattern `.+`, from
`mod.json`). Commands are declared in `mod.json`'s palette and dispatched by
`Host` through `TAB_COMMANDS`.

Libraries (`lib/`) that are not a UI at all:

| File | Owns |
|---|---|
| `remoteFs.js` | the only read/write path for text and bytes — see [`remote-files.md`](remote-files.md) |
| `editor.js` | the only open-a-file entry point: `openFile`, `openEditor`, `openInSplit`, `openDiffTab` |
| `repoCache.js` | the only `git status` / `--numstat` scan |
| `scm.js` / `scmStatus.js` | Git writes and the two-sided read of each changed path |
| `search.js` | `rg` / `git grep` parsing and the fallback decision |
| `changes.js`, `fileops.js`, `fileLink.js`, `fileIcons.js`, `images.js` | change aggregation, CRUD, link parsing, icon map, image dimension parsing |
| `agents.js` | pure agent grouping/selection (`groupAgents`, `agentOrder`, `pickAgent`) |
| `i18n.js` | `en` + `zh` strings |
| `gpui-kit` shims, `ui.js`, `os.js`, `powershell.js` | drawing helpers, OS quirks, Windows shell |

## Layout geometry

`layouts/herdr-ade.json` is a `column root`:

```
body
├─ sidebar (268 px) → brand 46 px, spaces, agents, footer 69 px
└─ work
   ├─ tabs-row (42 px) → tabs, actions 108 px, panel-toggle 36 px
   └─ work-body
      ├─ main
      └─ panel (368 px) → drawer-header 36 px, stack panel-body { files, scm, search }
status-row (28 px) → status-commands, live-ports 64 px, status 120 px
ade-host (0 px)    → part "host", always mounted
```

`keys.json` holds the source bindings; `sync.sh` merges only the missing
`layout:herdr-ade` / `mod:herdr-ade` entries into an app home and backs the
existing file up first.

## Rules that keep it coherent

- **One write path.** `lib/remoteFs.js` saves on this computer and on every other
  machine. A second path means a second place to get Unicode, argv limits,
  mode-preservation and conflict detection wrong.
- **One editor-open entry point.** Files, Search hits, Source Control rows and
  terminal links all call `openFile`/`openEditor` (with `openInSplit` for a pane
  and `openDiffTab` for main-panel diffs). `herdr-ade.editorJump` is keyed per
  file so two fast link clicks cannot clobber each other.
- **One scan.** Panels read `readStatus`, `readDiffStat` or `readChangesCached`.
  Nobody spawns their own `git status`; call `invalidate(root, on)` after a
  mutation instead.
- **Staged-only commit, and `--` always.** `commitStaged` commits the index and
  nothing else: no pathspec, no `add`, and an empty index is an error. Every path
  goes after `--`, and `createBranch`/`deleteBranch` reject leading-`-` names, so
  a filename is never read as a revision or an option. Stage-all stays an explicit
  button.
- **Diffs open in the main panel.** Clicking a changed file in Source Control
  opens or reuses the full Diff tab rather than cramming an inline diff into the
  368 px right panel.
- **Locale parity.** Every key exists in both `en` and `zh` with identical
  `{placeholder}` names and no duplicate keys — `tests/i18n.test.mjs` fails the
  build otherwise.
- **Always-mounted command host.** See [`runtime.md`](runtime.md).
- **Notices stay accurate.** Add a file from a third party and it belongs in
  `NOTICE` or `mods/herdr-ade/NOTICE`; removing one may mean removing an entry.
