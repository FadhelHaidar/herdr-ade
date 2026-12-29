# Test

```sh
python3 -m unittest discover -s tests -v
node --test tests/*.test.mjs
find mods -name '*.js' -print0 | xargs -0 -n1 node --check
python3 -c 'import json, glob; [json.load(open(f, encoding="utf-8")) for f in glob.glob("**/*.json", recursive=True)]'
```

Run all four commands before each commit.
The last two are fast and find the two failures that are invisible in a diff:
a syntax error in a mod that Herdr refuses to load,
and an unbalanced brace in a JSON layout.

## The Suites

| Suite | Coverage |
|---|---|
| `remoteFs.test.mjs` | Tests the save protocol against real files through the real POSIX shell: hash mismatch, missing file, Unicode, chunk limits, size cap, mode preservation |
| `scm.test.mjs` | Tests staging, unstaging, per-hunk stage/unstage/discard, Git stash push/list/apply/pop/drop, index-only commit, index against worktree diffs, `--` and leading-dash guards, against real checkouts |
| `scmStatus.test.mjs` | Tests the `X`/`Y` parser: both sides kept, unmerged codes first, literal NUL paths untrimmed |
| `graph.test.mjs` | Tests the graph's log parsing (`parseLog` records and their bodies, refs), `assignLanes`, and the local-only set behind the empty dots against real checkouts: merges, a lane cap, a windowed history, a remote-tracking ref, a detached HEAD |
| `repoCache.test.mjs` | Tests one `git status` per checkout, one scan at a time, faster while an agent works, none while the window is away |
| `search.test.mjs` | Tests `rg --vimgrep` and `git grep` output, grouping, literal/case flags, `replaceInText`/`previewSegments`, safe `replaceInFiles` (dirty skip + conflict check), and fallback when `rg` is absent or refuses |
| `checkouts.test.mjs` | Tests `ade-sidebar`'s ref-only checkout reads against real repositories: unborn, upstream, detached and linked worktrees, non-git folders |
| `projectIcons.test.mjs` | Tests the repo-logo fallback against real checkouts: only a shallow raster logo wins; SVG, empty and vanished files are not drawn |
| `panelHarness.mjs` + `filesPanel.test.mjs` / `scmPanel.test.mjs` / `searchPanel.test.mjs` / `drawerTabs.test.mjs` / `brand.test.mjs` / `newMenu.test.mjs` / `paneHeader.test.mjs` | Tests panel, menu, and pane-header element trees, headless (also shared by `spaceMenu`, `livePorts`, `myTabs`, `diffTarget`, `dxFeatures`, `memoryOptimizations`, and `auditFixes`) |
| `fileSelection.test.mjs` | Tests Files row selection: one click, ctrl-click, shift range, a drag onto a folder, and rows that disappear |
| `tokens.test.mjs` | Tests that every `text_size` in `mods/herdr-ade` is a `lib/tokens.js` step, and that a numeric radius only rounds a dot or a hairline |
| `mainDispatch.test.mjs` | Tests `Host.command`, palette/keybinding/layout part resolution (`mountedModCount === 6`), `EditorPart.splitRight` + `editorJump`, SVG preview controls, and Markdown scroll containers |
| `diffTarget.test.mjs` | Tests a Diff tab re-targeting itself after render, since the host refuses `cx.notify()` during render |
| `editor-link.test.mjs` | Tests `./path/to/file:12:3` parsing: diagnostics kept, remote paths kept, URLs and bare names rejected |
| `myTabs.test.mjs` | Tests press selection, drag threshold and cancellation, ghost and marker geometry, exact bidirectional drop indices, zoom conversion, tab semantics, keyboard navigation, native close controls, and Page-key move bindings |
| `spaceMenu.test.mjs` | Tests that the space menu closes the hover card and the ports popup first, and nothing else |
| `images.test.mjs` | Tests base64 over `exec`, decode, cache write, and the metadata path for an image that is too large |
| `editors.test.mjs` | Tests the editor rows' Zed URLs, CLI arguments, ssh host lookup, WSL distro detection, and the probe script |
| `mermaid.test.mjs` | Tests the Mermaid parser and SVG renderer: flowcharts, sequence/state/pie/class/ER, escaping, unsupported types, the `mmdc` probe |
| `agents.test.mjs` | Tests which agent receives a review (pure: no window, no Herdr call) |
| `memoryOptimizations.test.mjs` | Tests lazy tab init, released find inputs, Editor/Markdown scroll restore and hibernation, Diff hibernation/virtualization, stopped watchers, Search hit expiry, `ade-tabs` cleanup, `ade-status`/`ade-ports` cadence, and `ade-sidebar` embedded footer |
| `livePorts.test.mjs` | Tests that the ports popup forgets itself on close, and scanner port ownership in `ade-status/ports-scan.js` |
| `i18n.test.mjs` | Tests that `en` and `zh` state the same things: no missing key, no duplicate, matching `{placeholders}` |
| `platform.test.mjs` | Tests that a remote POSIX space keeps its own file operations on a Windows host. Windows creation quotes literal paths. |
| `auditFixes.test.mjs` | Tests regression guards: scroll containers, `.d.ts` runtime exports, `ade-*` naming/`cloned_from`-free manifests/bundled SVGs, host command dedup, editor ID uniqueness, capture-phase `on_window_mouse_up`, FileMenu WSL/macOS reveal, Diff diagonal scroll lock, `docs/architecture.md` `PARTS` sync, `Finder.shown()` memoization, `EditorPart.poll()` skip, `Spaces` watch filter & icon cache, and `ade-status` port backoff |
| `dxFeatures.test.mjs` | Tests Finder `:line:col` & recents, Diff hunk chips & Viewed marks, SCM Stash UI, Search & Replace panel, File Duplicate, file copy/cut/paste helpers (`pathExists`, `copyName`, `freeName`, `distinctParents`, `transferPaths`), and Back/Forward `NavHistory` / `Host` dispatch |
| `transfer.test.mjs` | Tests cross-machine `machines()` / `route()` classification, Windows↔WSL UNC bridge, WSL↔SSH single-leg `scp -s`, A→B relay isolation and cleanup, leg progress & cancel between legs, temp cleanup, rename race retry, and cut trash/permanent-delete fallback |
| `undo.test.mjs` | Tests the Files panel `UndoStack`: record clears redo, barriers, `pushUndo` preserving redo, and cap of 20 |
| `test_sync.py` | Tests `sync.py` (and `sync.sh` wrapper) primary/dev app-home selection, key merge, backups, stale-file pruning, `--check`, `--uninstall`, `--dev` isolation, and `--launch` checks |

## The Panel Harness

`tests/panelHarness.mjs` installs a stand-in for `gpui-kit`, `gpui-base`, and `herdr` (`registerHooks` from `node:module`).
It renders a part and returns the element tree.
Panels use chain-heavy builders, and a lost closing paren still parses.
It only nests one block quietly inside a different block.
That occurred once, so the shape is asserted and not eyeballed:
five vertical sections below the `Scm` root (`header`, `syncRow`, `list`, `graphSection`, `commitBox`), the summary inside the commit box, one row per side of each change, one row per commit in the graph, hits below their file header.

When you add a panel, assert its *shape* here, not its style.

## The Live Smoke Test

Node tests mock the Herdr host and run POSIX fixtures.
Passing tests do not mean that the layout draws.
In the dev window (see [`index.md`](index.md)), on a temporary space over a temporary repo, do these steps:

1. Load the layout and the Files / Source Control panels, with no `*.error` files below the app home.
2. Open, edit and save a WSL file with `Ctrl+S`.
3. Re-sync a small edit. Confirm that the dev window reloads without errors.
4. In a Windows-local space: operate the three window controls. Make and rename a temporary file whose name has a space and an apostrophe.
5. Open a changed image in both the editor and the diff.
6. In a WSL terminal, `Ctrl+Click` an existing `./path/to/file:12:3` link and check that it jumps to the correct position, both when the file is closed and when its tab is already open.
7. Test Finder `path:line:col` & empty-query recent files, Diff hunk Stage/Unstage/Discard + Viewed auto-reset, SCM Stash push/apply/pop/drop, Search & Replace (with live preview and one dirty tab skipped), Files Duplicate, and `Alt+[` / `Alt+]` tab cycling (plus Back / Forward in the command palette).
8. From a terminal parked in a subfolder of the repo, press `Ctrl+Shift+D`: the Diff tab lists every changed file at the checkout root and opens the first; commit and see it empty to "No changes detected".
9. In an editor tab, press `Ctrl+F` without clicking the code first: the bar opens; `Ctrl+F` or `Ctrl+G` closes it again.
10. In Files, test Copy, Cut, and Paste via both `Ctrl/Cmd+C`/`X`/`V` and the right-click menu: in one folder (collision auto-rename `name copy.ext`, `name copy 2.ext`), into a subfolder, into a collapsed folder, across two spaces on the same machine, between Windows ↔ WSL, between WSL/local ↔ an SSH machine, and between two SSH machines (confirming a failed cut leaves sources intact and a full cut turns into a copy clipboard at the destination).
11. In Files, test Undo (`Ctrl/Cmd+Z`) and Redo (`Ctrl/Cmd+Y` / `Ctrl/Cmd+Shift+Z`) on same-machine copy/cut-paste, drag-move, Rename/Duplicate, and cross-machine copy (trash-only undo; Delete and cross-machine cut stop as barriers), plus the 250 ms-delayed bottom progress strip and Stop-after-current-file button on a multi-item or cross-machine transfer.

## Screenshots in the README

The README shows seven shots of the real window, all taken with `herdr-app shot` from the dev app home:
the full window at the top (`preview.png`, which is also the layout switcher `preview`), and under their
sections the Files tree (`docs/images/files.png`), the editor (`docs/images/editor.png`), the Source
Control drawer (`docs/images/source-control.png`), the Diff tab (`docs/images/diff.png`), Project
Search (`docs/images/search.png`) and the Finder (`docs/images/finder.png`).
Retake them after a visible change.
Every shot uses dark mode: `app.theme` cannot switch to the bundled light themes (`themes/herdr-ade-*light.json`).
Then resize to 1600 px before you commit:

```sh
convert shot.png -resize 1600x -strip -colors 192 -depth 8 \
  -define png:compression-level=9 docs/images/<name>.png
```

Overwriting an image in place can leave GitHub's image proxy serving the previous copy for a
while until its cache expires (`preview.png` must keep its name for the layout switcher).

## When a Mod Fails to Load

```powershell
herdr-app check $env:HERDR_APP_HOME\mods\herdr-ade   # add --print-spec to see the tree
herdr-app status                                    # layout, focus, overlays, mod errors
herdr-app shot /tmp/mod.png                         # the visual check that counts
Get-ChildItem $env:HERDR_APP_HOME -Filter '*.error' -Recurse
```

`check` loads the mod, builds it and makes its eager elements in a hidden window.
It exits with non-zero status and the exact error.
Remember that `init()` runs during a check, so a mod that spawns or writes needs `if (checking()) return;`.
See [`runtime.md`](runtime.md).
`Ctrl+Alt+Shift+Escape` restores the `main` layout and moves a broken `keys.json` aside.
