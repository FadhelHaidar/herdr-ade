# Herdr ADE

Herdr ADE is an Agent Development Environment for [Herdr](https://herdr.app).
It uses the Orca UI shell (forked from [VladTemp27/herdr-orca](https://github.com/VladTemp27/herdr-orca), Apache-2.0).
It adds an IDE right panel (**Files**, **Source Control**, **Project Search**).
It adds main-panel Git diff and agent review.
It adds terminal `Ctrl+Click` file links.
It adds an editor that saves files on any machine.

![The Herdr ADE window](preview.png)

The IDE parts come from [2code at `3be336e1205`](https://github.com/AkaraChen/2code/tree/3be336e1205ccc15896153e769ad9d34c4f7cdf9).
See [`NOTICE`](NOTICE) and [`mods/herdr-ade/NOTICE`](mods/herdr-ade/NOTICE).

To build, test, or change a mod, read **[`docs/`](docs/index.md)**.
[`AGENTS.md`](AGENTS.md) contains the rules for coding agents.

## Install

Requires **Herdr Desktop**, **Python 3.8+**, and **`git`** (optional: `rg` for faster search, `gh` for PR/issue worktree lookup and higher GitHub API limits with `herdr-pkg`).

### Standalone installer (`scripts/sync.py` / `scripts/sync.sh`)

```sh
# macOS / Linux / WSL
./scripts/sync.sh                  # install into ~/.config/herdr-app
./scripts/sync.sh --check          # run `herdr-app check` on all 15 staged mods first
./scripts/sync.sh --dev            # install into ~/.config/herdr-app-dev (a second window)

# Native Windows (PowerShell or CMD)
python scripts/sync.py             # install into %USERPROFILE%\.config\herdr-app
python scripts/sync.py --check
python scripts/sync.py --dev
```

The installer copies these files:

- `mods/` (`herdr-ade` and the 14 `ade-*` shell mods, with all chrome icons bundled locally)
- `themes/herdr-ade-*.json`, `layouts/herdr-ade.json`, and `preview.png`
- The `layout:herdr-ade` / `mod:herdr-ade` bindings in `keys.json`

Upgrades prune deleted files inside owned mod folders while preserving `*.d.ts`, `jsconfig.json`, `runtime.json`, `*.error`, and dot-prefixed files or directories (such as `.cache/`), and migrate unmodified retired ADE keybindings in `keys.json` while keeping your custom overrides.
To uninstall cleanly (removing only unmodified ADE bindings and matching `preview.png`), run `python scripts/sync.py --uninstall` (add `--dev` for the dev home).

The script makes a backup of `keys.json` before it changes it.
Then press `Ctrl+Shift+L` and select `herdr-ade`.

### With `herdr-pkg`

```sh
P=~/.config/herdr-app/mods/pkg/pkg.py
python3 "$P" install FadhelHaidar/herdr-ade --yes
# Or pin a release tag (for example v0.2.2):
python3 "$P" install FadhelHaidar/herdr-ade --ref v0.2.2 --yes
```

Notes for `herdr-pkg` users:

- All 14 shell mods use the `ade-*` prefix (and have no `cloned_from`), so installing alongside `herdr-orca` or community mods never clashes.
- If you installed via `sync.py`/`sync.sh` first, `herdr-pkg`'s auto-adopt only searches the top 300 repos per GitHub topic, so adopt explicitly with `--from FadhelHaidar/herdr-ade` (one name per call).
- `herdr-pkg` manages `mods/`, `layouts/`, and `keys.json` only; copy `themes/herdr-ade-*.json` manually if you want the bundled ADE themes.

For `--dev`, add `--launch` to start the detached window.
Or set `HERDR_APP_HOME` to the same folder (used only when `--dev` is passed).
On Windows from WSL, `--launch` appends `HERDR_APP_HOME` to `WSLENV`; if launching manually, set `WSLENV=HERDR_APP_HOME` (or append `:HERDR_APP_HOME`).
If you do not set it, the child process does not see the variable.
For more data, read [`docs/release.md`](docs/release.md).

`herdr-app check <app home>/mods/herdr-ade` finds errors before you restart the window.
`Ctrl+Alt+Shift+Escape` restores the `main` layout.
It also moves a broken `keys.json` aside.

## The Window

| Area | Content |
|---|---|
| Left sidebar (268 px) | Top `brand` strip (46 px: Herdr mark, picker, hide-sidebar toggle) above `ade-sidebar`: machines, folders, projects with nested worktrees and inline agents/sub-agents (`Needs you`, working, `done`, or idle with elapsed durations; toggleable via the header `Agents` switch), hover cards (note, live ports), worktree notes, and a footer with the agent count (switches to compact numbered rows below 160 px). Press `Ctrl+Alt+B` (macOS `Cmd+B`) to show or hide it. |
| Center workspace | Pill tab bar (`ade-tabs`, with OS window controls where the host draws them, editor dirty dots, unsaved-close prompt, worktree-space removal dialog when closing the last tab, run actions via `ade-actions`, right-panel toggle, and a sidebar toggle that appears only while the sidebar is hidden). Framed terminal, editor, and Diff tabs (with per-hunk stage/unstage/discard and `Viewed` marks that reset when the diff changes) with `ade-pane` headers (program icon, title, folder, `Needs you` chip, `done` dot, and split/zoom/close controls). Bottom status bar, 28 px (`ade-status` with branch, palette hint, `ade-ports` live-ports button, and machine label). |
| Right panel (368 px, fixed; a narrow window squeezes it to 220 px) | Mode bar (icons only below 250 px; active tab remembered per space, defaulting to Source Control) with **Files**, **Source Control** (Merge Conflicts, Staged Changes, Changes, collapsible Stashes, repo-wide `+add -del` header total, commit graph, staged-only commit box, branch sync), and **Search** (`rg` / `git grep`, `Aa` Match Case, collapsible literal Replace with live inline preview). Press `Ctrl+Shift+B` (macOS `Cmd+Shift+B`) to show or hide it. |

Drag a tab at least 4 px to reorder it. The left half of a target inserts before it and the right half inserts after it, including the outer edges of the first and last tabs. The dragged tab leaves an empty placeholder in place, the ghost follows the pointer horizontally along the bottom of the tab bar, and the accent marker shows the insertion point without moving the other tabs. Releasing outside the tab strip or scrolling the wheel during a drag cancels the move. Ordinary clicks, double-click rename, right-click menus, and wheel navigation outside a drag keep their existing behavior.

Tab enters the tab list at the active tab. Left/Right cycle through tabs, Home/End jump to the ends, and Enter/Space returns to the selected tab's pane. Only the active tab's close button is in the Tab order.

The Files tree works by right-click: a row gives Open (files), Open in Default App and Reveal (on local and Windows-hosted WSL spaces), New File, New Folder, Rename, Duplicate, Copy Relative Path, Copy Absolute Path, Refresh, and Delete; selecting multiple rows with `Ctrl/Cmd+Click` or `Shift+Click` switches the menu to Delete N Items, Move to…, Copy to…, Copy Absolute Path, and Refresh; the empty space below the tree gives New File, New Folder, and Refresh in the workspace root. Dragging rows onto a folder moves them, and dropping files from the OS file manager copies them in. A row click opens a file; once the tree holds the keyboard (via `Ctrl+Shift+E` / `Cmd+Shift+E`, click, `pane.go`, or `Tab`), `↑`/`↓` move the highlight (`Shift+↑`/`Shift+↓` extend the selection range), `←`/`→` collapse/step out or expand/step in, `Enter` opens or toggles, and `Delete`, `Backspace`, or `Shift+Delete` opens delete confirmation.

![Files tree with the row menu](docs/images/files.png)

A 0 px command host is always mounted.
Thus the global commands (`newTerminal`, `focusSidebar`, `find`, `diff`, `files`, `search`, `scm`, `navBack`, `navForward`) operate even when the right panel is hidden.

A project's sidebar icon uses a custom emoji or letter from Project settings first, else the GitHub owner's avatar once it downloads, else a shallow raster logo in the repository (`logo.png`, `public/favicon.png`; not an SVG, which can be a template glyph and draw nothing), else a colored tile with the space name's initial.
A space menu closes the hover card and the `ade-ports` popup, so neither is left underneath the Project settings dialog.

The `+` menu (`ade-new-menu`, navigated with `↑`/`↓`, `Enter`, and `Esc`) offers Terminal, installed agents (quick-launched with `1` through `9`), New project…, New space, New worktree…, Open worktree…, and opening the focused folder in VS Code or Zed.
An editor row reads *not installed* while this computer has neither that editor's CLI, its URL scheme, nor (on macOS) its `.app` bundle; on Windows, Zed requires `zed` on `PATH` for WSL folders because Zed has no `zed://` WSL link.
A folder on another machine opens through that editor's remote support (with optional SSH host aliases in `hosts.json` under the editor mod folder), so the window stays here and the files stay there.

## Keys

| Key | Function |
|---|---|
| `Ctrl+S` (macOS `Cmd+S`) | Save the file (compares the snapshot locally or SHA-256 on WSL/SSH; a stale file causes a conflict, not data loss) |
| `Ctrl+F` / `Ctrl+G` (macOS `Cmd+F` / `Cmd+G`) | Find in the file (up to 2,000 matches; keeps focus in Find so `Enter` steps next, `Shift+Enter` steps previous, `Esc` closes) / go to `line[:column]` in editor views |
| `Ctrl+/` (macOS `Cmd+/`) | Comment or uncomment the lines the selection touches (one line at the caret) |
| `Ctrl+Shift+O` (macOS `Cmd+Shift+O`) | Split the current file right |
| `Ctrl+Shift+K` (macOS `Cmd+K`; `Ctrl+P`/`Cmd+P` in ADE views) | Toggle the Finder dialog with live side-by-side preview (recent files first when empty; supports `path:line[:col]`) |
| `Ctrl+Shift+E` (macOS `Cmd+Shift+E`) | Open and focus **Files** in the right drawer (focuses the file tree) |
| `Ctrl+Shift+G` (macOS `Cmd+Shift+G`) | Open and focus **Source Control** in the right drawer (focuses the commit summary box) |
| `Ctrl+Shift+F` (macOS `Cmd+Shift+F`) | Open and focus **Search & Replace** across the project (`Aa` Match Case, live inline literal replace preview, skips unsaved dirty tabs) |
| `Alt+[` / `Alt+]` | Switch to the previous / next tab in the current space (Back / Forward history remains in the command palette) |
| `Ctrl+Shift+B` (macOS `Cmd+Shift+B`) | Show or hide the right drawer (defaults to Source Control; remembers the last tab per space) |
| `Ctrl+Shift+D` (macOS `Cmd+Shift+D` or `Cmd+G` outside ADE views) | Open or reuse the main-panel Diff tab (falls back to the Diff dialog if no space is active) |
| `Ctrl+Shift+T` (macOS `Cmd+T`) | Open a new terminal |
| `Ctrl+Alt+[` / `Ctrl+Alt+]` (macOS `Cmd+Option+[` / `Cmd+Option+]`) | Switch to the previous / next space |
| `Ctrl+Alt+Up` / `Ctrl+Alt+Down` (macOS `Cmd+[` / `Cmd+]`) | Switch to the previous / next agent |
| `Ctrl+Alt+B` (macOS `Cmd+B`) | Show or hide the left sidebar |
| `Cmd+W` / `Cmd+Shift+W` (macOS) | Close the current tab / pane (clean editor and Diff tabs close immediately; confirms unsaved editors, terminal tabs, and worktree removal) |
| `Cmd+N` / `Cmd+Shift+N` (macOS) | Open the New worktree / New project dialog |
| `Delete` / `Backspace` / `Shift+Delete` | Delete the selected Files rows when the Files tree holds keyboard focus. Goes to the trash; a permanent delete is offered when the machine has no trash. |
| `↑` / `↓` (`Shift+↑` / `Shift+↓`) | Move the Files highlight through the tree (wraps at the ends) or extend the selection range. The highlight alone never opens a file. |
| `←` / `→` | Close a folder or step out to its parent; open a folder or step into its first child. |
| `Enter` | Open the highlighted file, or toggle the highlighted folder. |
| `Ctrl+Alt+Page Up` / `Ctrl+Alt+Page Down` (macOS `Cmd+Option+Page Up` / `Cmd+Option+Page Down`) | Move the current tab left / right, wrapping at the ends |
| `Shift+Enter` | Insert a newline in the terminal |
| `Alt+Left` / `Alt+Right` | Move the cursor backward / forward one word in the terminal |
| `Ctrl+Shift+L` | Change the layout |

In the `herdr-ade` layout on macOS, `Cmd+G` opens the Diff tab outside ADE views (while `Cmd+G` / `Ctrl+G` inside ADE views goes to a line; use `Cmd+Shift+D` to open Diff from any view including the drawer and editor), and `Cmd+K` / `Cmd+T` omit `Shift`.
On Windows and Linux, use `Ctrl+Shift+D` for Diff (`Ctrl+G` goes to a line inside editor views). Herdr's default `"terminal"` section also binds `Ctrl+Shift+F` to `terminal.search` (which takes precedence while a terminal has focus); outside a terminal (or if you remove that `"terminal"` binding in `keys.json`), `Ctrl+Shift+F` opens Project Search, which is also available in the command palette.
Editor shortcuts (`Ctrl+S`, `Ctrl+F`, `Ctrl+G`, `Ctrl+/`, `Ctrl+Shift+O`) apply only to the focused editor pane.

## Editor

The editor shows every file as a tab, with its language highlighted and its path in the header.
The full window at the top of this page is the editor beside the Files tree, with README.md in **Split** mode.

![Editor on a modified file beside the Source Control drawer](docs/images/editor.png)

Tabs can show writable files from any machine in the space.
Supported types: text, Markdown (`.md`, `.mdx`, `.markdown`), Mermaid (`.mmd`, `.mermaid`), SVG (`.svg`), and images.
Markdown and Mermaid files open with **`Edit | Split | Preview`** (default Split), and Mermaid cards in Markdown preview include a Code / Diagram toggle.
The built-in renderer supports `flowchart`/`graph`, `sequenceDiagram`, `stateDiagram`, `classDiagram`, `erDiagram`, and `pie`, with an optional local `mmdc` fallback for additional diagram types.
In the Markdown preview, a Mermaid diagram or a fenced code block wider than 44 columns scrolls sideways with a horizontal bar; prose keeps wrapping and preserves scroll position across tab and mode switches.
Soft wrap and auto-save are toolbar switches stored in `localStorage`, both **off** at install, and auto-save pauses while an error or conflict banner is visible.
Dirty tabs also write periodic recovery copies (`1500` ms) so reopening after an unexpected close offers **Discard** / **Restore**, while background disk polling silently reloads clean files and prompts **Keep Mine** / **Reload** on dirty ones.

- `Ctrl+S` (macOS `Cmd+S`) compares the loaded snapshot locally or the SHA-256 on WSL/SSH before writing.
  If an agent changed the file in the meantime, the editor shows a conflict with an **Overwrite** button.
  It never overwrites agent work silently.
- Files, Search hits, Source Control rows, and terminal links use the same open function (`openFile`/`openEditor`).
  Thus a terminal link focuses the tab that is already open instead of opening a second copy.

### Find File

`Ctrl+Shift+K` (macOS `Cmd+K`; `Ctrl+P`/`Cmd+P` in ADE views) toggles the Finder: type part of a path and the results list (up to 200 matches; non-Git folders scan up to 20,000 files) sits beside a 180-line live preview of the highlighted file.
Use `↑`/`↓` to move the selection, `Enter` to open it (`path:line[:col]` jumps to that spot), and `Esc` to close; an empty query lists recent files first; images and binary files show a binary-file notice instead of text.

![Finder with live side-by-side preview](docs/images/finder.png)

## Images and Previews

Raster and vector previews operate on any machine:

- Types: `png`, `jpg`/`jpeg`, `gif`, `webp`, `svg`, `bmp`, `ico`, `avif`, `tif`/`tiff` (PNG, GIF, WebP, and SVG render natively; JPEG, BMP, ICO, TIFF, and AVIF are converted locally to PNG before display)
- This computer copies bytes directly; a different machine sends raster bytes as base64 through one `exec` (5 MiB limit; unreadable or oversized remote images show an error state)

Images keep their true aspect ratio.
The viewer gives:

- **Zoom** (`−` / `Fit` ↔ `100%` / `+`, 25% to 400%), and reload without cache for raster images.
- A **Backdrop** switch (`Canvas` | `Dark` | `Light`) for transparent images.
- Format, dimension, and size metadata.
- `.svg` gets **`Edit | Split | Preview`** (default is Preview) with 250 ms debounced live visual updates when you edit the XML (editing toolbar controls hide in Preview mode).
- Before/after image diffs, on local and remote/WSL repositories.

## Source Control

The Source Control drawer shows merge conflicts, staged files, changed files, and stashes, with a repo-wide `+add -del` header total, a staged-only commit box, and branch sync.

![Source Control drawer with the commit graph](docs/images/source-control.png)

Sections follow Git order: **Merge Conflicts**, **Staged Changes**, **Changes** (worktree and untracked, marked `U`), and collapsible **Stashes** (when stashes exist, with `Apply`, `Pop`, and two-click `Drop`).
Each row shows a Material file icon and status badge (up to 1,000 entries); the panel header shows the repo-wide `+add -del` total, `staged/total` count, a **Stash** button (which pushes including untracked files, using the summary box text if present), and a **View diff** button for the multi-file Diff dialog.

- Select a changed file to open its Unified/Split diff in a reusable **Diff** tab in the main panel (`HEAD` vs staged for Staged Changes, index vs worktree for Changes, `HEAD` vs worktree for Merge Conflicts).
  The Diff tab gives per-hunk stage/unstage/discard, `Viewed` marks (auto-reset when the diff hash changes), History (last 200 commits), Open File, and review comments (`hc send`).
  It does not put an inline diff in the narrow right panel.
- Worktree rows give stage and discard (**first** click arms `Discard?`, **second** click discards; hovering off resets it); staged rows give unstage; all rows give Open and View diff dialog.
  `Stage all` / `Unstage all` are in the group headers.
  Under 300 px panel width, row action buttons wait for hover or arming, file subtitles hide, and `Commit & Push` stacks below `Amend` and `Commit`.
- The commit box commits **only staged files**.
  `Commit` and `Commit & Push` stay disabled until both a summary and at least one staged change exist (so `Amend` in the panel also requires a staged change; `commitStaged` rejects an empty index).
  The separate Diff dialog (`View diff` button) provides per-file checkboxes (`commitPicked`), per-file `+add -del` stats, and full-file Discard back to `HEAD`.
- The sync row shows the upstream and `↓behind ↑ahead` with Fetch, Pull, and Push.
  A diverged branch causes plain `git pull` to refuse (this is a Git rule).
  The message shows below the box with a × that clears it.
  Resolve it in a terminal.
- `Discard` in the Source Control panel removes worktree changes only:
  it deletes an untracked file,
  or restores a tracked file to the index state so staged data stays staged.

![Diff tab with hunk actions and review comments](docs/images/diff.png)

### Commit Graph

Below the changed files, **Graph** shows the last 30 commits, newest first (up to 6 lanes).
Each row draws the commit on its lane: merges open a second lane and join it where the branch started.
A filled dot is a commit a remote already has; an empty one is a commit no remote has, and hovering it says so.
Hovering any commit row for 2 seconds opens a detail card with the message body, author, email, date, committer (if different), refs (including remotes), short hash, and merge parent count.
A local branch or tag badge sits next to the subject, and the author's name sits at the right.
The count at the right of the section header adds that up: `↑3` is how many shown commits no remote has, `↑3+` when local-only commits continue past the 60-commit lookahead window.
It compares against every remote-tracking ref, so a commit pushed to another branch counts as pushed even when the sync row still shows it as ahead.
A checkout with no fetched remote fills every dot and shows no count: nothing is claimed.
Select a commit to open it in the **Diff** tab's History, with its files already listed.
The clock in the section header opens History without a commit.

Drag the divider above **Graph** to make the section taller or shorter.
It stops so the changed files and the commit box keep their room.
Select the header to collapse the section.
Both the height and the collapsed state are remembered.

## Project Search

A Search tab is adjacent to Files and Source Control.
Type text and wait 250 ms (`Ctrl+Shift+F` / macOS `Cmd+Shift+F` opens the panel and focuses the field).
By default, `rg --vimgrep --smart-case` searches the checkout; when `Aa` Match Case is toggled on, it uses `--case-sensitive`.
When the collapsible **Replace** row is open, searches switch to literal fixed-string matching (`--fixed-strings` and `--ignore-case` unless `Aa` is on) and show live inline match/replacement previews.
When `rg` is absent or returns an exit code other than `0` or `1`, `git grep -n -I` searches instead (requiring a Git repo if `rg` is missing).
The header shows which tool responded (`rg` or `git`).
Hits are grouped by file and stop at 300 hits with a truncation notice.
Select a hit to open that file at that line.
Single-file Replace runs immediately; multi-file Replace All asks for a second click to confirm.
Replace writes through `lib/remoteFs.js`, skips unsaved dirty tabs, and reports SHA-256 conflicts instead of overwriting edits.
Results clear 60 seconds after the Search tab is hidden and re-run automatically when you return.

![Project Search with live replace preview](docs/images/search.png)

## Agents and Review

Live agents and sub-agents show below each project and worktree, each marked `Needs you`, working, `done`, or idle (with elapsed state duration; sub-agents map `done` to idle and `error` to blocked).
The footer counts them and jumps to the first one that needs you (hidden when the `Agents` toggle is off).
Select lines in a diff to add review comments; the Review dialog lists all currently running agents (defaulting to the focused or first running agent) and sends notes with `hc send`, or copies them to the clipboard when no agent is running.

## Files on a Different Machine

A space can be on WSL, an SSH host, or a cloud VM.
Herdr calls read text files there (up to 1 MiB via `readTextFile`).
One `exec` shell script writes them.
The script does these steps:

1. It checks the SHA-256 of the text that the editor loaded.
2. It writes a temporary file adjacent to the target.
3. It renames the temporary file to the target.

Thus a save is complete or it does not occur.
An agent edit causes a conflict.
Paths and text go as argv and base64.
Thus quotes, newlines, `$`, globs and non-ASCII names never enter the shell parser.
CRLF/BOM bytes stay identical.
A saved file keeps its mode, so `chmod +x` remains.

Saves stop at **512 KiB** and remote image previews stop at **5 MiB**.
[`docs/remote-files.md`](docs/remote-files.md) describes the protocol.
It is the only text-save path in the code.

## Limits

- **No LSP.** The Herdr editor highlights and folds code, but it gives no completion or go-to-definition.
  Available functions: find in file, go to line, toggle comment, soft wrap, auto-save, recovery drafts, and terminal-link jump.
- **Shared panel scan.** In the right panel, Explorer and Source Control share `repoCache`: `git status` and `--numstat` run each 2.5 s while an agent works, each 10 s when no agent works, and never while the window is inactive.
  A CLI branch switch, a finished terminal command, a window refocus, or a local `watchFolder` event triggers a scan at once.
  The main-panel `Diff` runs in its own VM (single-file opens from Source Control run only that file's diff; multi-file Diff views scan `readChangesCached` on open or reload), and `ade-sidebar` runs its own 3 s / 15 s ref-only poll.
- **No PR or issue status.** The sidebar shows branch and the active space's ahead/behind, and the status bar shows branch, palette hint, ports, and machine, not GitHub PRs, checks, or linked issues. `gh` is only run on demand inside the New worktree and New project dialogs.
- **UI language.** `herdr-ade` selects English (`en`) or Simplified Chinese (`zh`) from `$LC_ALL`, `$LC_MESSAGES`, and `$LANG`; the `ade-*` shell mods stay in English.
- **Attribution:** The Orca shell and the IDE parts keep their notices in `NOTICE` and `mods/herdr-ade/NOTICE`.

## Development

Data about build, test and ship operations is in [`docs/`](docs/index.md).

## Honorable Mentions

Herdr ADE builds on work from these projects and repositories:

| Project | Role in Herdr ADE | License |
|---|---|---|
| [herdrdev/herdr-app](https://github.com/herdrdev/herdr-app) | Herdr Desktop host runtime and shipped mods (`files`, `changes`, `tabs`, `spaces`, `agents`) | Apache-2.0 |
| [VladTemp27/herdr-orca](https://github.com/VladTemp27/herdr-orca) | Base shell layout and adapted `ade-*` shell mods (`ade-menu`, `ade-new-menu`, `ade-pane`, `ade-status`, `ade-tabs`, `ade-worktree`, `ade-ports`, `ade-new-project`, `ade-new-worktree`, `ade-project-settings`, `ade-open-vscode`, plus the Orca fork of `ade-sidebar`) | Apache-2.0 |
| [AkaraChen/2code](https://github.com/AkaraChen/2code/tree/3be336e1205ccc15896153e769ad9d34c4f7cdf9) | Base IDE mod (`mods/herdr-ade/`: flat panels, Source Control, Editor, Diff, Search, and `zh` strings) | See [NOTICE](NOTICE) |
| [munza/herdr-mods](https://github.com/munza/herdr-mods) | Better Sidebar by Tawsif Aqib, source for `mods/ade-sidebar` (via `herdr-orca`) | Apache-2.0 |
| [JinJieBeWater/herdr-t3](https://github.com/JinJieBeWater/herdr-t3) | `t3-actions`, source for `mods/ade-actions` and the run-actions bar control in `mods/ade-tabs` | Apache-2.0 |
| [LaiqianDS/herdr-mods](https://github.com/LaiqianDS/herdr-mods) | Material Icon Theme lookup (`lib/fileIcons.js`) and file-tree icons (`icons/files/`, carried via `2code`) | MIT |
| [Lucide](https://lucide.dev) | Bundled UI chrome icons in `mods/herdr-ade/icons/` and `ade-*` mods (plus Feather-derived icons) | ISC (MIT for Feather subset) |
| [zed-industries/zed](https://github.com/zed-industries/zed) | `assets/icons/logo_96.svg` (`mods/ade-open-zed/zed.svg`) used to identify Zed in `ade-new-menu` | AGPL-3.0-or-later |

The original `git/project-icons.js` inside `herdr-orca` also credits "the paddock" Herdr mod for its initial icon-fetching idea (see [`NOTICE`](NOTICE)).

## License

MIT © 2026 Fadhel Haidar, see [`LICENSE`](LICENSE).
That covers this repo's own code, layouts, themes and docs.
Files derived from other projects keep their own terms:
the shell mods derived from `VladTemp27/herdr-orca`, `munza/herdr-mods`, `JinJieBeWater/herdr-t3`, and Herdr shipped mods, plus the IDE parts taken from Herdr's shipped mods, are Apache-2.0; the Lucide icons are ISC; the Material file icons are MIT; the IDE parts adapted from `AkaraChen/2code` are attributed in `NOTICE`; and `mods/ade-open-zed/zed.svg` carries an `AGPL-3.0-or-later` notice.
[`NOTICE`](NOTICE) and [`mods/herdr-ade/NOTICE`](mods/herdr-ade/NOTICE) name each upstream, with bundled license texts in [`licenses/`](licenses), [`mods/herdr-ade/LICENSE-Herdr.txt`](mods/herdr-ade/LICENSE-Herdr.txt), and beside the icons.
