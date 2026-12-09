# Herdr ADE

Herdr ADE is an Agent Development Environment for [Herdr](https://herdr.app).
It uses the Orca UI shell (forked from [VladTemp27/herdr-orca](https://github.com/VladTemp27/herdr-orca), Apache-2.0).
It adds an IDE right panel (**Files**, **Source Control**, **Project Search**).
It adds main-panel Git diff and agent review.
It adds terminal `Ctrl+Click` file links.
It adds an editor that saves files on any machine.

![The Herdr ADE window](preview.png?v=2026-12-03)

The IDE parts come from [2code at `3be336e1205`](https://github.com/AkaraChen/2code/tree/3be336e1205ccc15896153e769ad9d34c4f7cdf9).
See [`NOTICE`](NOTICE) and [`mods/herdr-ade/NOTICE`](mods/herdr-ade/NOTICE).

To build, test, or change a mod, read **[`docs/`](docs/index.md)**.
[`AGENTS.md`](AGENTS.md) contains the rules for coding agents.

## Install

```sh
./scripts/sync.sh            # install into your ~/.config/herdr-app
./scripts/sync.sh --dev      # into ~/.config/herdr-app-dev (a second window)
```

`sync.sh` copies these files:

- `mods/` (the 13 Orca shell mods, `open-zed` and `herdr-ade`)
- `themes/herdr-ade-*.json` and `layouts/herdr-ade.json`
- The `layout:herdr-ade` / `mod:herdr-ade` bindings in `keys.json`

The script makes a backup of `keys.json` before it changes it.
Then press `Ctrl+Shift+L` and select `herdr-ade`.

For `--dev`, add `--launch` to start the detached window.
Or set `HERDR_APP_HOME` to the same folder.
On Windows from WSL, also set `WSLENV=HERDR_APP_HOME`.
If you do not set it, the child process does not see the variable.
For more data, read [`docs/release.md`](docs/release.md).

`herdr-app check <app home>/mods/herdr-ade` finds errors before you restart the window.
`Ctrl+Alt+Shift+Escape` restores the `main` layout.
It also moves a broken `keys.json` aside.

## The Window

| Area | Content |
|---|---|
| Left sidebar (268 px) | Orca `better-sidebar`: machines, folders, projects with nested worktrees and inline agents and sub-agents, hover cards (note, live ports), worktree notes, and a footer with the agent count. |
| Center workspace | Pill tab bar (`my-tabs`, with Windows window controls, editor dirty dots, unsaved-close confirmation, and a sidebar toggle that shows only while the sidebar is hidden) and run actions (`t3-actions`) and right-panel toggle. Framed terminal, editor and Diff tabs with `my-pane` headers. Bottom status bar, 28 px (`my-status` and `live-ports`). |
| Right panel (368 px, fixed; a narrow window squeezes it to 220) | Mode bar with **Files**, **Source Control** (Merge Conflicts, Staged Changes, Changes, `+add -del` stats, commit graph, staged-only commit box, branch sync) and **Search** (`rg` / `git grep`). Press `Ctrl+Shift+G` or `Ctrl+Shift+B` to show or hide it. |

The Files tree works by right-click: a row gives New File, New Folder, Rename, Delete, copy path, open and reveal; the empty space below the tree gives New File and New Folder in the workspace root.

A 0 px command host is always mounted.
Thus the global commands (`newTerminal`, `find`, `diff`, `search`, `focusSidebar`) operate even when the right panel is hidden.

A project's sidebar icon is the GitHub owner's avatar once it downloads, else a raster logo in the repository (`logo.png`, `public/favicon.png`; not an SVG, which can be a template glyph and draw nothing), else a coloured tile with the project's initial.
A space menu closes the hover card and the live-ports popup, so neither is left underneath the Project settings dialog.

The `+` menu opens the focused folder in VS Code or in Zed.
A row reads *not installed* while this computer has neither that editor's CLI nor its URL scheme.
A folder on another machine opens through that editor's own remote support, so the window is here and the files stay there.

## Keys

| Key | Function |
|---|---|
| `Ctrl+S` | Save the file (on any machine; a stale file causes a conflict, not data loss) |
| `Ctrl+F` / `Ctrl+G` | Find in the file (Enter for next, `Shift+Enter` for previous) / go to `line[:column]` |
| `Ctrl+/` | Comment or uncomment the lines the selection touches (one line at the caret) |
| `Ctrl+Shift+O` | Open the current file beside its terminal |
| `Ctrl+Shift+K` | Find a file |
| `Ctrl+Shift+F` | Search the project |
| `Ctrl+Shift+G` / `Ctrl+Shift+B` | Show or hide the right drawer (Source Control) |
| `Ctrl+Shift+D` | Open the diff dialog (select lines, add review comments, send to an agent) |
| `Ctrl+Shift+T` | Open a new terminal |
| `Shift+Delete` | Delete the selected Files rows (also plain `Delete` once the panel holds the keyboard, e.g. after a popup over it closes or `pane.go` lands on it). Goes to the trash; a permanent delete is offered when the machine has no trash. |
| `Ctrl+Shift+L` | Change the layout |

In a terminal, `Ctrl+G` opens the diff dialog.
In the editor, the same key goes to a line.
Thus the dialog also uses `Ctrl+Shift+D`.
On macOS, use `Cmd` where this document writes `Ctrl`.

## Screenshots

The Source Control drawer shows merge conflicts, staged files and changed files.
It shows `+add -del` stats, the staged-only commit box and branch sync.
The full window is the image at the top of this page.

![Source Control panel](docs/images/source-control.png?v=2026-12-03)

## Editor

Tabs can show writable files from any machine in the space.
Supported types: text, Markdown, SVG, and images.
In the Markdown preview, a Mermaid diagram or a fenced code block wider than the panel scrolls sideways with a horizontal bar; prose keeps wrapping.
Soft wrap and auto-save are toolbar switches.
The editor stores them in `localStorage`.
Auto-save is **off** at install.
Auto-save stops after a failed save.

- `Ctrl+S` reads the hash before it writes.
  If an agent changed the file in the same time, the editor shows a conflict with an **Overwrite** button.
  It never overwrites the agent work silently.
- Files, Search hits, Source Control rows and terminal links use the same open function.
  Thus a terminal link opens the tab that is already open.
  It does not make a second copy.

## Images and Previews

Raster and vector previews operate on any machine:

- Types: `png`, `jpg`/`jpeg`, `gif`, `webp`, `svg`, `bmp`, `ico`, `avif`, `tif`/`tiff`
- This computer reads bytes directly.
- A different machine sends bytes as base64 through one `exec` (limit 5 MiB).

Images keep their true aspect ratio.
The viewer gives:

- **Zoom** (`−` / `Fit` ↔ `100%` / `+`, 25% to 400 %), reload without cache.
- A **Backdrop** switch (`Canvas` | `Dark` | `Light`) for transparent images.
- Format, dimension and size data.
- `.svg` gets **`Edit | Split | Preview`** (default is Preview) with live visual updates when you edit the XML.
- Before/after image diffs, on local and remote/WSL repositories.

## Source Control

Sections follow Git order: **Merge Conflicts**, **Staged Changes**, **Changes** (worktree and untracked, marked `U`).
Each section shows Material file icons and `+add -del` stats.

- Select a changed file to open its full Unified/Split diff (staged against worktree) in a reusable **Diff** tab in the main panel.
  The Diff tab gives review comments (→ `hc send`), History, and Open File.
  It does not put an inline diff in the narrow right panel.
- Staged rows give unstage.
  Worktree rows give stage and discard (press a second time to arm it).
  Conflict rows give neither.
  `Stage all` / `Unstage all` are in the group headers.
  A narrow window squeezes the panel under 300 px, and those row buttons then wait for the pointer, so the name keeps the width.
- The commit box commits **only staged files**.
  No summary means no commit.
  An empty index causes an error, not a commit of all files.
  `Commit & Push` pushes after the commit.
  `Amend` changes the last commit; it does not add a new commit.
- The sync row shows the upstream and `↓behind ↑ahead` with Fetch, Pull and Push.
  A diverged branch causes plain `git pull` to refuse (this is a Git rule).
  The message shows below the box with a × that clears it.
  Resolve it in a terminal.
- `Discard` removes worktree changes only:
  it deletes an untracked file,
  it restores a tracked file to the index state.
  Thus staged data stays staged.

### Commit Graph

Below the changed files, **Graph** shows the last 30 commits, newest first.
Each row draws the commit on its lane: merges open a second lane and join it where the branch started.
A filled dot is a commit a remote already has; an empty one is a commit no remote has, and hovering it says so.
A branch or tag badge sits next to the subject, and the author's name sits at the right.
The count at the right of the section header adds that up: `↑3` is how many shown commits no remote has, `↑3+` when local history runs past the window.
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
Type text and wait 250 ms.
Then `rg --vimgrep --smart-case` searches the checkout.
When `rg` is absent or refuses (exit 2), `git grep -n -I` searches instead.
The header shows which tool responded.
Hits are grouped by file.
Select a hit to open that file at that line.
The box stops at 300 hits and tells you.
`Ctrl+Shift+F` shows the tab and puts focus in the field.

## Agents and Review

Live agents and sub-agents show below each project and worktree, each marked `Needs you`, working or idle.
The footer counts them and jumps to the first one that needs you.
Select changed lines in a diff and send review notes.
The notes go to the agent that runs in that space (`hc send`).
Thus review reaches the terminal that can act on it.

## Files on a Different Machine

A space can be on WSL, an SSH host, or a cloud VM.
Herdr calls read the files there.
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

Saves stop at **512 KiB** and previews stop at **5 MiB**.
[`docs/remote-files.md`](docs/remote-files.md) describes the protocol.
It is the only write path in the code.

## Limits

- **No LSP.** The Herdr editor highlights and folds code, but it gives no completion or go-to-definition.
  Available functions: find in file, go to line, toggle comment, soft wrap, auto-save and terminal-link jump.
- **One scan per checkout.** `git status` and `--numstat` run each 2.5 s while an agent works, each 10 s when no agent works, and never when the window is away.
  A CLI branch switch, a finished terminal command, a window refocus or a local file change scans at once instead of waiting for the next tick.
  Explorer, Source Control and Diff views all read that one scan.
- **No PR or issue status.** The sidebar and status bar show branch, ahead/behind and ports, not GitHub PRs, checks or linked issues; no `gh` CLI is needed or run. Use `gh` in a terminal, or the GitHub page, when you want that.
- **Size limits.** 512 KiB per save, 5 MiB per image.
- **Attribution:** The Orca shell and the IDE parts keep their notices in `NOTICE` and `mods/herdr-ade/NOTICE`.

## Development

Data about build, test and ship operations is in [`docs/`](docs/index.md):

| Page | Content |
|---|---|
| [`docs/index.md`](docs/index.md) | Prerequisites, the dev window loop, verification commands |
| [`docs/runtime.md`](docs/runtime.md) | What the QuickJS/GPUI mod runtime permits and forbids |
| [`docs/architecture.md`](docs/architecture.md) | Mod map, layout geometry, rules for coherence |
| [`docs/remote-files.md`](docs/remote-files.md) | The one write path, size limits, image decoding |
| [`docs/testing.md`](docs/testing.md) | Test suites, panel harness, live smoke checklist |
| [`docs/release.md`](docs/release.md) | `sync.sh` app homes, `--dev` test, promotion of a dev build |

## License

MIT © 2026 Fadhel Haidar — see [`LICENSE`](LICENSE).
That covers this repo's own code, layouts, themes and docs.
Files derived from other projects keep their own terms:
the Orca shell mods and the IDE parts taken from Herdr's shipped mods are Apache-2.0, the Lucide icons are ISC and the Material file icons are MIT.
[`NOTICE`](NOTICE) and [`mods/herdr-ade/NOTICE`](mods/herdr-ade/NOTICE) name each upstream, with the full texts in [`licenses/`](licenses), [`mods/herdr-ade/LICENSE-Herdr.txt`](mods/herdr-ade/LICENSE-Herdr.txt) and beside the icons.
