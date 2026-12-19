# Architecture

Two halves make one window:
the **Orca shell** (13 mods adapted from `VladTemp27/herdr-orca`) draws the frame,
and the single **`herdr-ade`** mod fills it with the IDE (right panel, editor, diffs, finder, file menus, link handler, command host).

## The Shell: Orca & Consolidated Chrome

Only **6** mod blocks are mounted at rest by `layouts/herdr-ade.json` (down from 14), keeping QuickJS VM overhead near plain Herdr while preserving every feature:
- `brand` → `herdr-ade` (`part: "brand"`: the Herdr mark, the picker, and the hide-sidebar toggle)
- `spaces` → `ade-sidebar` (space list + inline agents + embedded footer)
- `tabs` → `ade-tabs` (pill tab bar + compact Actions control + right-panel toggle & OS window controls)
- `drawer` → `herdr-ade` (`part: "drawer"`, combining `drawerTabs` and lazy-mounted active `files`/`scm`/`search`)
- `status` → `ade-status` (branch/palette commands + compact live-ports button/scanner + machine status)
- `ade-host` → `herdr-ade` (`part: "host"`, 0 px global command host)

All popups, context menus, and dialogs (`ade-menu`, `ade-new-menu`, `ade-worktree`, `ade-new-project`, `ade-new-worktree`, `ade-open-vscode`, `ade-open-zed`, `ade-project-settings`, `ade-actions` menu/editor, `ade-ports` popup, and `ade-sidebar` hover card/groups/note) stay separate and open only on demand.
Thus an edit to an on-demand mod shows nothing until you open it.

**Drawn by the layout:**

| Mod | Block | Function |
|---|---|---|
| `ade-sidebar` | `spaces` | Shows machines, folders, projects, worktrees, inline agents under their space, embedded footer, hover cards, and notes |
| `ade-tabs` | `tabs` | Shows pill tab bar, window controls, dirty dots, unsaved-close confirmation, worktree-space close, compact run-actions button, right-panel toggle, and a sidebar toggle while the sidebar is hidden |
| `ade-pane` | pane `header` | Shows pane frames and headers: program icon, agent name, header actions |
| `ade-status` | `status` | Shows status bar: focused folder, branch, palette hint, and compact live-ports button |

**Opened on demand, never mounted in the layout:**

| Mod | Opened By | As |
|---|---|---|
| `ade-actions` | Actions button in `ade-tabs` | popup menu & action editor dialog |
| `ade-ports` | Ports button in `ade-status` | popup port list |
| `ade-menu` | `ade-sidebar` space context menu | popup |
| `ade-new-menu` | the `+` in `ade-tabs` | popup |
| `ade-worktree` | `ade-menu`, and `ade-tabs` when it closes a linked worktree space | dialog |
| `ade-new-worktree` | `ade-sidebar` new-worktree button, `ade-menu` | dialog |
| `ade-new-project` | `ade-new-menu` | `run("mod.open", …)` |
| `ade-open-vscode` | `ade-new-menu` | `run("mod.open", …)` |
| `ade-open-zed` | `ade-new-menu` | `run("mod.open", …)` |
| `ade-project-settings` | `ade-menu` → "Project settings…" | dialog |

They share state through `shared()` under `ade.*` keys (with fallback reads from legacy keys for persisted user data), never through imports.
See [`runtime.md`](runtime.md).
`ade-project-settings` → `ade-sidebar` / `ade-new-worktree`, and `ade-ports` → `ade-status`, are the two important pairs.
The `ade-*` shell mods were originally adapted from `VladTemp27/herdr-orca` and Herdr shipped mods (see [`NOTICE`](../NOTICE)); their manifests intentionally omit `cloned_from` so `herdr-pkg` treats them as adoptable package mods instead of local clones.

## Dependencies That Do Not Ship Here

`mods/` in this checkout contains all ADE mods and all UI chrome icons.
Only three Herdr Desktop host dialogs are invoked by name:

| Stock Mod | Called As | From |
|---|---|---|
| `picker` | `run("mod.open", { name: "picker" })` | the `brand` part's search button |
| `confirm` | `openOverlay({ mod: "confirm", kind: "dialog", … })` | `ade-actions` (delete an action), `ade-tabs` (close an unsaved tab) |
| `machine-add` | `run("mod.open", { name: "machine-add" })` | `ade-sidebar` footer "Add machine" |

Two bundled icon sets, all inside `mods/herdr-ade/icons/` (plus each `ade-*` mod's own icons):

| Path | Source | Use |
|---|---|---|
| `mods/herdr-ade/icons/*.svg` | Lucide (ISC, `icons/LICENSE-Lucide.txt`) and shell glyphs (Apache-2.0) | IDE buttons and shared shell chrome (spinners, chevrons, settings, branch, folders, close) |
| `mods/herdr-ade/icons/files/` | Material Icon Theme, MIT (`icons/files/LICENSE-material-icon-theme.txt`) | File-tree type icons, from the map in `lib/fileIcons.js` |

The `lib/fileIcons.js` header names the generator that made its map (`scripts/build-file-icons.mjs`).
That script is **not** in this checkout.
Thus edit the map by hand only when necessary and state it in the commit.

## The IDE Mod: `mods/herdr-ade/`

One multi-part ES module.
Herdr cannot import across mod folders, so all parts are here.
The layout selects one part with `props.part`.

```js
export const PARTS = { host: Host, brand: Brand, diff: Diff, review: Review, editor: EditorPart,
                       fileMenu: FileMenu, filePrompt: FilePrompt, fileDelete: FileDelete,
                       unsaved: Unsaved, finder: Finder, files: Files, scm: Scm,
                       search: Search, drawerTabs: DrawerTabs, drawer: Drawer }
```

| Part | Function |
|---|---|
| `host` | 0 px command host: locale detection, closed-tab removal, global command dispatch |
| `brand` | The sidebar's top strip: Herdr mark, picker button, and the toggle that hides the sidebar |
| `files` | Shows the file tree |
| `scm` | Shows Source Control rows, commit graph, commit box, sync row, and the dismissible action error strip |
| `search` | Shows project search field and grouped hits |
| `editor` | Shows a code/Markdown/SVG/image tab; in the preview, wide Mermaid diagrams and fenced code blocks scroll sideways |
| `diff` | Shows the reusable main-panel Diff tab (Unified/Split, History, review) |
| `review` | Shows the diff-and-comment dialog, sends notes with `hc send` |
| `finder` | Shows quick file finder |
| `fileMenu`, `filePrompt`, `fileDelete`, `unsaved` | Show file CRUD menus and the unsaved-close prompt |
| `drawer` | Combines `drawerTabs` and lazy-mounted active `files` / `scm` / `search` in one VM |
| `drawerTabs` | Shows the right panel mode bar |

`link.js` is the terminal `Ctrl+Click` handler (`kind: "file"`, pattern `.+`, from `mod.json`).
Most commands arrive through `nextCommand()`; each part declares the ones it handles in its class's `COMMANDS` and dispatches them itself.
`Host.command` is the global dispatcher for the panel commands, an if/else chain over `Host.COMMANDS`.
For `search` it shows the `panel` block, selects the `search` child, then hands `{ name, nonce }` on `shared("herdr-ade.command")`.

Libraries (`lib/`) that are not a UI:

| File | Function |
|---|---|
| `remoteFs.js` | The only read/write path for text and bytes. See [`remote-files.md`](remote-files.md) |
| `editor.js` | The only open-file entry point: `openFile`, `openEditor`, `openInSplit`, `openDiffTab` |
| `repoCache.js` | The only `git status` / `--numstat` scan |
| `git.js` | The `git` argv helper with Herdr's read-only flags (`READ`) and the result shape the readers share |
| `scm.js` / `scmStatus.js` | Git writes and the two-sided read of each changed path |
| `graph.js` | The commit graph's `git log` read (`%x1e`-terminated records: header, body, email, date, committer), its lane layout (`assignLanes`), and the local-only set behind the empty dots (`localOnly`) |
| `search.js` | `rg` / `git grep` parsing and the fallback decision |
| `mermaid.js` | The pure-JS Mermaid parser and GPUI-safe SVG renderer, with the optional `mmdc` fallback |
| `changes.js`, `fileops.js`, `fileLink.js`, `fileIcons.js`, `images.js` | Change aggregation, CRUD, link parsing, icon map, image dimension parsing |
| `agents.js` | Pure agent grouping/selection (`groupAgents`, `agentOrder`, `pickAgent`) |
| `i18n.js` | `en` and `zh` strings |
| `tokens.js` | The UI scale (type, spacing, radius, icon sizes) the IDE parts share; shell mods mirror it by hand |
| `gpui-kit` shims, `ui.js`, `os.js`, `powershell.js` | Drawing helpers, OS differences, Windows shell |

## Layout Geometry

`layouts/herdr-ade.json` is a `column root`:

```
body
├─ sidebar (268 px, divider 1 px, hover: accent) → brand 46 px, spaces (with embedded 69 px footer)
└─ work
   ├─ tabs-row (42 px) → tabs (with embedded actions + panel-toggle + window buttons)
   └─ work-body (divider 1 px, hover: accent)
      ├─ main-frame → main (flush pane: no padding, no radius, no border, border-coloured focus ring)
      └─ panel (368 px, resizable: false; min 220 when a narrow window squeezes it, flush to the window edge)
         → drawer (part "drawer": drawer-header 42 px + active files/scm/search)
status-row (28 px) → status (ade-status: commands + live-ports button + machine)
ade-host (0 px)    → part "host", always mounted
```

`keys.json` contains the source bindings.
`sync.py` (wrapped by `sync.sh`) merges only the missing `layout:herdr-ade` / `mod:herdr-ade` entries into an app home and migrates legacy bindings.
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
