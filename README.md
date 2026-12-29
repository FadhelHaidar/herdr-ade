# Herdr ADE

An IDE layout for [Herdr](https://herdr.app).
You keep the same spaces, terminals and agents, and gain a file tree, source control, project search, an editor and diffs — on your machine and on every machine you reach over SSH.

![The Herdr ADE window](preview.png)

## Why not stock Herdr

Stock Herdr ships a Files panel, a Changes panel and an agents sidebar.
ADE keeps everything Herdr does and turns those panels into a working IDE.

| Stock Herdr | Herdr ADE |
|---|---|
| Changes panel | **Source Control**: stage, unstage, discard, staged-only commit, stashes, commit graph, fetch/pull/push |
| Files panel | **Files** tree with multi-select, drag and drop, new/rename/duplicate/delete, full keyboard navigation |
| — | **Search & Replace** across the project (`rg`, falling back to `git grep`) with a live replace preview |
| — | **Diff tab** in the main panel: changed-file list and commit box, unified or split, per-hunk stage/unstage/discard, viewed marks, history, review comments |
| Herdr's editor | **Editor tabs** with split view, Markdown/Mermaid/SVG preview, an image viewer, auto-save and recovery drafts |
| — | **Finder** with a live preview and `path:line` jumps; `Ctrl+Click` file links in terminal output |
| Agents sidebar | Agents nested under their project and worktree, with elapsed state, hover cards (notes, live ports) and a jump to the first one that needs you |
| Tab bar | Pill tabs with drag-to-reorder, dirty dots, unsaved-close prompts and run actions |
| Pane header with folder and branch | Pane header with program icon, agent status and split/zoom/close controls |
| No status row | Status bar with branch, live ports and machine |
| — | Worktree and project dialogs, worktree notes, open in VS Code or Zed |
| — | Four bundled themes |

Everything in the right-hand column works the same on a local space, WSL or an SSH host.

![Source Control drawer with the commit graph](docs/images/source-control.png)

## What makes it worth switching

- **Every machine is a first-class space.** Browse, edit, save, search, diff, preview images and copy/paste files on WSL, SSH hosts and cloud VMs (via Windows↔WSL UNC paths and OpenSSH `scp`). A save is atomic and checked against a hash of what you loaded, so an agent's edit becomes a conflict prompt, never silent data loss.
- **Review what your agents did.** Select lines in a diff, write a comment, and send it to a running agent (or copy it to the clipboard when none is running).
- **One file, one tab.** The tree, search hits, Source Control rows and terminal links all open the same editor tab instead of a second copy.
- **English or Simplified Chinese** for the IDE panels, picked from your locale.

![Diff tab with hunk actions and review comments](docs/images/diff.png)

## A closer look

**Files.** Right-click for new, rename, duplicate, copy, cut, paste, copy path and delete. `Ctrl/Cmd+C`, `X` and `V` work inside the tree (including across spaces and machines, auto-renaming collisions as `name copy.ext`). `Ctrl/Cmd+Click` and `Shift+Click` select rows, dragging rows onto a folder moves them, and dropping files from your file manager copies them in.

![Files tree with the row menu](docs/images/files.png)

**Editor.** Every file is a tab with its language highlighted. Markdown, Mermaid and SVG open with `Edit | Split | Preview`; images get zoom, a backdrop switch and a before/after diff.

![Editor on a modified file beside the Source Control drawer](docs/images/editor.png)

**Search.** Hits are grouped by file. Opening Replace switches to literal matching and previews every replacement inline before you apply it; unsaved tabs are skipped.

![Project Search with live replace preview](docs/images/search.png)

**Finder.** Type part of a path and pick from the list beside a live preview. `path:line:col` jumps to that spot, and an empty query lists recent files.

![Finder with live side-by-side preview](docs/images/finder.png)

## Install

Requires **Herdr Desktop**, **Python 3.8+** and **`git`**.
Optional: `rg` for faster search, `gh` for PR and issue lookup in the worktree dialogs.

```sh
# macOS / Linux / WSL (use `python scripts/sync.py` on native Windows)
./scripts/sync.sh                  # install into ~/.config/herdr-app
python3 scripts/sync.py --uninstall
```

Then press `Ctrl+Shift+L` and select `herdr-ade`.
`Ctrl+Alt+Shift+Escape` takes you back to the `main` layout.

## Shortcuts

| Key (macOS in brackets) | Action |
|---|---|
| `Ctrl+Shift+B` (`Cmd+Shift+B`) | Show or hide the right panel |
| `Ctrl+Alt+B` (`Cmd+B`) | Show or hide the sidebar |
| `Ctrl+Shift+E` / `G` / `F` | Open Files / Source Control / Search |
| `Ctrl+Shift+K` (`Cmd+K`) | Finder |
| `Ctrl+Shift+D` | Diff tab: every changed file, with the commit box |
| `Ctrl+S` (`Cmd+S`) | Save |
| `Ctrl+F` / `Ctrl+G` | Find in file / go to line (either key closes the bar) |
| `Ctrl+Shift+O` | Split the current file |
| `Ctrl+Shift+T` (`Cmd+T`) | New terminal |
| `Alt+[` / `Alt+]` | Previous / next tab |
| `Ctrl+Alt+Up` / `Down` | Previous / next agent |

Every binding lives in `keys.json`.

## Good to know

- **No LSP.** Code is highlighted and folded, with find, go-to-line and comment toggle, but no completion or go-to-definition.
- **No PR or issue status in the window.** Branch and ahead/behind are shown; GitHub data appears only in the worktree and project dialogs.
- **Language.** The IDE panels follow your locale (English or Simplified Chinese); the window chrome is English.

## Credits and license

MIT © 2026 Fadhel Haidar.
ADE builds on Herdr's shipped mods, the [Orca shell](https://github.com/VladTemp27/herdr-orca), [2code](https://github.com/AkaraChen/2code), [munza/herdr-mods](https://github.com/munza/herdr-mods), [herdr-t3](https://github.com/JinJieBeWater/herdr-t3), Lucide and Material icons.
Files derived from those projects keep their own licenses: [`NOTICE`](NOTICE) and [`mods/herdr-ade/NOTICE`](mods/herdr-ade/NOTICE) name each upstream, with license texts in [`licenses/`](licenses).

To build, test or change a mod, read [`docs/`](docs/index.md); [`AGENTS.md`](AGENTS.md) holds the rules for coding agents.
