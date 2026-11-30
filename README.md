# Herdr ADE

An Agent Development Environment for [Herdr](https://herdr.app): **Orca's UI
shell** (forked from [VladTemp27/herdr-orca](https://github.com/VladTemp27/herdr-orca),
Apache-2.0) combined with an IDE right panel (**Files**, **Source Control**,
**Project Search**), **main-panel Git diff & agent review**, terminal `Ctrl+Click`
file links, and an editor that saves to whichever machine a file lives on.

![The Herdr ADE window](layouts/herdr-ade.png)

IDE parts originated from [2code at `3be336e1205`](https://github.com/AkaraChen/2code/tree/3be336e1205ccc15896153e769ad9d34c4f7cdf9).
See [`NOTICE`](NOTICE) and [`mods/herdr-ade/NOTICE`](mods/herdr-ade/NOTICE).

Building on it, testing it, or changing a mod? That lives in **[`docs/`](docs/index.md)**;
[`AGENTS.md`](AGENTS.md) holds the rules a coding agent must follow.

## Install

```sh
./scripts/sync.sh            # install into your ~/.config/herdr-app
./scripts/sync.sh --dev      # into ~/.config/herdr-app-dev (a second window)
```

`sync.sh` copies `mods/` (the 13 Orca shell mods and `herdr-ade`),
`themes/herdr-ade-*.json` and `layouts/herdr-ade.json`, and adds the
`layout:herdr-ade` / `mod:herdr-ade` bindings to `keys.json` (backing it up
first). Then switch with `Ctrl+Shift+L` → `herdr-ade`. For `--dev`, launch
the detached window with `--dev --launch` (or set `HERDR_APP_HOME` to the same
folder; on Windows from WSL add `WSLENV=HERDR_APP_HOME` or the child process
won't see it). Details in [`docs/release.md`](docs/release.md).

`herdr-app check <app home>/mods/herdr-ade` reports what a bad edit broke before
the window is restarted; `Ctrl+Alt+Shift+Escape` always brings back the `main`
layout and sets a broken `keys.json` aside.

## The window

| Where | What |
|---|---|
| Left sidebar (268 px) | Orca's `better-sidebar`: machines, folders, projects with nested worktrees and inline agents & sub-agents, hover cards (PR, issue, live ports), worktree notes, and a footer (`Ctrl+Shift+A` toggles the Agents panel). |
| Center workspace | Pill tab bar (`my-tabs`, with Windows window controls, editor dirty dots and unsaved-close confirmation) + run actions (`t3-actions`) + right-panel toggle; framed terminal, editor and Diff tabs with `my-pane` headers; 28 px bottom status bar (`my-status` + `live-ports`). |
| Right panel (368 px) | Mode bar switching between **Files**, **Source Control** (Merge Conflicts, Staged Changes, Changes, `+add -del` stats, staged-only commit box, branch sync) and **Search** (`rg` / `git grep`). `Ctrl+Shift+G` or `Ctrl+Shift+B` toggles it. |

A 0 px command host is mounted at all times, so the global commands
(`newTerminal`, `find`, `diff`, `search`, `agents`, `focusSidebar`) work even
while the right panel is hidden.

## Keys

| Key | Does |
|---|---|
| `Ctrl+S` | save (any machine; a stale file is a conflict, not a clobber) |
| `Ctrl+F` / `Ctrl+G` | find in the file (Enter next, `Shift+Enter` previous) / go to `line[:column]` |
| `Ctrl+Shift+O` | split the current file beside its terminal |
| `Ctrl+Shift+K` | find file |
| `Ctrl+Shift+F` | project search |
| `Ctrl+Shift+A` | agents |
| `Ctrl+Shift+G` / `Ctrl+Shift+B` | right drawer (Source Control) |
| `Ctrl+Shift+D` | diff dialog (select lines → review comments → send to an agent) |
| `Ctrl+Shift+T` | new terminal |
| `Ctrl+Shift+L` | switch layout |

In a terminal `Ctrl+G` also opens the diff dialog; in the editor the same key goes
to a line, so the dialog has its own `Ctrl+Shift+D`. macOS uses `Cmd` where `Ctrl`
is written.

## Screenshots

Source Control in the drawer: merge conflicts, staged and changed files,
`+add -del` stats, the staged-only commit box and branch sync. The whole window
is the image at the top of this page.

![Source Control panel](docs/images/source-control.png)

## Editor

Tabs are remote-writable: text, Markdown, SVG, and images open from any machine a
space lives on. Soft wrap and auto-save are toolbar toggles kept in
`localStorage`; auto-save ships **off** and stops itself after a failed save.

- `Ctrl+S` re-reads the hash before writing, so a file an agent changed in the
  meantime comes back as a conflict with an **Overwrite** button, not a silent
  loss of their work.
- Files, Search hits, Source Control rows and terminal links all open through the
  same entry point, so a click on a terminal link lands in the tab that is already
  open instead of a second copy.

## Images & previews

Raster and vector previews work wherever the file lives: `png`, `jpg`/`jpeg`,
`gif`, `webp`, `svg`, `bmp`, `ico`, `avif`, `tif`/`tiff` — this computer reads
bytes directly, another machine sends them as base64 over one `exec` (capped at
5 MiB). Images keep their true aspect ratio, and the viewer offers:

- **Zoom** (`−` / `Fit` ↔ `100%` / `+`, 25 %–400 %), cache-busted reload.
- A **Backdrop** toggle (`Canvas` | `Dark` | `Light`) for transparent assets.
- Format, dimension and size metadata.
- `.svg` gets **`Edit | Split | Preview`** (defaulting to Preview) with live visual
  updates as you edit the XML.
- Before/after image diffs, on local and remote/WSL repositories alike.

## Source Control

Sections in Git's order: **Merge Conflicts**, **Staged Changes**, **Changes**
(working tree plus untracked, marked `U`), each with Material file icons and
`+add -del` stats.

- Clicking a changed file opens its full Unified/Split diff (staged vs. working
  tree) in a reusable **Diff** tab in the main panel — with review comments
  (→ `hc send`), History, and Open File. It does not squeeze an inline diff into
  the narrow right panel.
- Staged rows offer unstage; working-tree rows offer stage and discard (a second
  click arms it); conflict rows offer neither. `Stage all` / `Unstage all` sit in
  the group headers.
- The commit box commits **what is staged**. No summary means no commit, an empty
  index is an error rather than a commit of everything, and `Commit & Push`
  pushes after the commit. `Amend` rewrites the last commit instead of adding one.
- The sync row shows the upstream and `↓behind ↑ahead` with Fetch, Pull and Push.
  A diverged branch makes a plain `git pull` refuse (Git's own rule) and the
  message appears under the box — resolve it in a terminal.
- `Discard` throws away working-tree changes only: an untracked file is deleted, a
  tracked one goes back to the index, so anything staged stays staged.

## Project search

A Search tab next to Files and Source Control. Typing waits 250 ms, then
`rg --vimgrep --smart-case` searches the checkout; when `rg` is missing or refuses
(exit 2), `git grep -n -I` answers instead and the header says which tool did.
Hits are grouped by file; a click opens that file at that line. The box stops at
300 hits and says so. `Ctrl+Shift+F` brings the tab forward and focuses the field.

## Agents & review

Live agents and sub-agents appear nested under each project and worktree, and the
Agents view (`Ctrl+Shift+A`) lists them across the fleet. Selecting changed lines
in a diff and sending review notes targets the agent that is actually running in
that space (`hc send`), so review lands in the terminal that can act on it.

## Files on another machine

A space can live on WSL, an SSH box, or a cloud VM. Files there are read with
Herdr's own calls and written with one `exec`'d shell script: it checks the
SHA-256 of the text the editor loaded, writes a temp file beside the target and
renames it, so a save lands whole or not at all, and an agent's edit becomes a
conflict. Paths and text travel as argv and base64, so quotes, newlines, `$`,
globs and non-ASCII names never reach the shell's parser, and CRLF/BOM bytes
survive byte for byte. A saved file keeps its mode, so `chmod +x` survives.

Saves stop at **512 KiB** and previews at **5 MiB**. How that protocol is built,
and why it is the only write path in the codebase, is in
[`docs/remote-files.md`](docs/remote-files.md).

## Limits worth knowing

- **No LSP.** Herdr's editor highlights and folds, but offers no completion or
  go-to-definition. Find in file, go to line, soft wrap, auto-save and the
  terminal-link jump are the ergonomics on offer.
- **One scan per checkout.** `git status` and `--numstat` run every 2.5 s while an
  agent is working, every 10 s when none is, and not at all while the window is
  away — the Explorer, Source Control and Diff views all read that one scan.
- **Size caps.** 512 KiB per save, 5 MiB per image.
- **Attribution:** the Orca shell and the IDE parts keep their notices in `NOTICE`
  and `mods/herdr-ade/NOTICE`.

## Development

Everything about building, testing and shipping lives in [`docs/`](docs/index.md):

| Page | Covers |
|---|---|
| [`docs/index.md`](docs/index.md) | prerequisites, the dev window loop, verification commands |
| [`docs/runtime.md`](docs/runtime.md) | what the QuickJS/GPUI mod runtime does and does not allow |
| [`docs/architecture.md`](docs/architecture.md) | mod map, layout geometry, the rules that keep it coherent |
| [`docs/remote-files.md`](docs/remote-files.md) | the one write path, size caps, image decoding |
| [`docs/testing.md`](docs/testing.md) | test suites, the panel harness, the live smoke checklist |
| [`docs/release.md`](docs/release.md) | `sync.sh` app homes, `--dev` testing, and promoting a dev build |
