# Architecture

Two halves make one window:
the **shell** (14 `ade-*` mods: 11 adapted from `VladTemp27/herdr-orca` and Herdr shipped mods, `ade-sidebar` from `munza/herdr-mods`, `ade-actions` from `JinJieBeWater/herdr-t3`, and `ade-open-zed` built here) draws the frame,
and the single **`herdr-ade`** mod fills it with the IDE (right panel, editor, diffs, finder, file menus, link handler, command host).

## The Shell: Orca & Consolidated Chrome

Only **6** mod blocks are mounted directly in `layouts/herdr-ade.json` (`brand`, `spaces`, `tabs`, `drawer`, `status`, `ade-host`), plus `ade-pane` in `main`'s `pane.header` (`reveal: "always"`, `height: 30`), keeping QuickJS VM overhead near plain Herdr while preserving every feature:
- `brand` → `herdr-ade` (`part: "brand"`: the Herdr mark, the picker, and the hide-sidebar toggle)
- `spaces` → `ade-sidebar` (space list + inline agents + embedded footer)
- `tabs` → `ade-tabs` (pill tab bar + compact Actions control + right-panel toggle & OS window controls)
- `main` (`pane.header`) → `ade-pane` (30 px pane header per pane)
- `drawer` → `herdr-ade` (`part: "drawer"`, combining `drawerTabs` and lazy-mounted active `files`/`scm`/`search`)
- `status` → `ade-status` (branch + palette commands + compact live-ports button/scanner + machine status)
- `ade-host` → `herdr-ade` (`part: "host"`, 0 px global command host)

All popups, context menus, and dialogs (`ade-menu`, `ade-new-menu`, `ade-worktree`, `ade-new-project`, `ade-new-worktree`, `ade-open-vscode`, `ade-open-zed`, `ade-project-settings`, `ade-actions` menu/editor, `ade-ports` popup, and `ade-sidebar` hover card/groups/note) stay separate and open only on demand.
Thus an edit to an on-demand mod shows nothing until you open it.

**Drawn by the layout:**

| Mod | Block | Function |
|---|---|---|
| `ade-sidebar` | `spaces` | Shows machines, folders, projects, worktrees, inline agents under their space, embedded footer, hover cards, and notes |
| `ade-tabs` | `tabs` | Shows pill tab bar with drag-to-reorder and keyboard navigation, OS window controls, dirty dots, unsaved-close confirmation, worktree-space close, `+` menu button, compact run-actions button, right-panel toggle, sidebar toggle while hidden, double-click rename, tab context menu, and space/agent navigation |
| `ade-pane` | `main` `pane.header` | Shows the 30 px pane header (program icon, agent/terminal name, folder, `Needs you` chip, `done` dot, and split/zoom/close controls); `layouts/herdr-ade.json` draws the pane frame |
| `ade-status` | `status` | Shows status bar: branch (when present), palette hint, compact live-ports button, and machine label |

**Opened on demand, never mounted in the layout:**

| Mod | Opened By | As |
|---|---|---|
| `ade-actions` | Actions button in `ade-tabs` | popup menu & action editor dialog (opens the editor directly when no actions exist) |
| `ade-ports` | Ports button in `ade-status` | popup port list |
| `ade-menu` | `ade-sidebar` space context menu, `ade-tabs` tab right-click, and `layouts/herdr-ade.json` `terminal_menu` | popup |
| `ade-new-menu` | the `+` in `ade-tabs` | popup |
| `ade-worktree` | `ade-menu`, and `ade-tabs` when it closes a linked worktree space | dialog |
| `ade-new-worktree` | `ade-sidebar` new-worktree button, `ade-menu`, `ade-new-menu`, and `cmd-n` | dialog |
| `ade-new-project` | `ade-new-menu` and `cmd-shift-n` | `run("mod.open", …)` |
| `ade-open-vscode` | `ade-new-menu` | `run("mod.open", …)` |
| `ade-open-zed` | `ade-new-menu` | `run("mod.open", …)` |
| `ade-project-settings` | `ade-menu` → "Project settings…" | dialog |

They share state through `shared()` (mostly under `ade.*` keys, plus `ade-tabs` reading `herdr-ade.editors`, `herdr-ade.editorPanes`, `herdr-ade.dirty`, and `herdr-ade.diffTabs` and opening `herdr-ade` `part: "unsaved"`, and `ade-new-worktree`'s legacy `projects.settings` fallback), never through imports.
See [`runtime.md`](runtime.md).
Important cross-mod pairs include `ade-project-settings` → `ade-sidebar` / `ade-new-worktree`, `ade-status` → `ade-ports` / `ade-sidebar`, `ade-tabs` ↔ `ade-actions`, `ade-sidebar` → `ade-tabs` (`ade.space-order`), `ade-sidebar` → `ade-menu` (`ade.space-parents`), `ade-sidebar` ↔ `ade-menu` / `ade-project-settings` (`ade.groups`), and `ade-sidebar` ↔ `ade-worktree` (`ade.notes`).
The `ade-*` shell mods were originally adapted from `VladTemp27/herdr-orca`, `munza/herdr-mods`, `JinJieBeWater/herdr-t3`, and Herdr shipped mods, plus `ade-open-zed` built here (see [`NOTICE`](../NOTICE)); their manifests intentionally omit `cloned_from` so `herdr-pkg` treats them as adoptable package mods instead of local clones.

## Dependencies That Do Not Ship Here

`mods/` in this checkout contains all ADE mods and all UI chrome icons.
Only three Herdr Desktop host dialogs and one shipped frame image (`frame/welcome/herdr.png` in `brand`) are referenced by name:

| Stock Mod | Called As | From |
|---|---|---|
| `picker` | `run("mod.open", { name: "picker" })` | the `brand` part's search button |
| `confirm` | `openOverlay({ mod: "confirm", kind: "dialog", … })` | `ade-actions` (delete an action), `ade-tabs` (confirm closing a non-last, non-unsaved-editor tab via `cmd-w`) |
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
                       unsaved: Unsaved, finder: Finder, drawer: Drawer }
```

| Part | Function |
|---|---|
| `host` | 0 px command host: locale detection, closed-tab removal, image cache pruning, `NavHistory` back/forward navigation, and global command dispatch |
| `brand` | The sidebar's top strip: Herdr mark (`frame/welcome/herdr.png`), picker button, and the toggle that hides the sidebar |
| `files` | Shows the file tree (click/keyboard nav, multi-select, copy/cut/paste across spaces and machines, undo/redo via `lib/undo.js`, delayed bottom transfer progress strip with Stop-after-current-file, internal move drag, external OS drop) |
| `scm` | Shows Source Control rows, Stashes, commit graph (with 2-second commit hover card), commit box, sync row, and the dismissible action error strip |
| `search` | Shows project search field (`Aa` Match Case), collapsible literal Replace with inline preview, and grouped hits |
| `editor` | Shows a code/Markdown/Mermaid/SVG/image tab (find, goto, comment, split, wrap, auto-save, recovery drafts, 5-min hibernation); in Markdown preview, wide Mermaid diagrams and fenced code blocks scroll sideways |
| `diff` | Shows the reusable main-panel Diff tab (Unified/Split, per-hunk actions, Viewed marks, History, review) and dialog fallback (`commitPicked`, 2-min hibernation) |
| `review` | Shows the diff-and-comment dialog, sends notes with `hc send` (or copies to clipboard) |
| `finder` | Shows quick file finder with live side-by-side preview, `:line[:col]` jumps, and recent files |
| `fileMenu`, `filePrompt`, `fileDelete`, `unsaved` | Show file CRUD menus (Copy/Cut/Paste via `herdr-ade.fileClipboard` / `herdr-ade.filesPaste`; Rename/Duplicate/Delete/bulk Move/Copy undo handoff via `herdr-ade.fileUndo`) and the unsaved-close prompt (opened by `ade-tabs` on unsaved editors) |
| `drawer` | Combines `drawerTabs` and lazy-mounted active `files` / `scm` / `search` in one VM, remembers active tab per space, clears hidden search hits after 60 s, switches to and focuses `files`/`scm`/`search` on `herdr-ade.command` (then clears it), and forwards `focus` (to `files`/`scm`/`search`) and `deleteSelected` |

`drawerTabs`, `files`, `scm`, and `search` are instantiated internally by `Drawer` rather than appearing in `PARTS`.

`link.js` is the terminal `Ctrl+Click` handler (`kind: "file"`, pattern `.+`, from `mod.json`).
Most commands arrive through `nextCommand()`; each part declares the ones it handles in its class's `COMMANDS` and dispatches them itself.
`Host.command` is the global dispatcher for the panel commands, an if/else chain over `Host.COMMANDS`.
For `files`, `search`, and `scm` it shows the `panel` block, then hands `{ name, nonce, at }` on `shared("herdr-ade.command")`.

Libraries (`lib/`) that are not a UI:

| File | Function |
|---|---|
| `remoteFs.js` | The only text save path (local snapshot + remote SHA-256) and remote byte reads. See [`remote-files.md`](remote-files.md) |
| `editor.js` | The only open-file entry point: `openFile`, `openEditor`, `openInSplit`, `openDiffTab`, plus find/comment/recent-file helpers |
| `repoCache.js` | Shared checkout cache (`readStatus`, `readDiffStat`, `readChangesCached`, `readGraphCached`, `readLocalOnlyCached`, `readAheadBehind`, `poll`, `paused`, `statusInterval`, `invalidate`) |
| `git.js` | The `git` argv helper with Herdr's read-only flags (`READ`) and the result shape the readers share |
| `scm.js` / `scmStatus.js` | Git writes (stage/unstage/discard, hunk actions, stashes, commits, sync, `sendToAgent`) and the two-sided status parser |
| `graph.js` | The commit graph's `git log` read (`%x1e`-terminated records: header, body, email, date, committer), its lane layout (`assignLanes`), and the local-only set behind the empty dots (`localOnly`) |
| `search.js` | `rg` / `git grep` parsing, fallback decision, and safe literal `replaceInFiles` / `previewSegments` |
| `mermaid.js` | The pure-JS Mermaid parser, Markdown block splitter, and GPUI-safe SVG renderer, with the optional `mmdc` fallback |
| `changes.js`, `fileops.js`, `transfer.js`, `undo.js`, `fileLink.js`, `fileIcons.js`, `images.js` | Change/diff/hunk/history helpers, file CRUD (`pathExists`, `distinctParents`, `copyName`, `freeName`, `transferPaths`), cross-machine copy/cut via UNC bridge and `scp -s` relay (with item/leg progress & cancel), in-memory `UndoStack`, link parsing, icon map, image caching/transcoding/diffing/dimension parsing |
| `navHistory.js` | Bounded Back/Forward navigation stack (`NavHistory`, `navEntryKey`, `MAX_ENTRIES = 30`) |
| `agents.js` | Which agent a review or note goes to (`pickAgent`) |
| `i18n.js` | `en` and `zh` strings |
| `tokens.js` | The UI scale (type, spacing, radius, icon sizes) the IDE parts share; shell mods mirror it by hand |
| `ui.js`, `os.js`, `powershell.js` | Drawing helpers, OS reveal differences, Windows PowerShell escaping & invocation |

## Layout Geometry

`layouts/herdr-ade.json` is a `column root` (`terminal_padding: [14, 12]`):

```
body (divider 1 px, hover: accent)
├─ sidebar (268 px, min 44, max 480, resizable: false) → brand 46 px, spaces (with embedded 69 px footer)
└─ work
   ├─ tabs-row (42 px) → tabs (with embedded actions + panel-toggle + window buttons)
   └─ work-body (divider 1 px, hover: accent)
      ├─ main-frame → main (flush pane: no padding, radius 0, gap 8, border-colored focus ring, 30 px always-revealed ade-pane header)
      └─ panel (368 px, min 220, max 900, resizable: false, flush to the window edge)
         → drawer (part "drawer": drawer-header 42 px + active files/scm/search)
status-row (28 px) → status (ade-status: branch + palette + live-ports button + machine)
ade-host (0 px)    → part "host", always mounted
```

`keys.json` contains the source bindings.
`sync.py` (wrapped by `sync.sh`) merges only the missing `layout:herdr-ade` / `mod:herdr-ade` entries into an app home without overwriting user changes.
It makes a backup of the existing file first.

## Rules That Keep It Coherent

- **One write path.** `lib/remoteFs.js` saves text on this computer and on all other machines.
  A second path gives a second place for errors in Unicode, argv limits, mode preservation and conflict detection.
- **One editor-open entry point.** Files, Search hits, Source Control rows and terminal links all call `openFile`/`openEditor` (with `openInSplit` for a pane and `openDiffTab` for main-panel diffs).
  `herdr-ade.editorJump` uses one key per file, so two fast link clicks cannot overwrite each other.
- **Shared drawer scan.** Explorer (`files`) and Source Control (`scm`) run in `Drawer`'s VM and read `readStatus`, `readDiffStat`, or `readChangesCached` from `repoCache` instead of spawning separate `git status` loops.
  Call `invalidate(root, on)` after a mutation instead.
  The poll is the backstop: Files and Source Control also scan at once after a CLI branch switch, a finished terminal command, a window refocus, or a local `watchFolder` event. (`Diff` runs in its own VM: single-file SCM tab opens run only that file's diff, while multi-file Diff views call their own `readChangesCached`.)
- **Staged-only commit, and `--` always.** `commitStaged` commits the index and nothing else: no pathspec, no `add`, and an empty index causes an error.
  All paths go after `--`.
  Thus a file name is never read as a revision or an option.
  Stage-all stays an explicit button.
- **Diffs open in the main panel.** Selection of a changed file in Source Control opens or reuses the full Diff tab.
  It does not put an inline diff in the 368 px right panel.
  `herdr-ade.diff` (Ctrl+Shift+D) opens the same tab at the checkout's root (`repoOf`) as an overview: changed-file list, commit box, first file open, "No changes detected" on a clean tree.
  A tab asked for one file keeps its list hidden and reads only that file's diff.
- **Locale parity.** Each key exists in both `en` and `zh` with identical `{placeholder}` names and no duplicate keys.
  `tests/i18n.test.mjs` fails the build if this is not true.
- **Always-mounted command host.** See [`runtime.md`](runtime.md).
- **Notices stay accurate.** When you add a file from a third party, add it to `NOTICE` or `mods/herdr-ade/NOTICE`.
  When you remove one, remove its entry if necessary.
