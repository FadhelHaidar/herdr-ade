# Architecture

Two halves, one window: the **Orca shell** (13 mods adapted from
`VladTemp27/herdr-orca`) draws the frame, and the single **`herdr-ade`** mod fills
it with the IDE (right panel, editor, diffs, finder, file menus, link handler,
command host).

## The shell: 13 Orca mods

| Mod | Draws |
|---|---|
| `better-sidebar` | left sidebar: machines, folders, projects, worktrees, inline agents, hover cards, notes, footer |
| `my-tabs` | pill tab bar, window controls, dirty dots, unsaved-close confirmation, worktree-space close |
| `my-pane` | pane frames and headers (program icon, agent name, header actions) |
| `my-status` | 28 px status bar: focused folder, branch, PR state |
| `my-menu` | context menus for pane/tab/space/global items |
| `my-new-menu` | last-known agents list, shown while `knownAgents()` re-checks |
| `my-worktree` | worktree dialog: new / open / remove |
| `t3-actions` | run button and its editor, commands kept in shared state |
| `live-ports` | status-bar port button and the popup list it opens |
| `new-project` | add project: open, clone, or create empty; remembers the default location |
| `new-worktree` | create worktree from a branch, issue, PR, or nothing |
| `project-settings` | identity, icon, worktree defaults |
| `open-vscode` | open the focused folder in local VS Code, or via Remote-SSH for another machine |

They share state through `shared()`, never through imports — see
[`runtime.md`](runtime.md). `project-settings` → `better-sidebar` /
`new-worktree`, and `live-ports` → `my-status`, are the two important pairs.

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
