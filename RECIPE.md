# Using Herdr ADE

An Agent Development Environment for [Herdr](https://herdr.app): one window with
your agents' terminals in the middle, the checkout on the left, Git's index on the
right, and an editor that writes to whichever machine the file lives on.

## Install

From this checkout:

```sh
./scripts/sync.sh            # into ~/.config/herdr-app-dev (a second window)
./scripts/sync.sh --main     # into your daily ~/.config/herdr-app
```

`sync.sh` copies `layouts/herdr-ade.json`, `themes/herdr-ade-*.json` and
`mods/herdr-ade/`, and adds the `layout:herdr-ade` / `mod:herdr-ade` bindings to
`keys.json` (backing it up first). Windows: launch with `HERDR_APP_HOME` set to
the same folder; from WSL add `WSLENV=HERDR_APP_HOME` or the child process won't
see it. Then switch with `Ctrl+Shift+L` → `herdr-ade`.

`herdr-app check <app home>/mods/herdr-ade` reports what a bad edit broke before
the window is restarted; `Ctrl+Alt+Shift+Escape` always brings back the `main`
layout and sets a broken `keys.json` aside.

## The window

| Where | What |
|---|---|
| Left sidebar (268 px) | Orca `better-sidebar`: machines, folders, projects with nested worktrees, inline agents & sub-agents, hover cards (PR/issue/ports), worktree notes, and footer (`Ctrl+Shift+A` toggles Agents panel). |
| Center workspace | Pill tab bar (`my-tabs`) + run button (`t3-actions`) + right-panel toggle; framed terminal, editable file, and main-panel Diff tabs (`my-pane` headers); 28 px bottom status bar (`my-status` + `live-ports`). |
| Right panel (368 px) | Mode bar switching between **Files**, **Source Control** (Merge Conflicts, Staged Changes, Changes, `+add -del` stats, staged-only commit box, branch sync; clicking a file opens its diff in the main panel), and **Search** (`rg` / `git grep`). `Ctrl+Shift+G` or `Ctrl+Shift+B` toggles it. |

## Keys

| Key | Does |
|---|---|
| `Ctrl+S` | save (any machine; a stale file is a conflict, not a clobber) |
| `Ctrl+F` / `Ctrl+G` | find in the file (Enter next, `Shift+Enter` previous) / go to `line[:column]` |
| `Ctrl+Shift+O` | split the current file beside its terminal |
| `Ctrl+Shift+K` | find file |
| `Ctrl+Shift+F` | project search |
| `Ctrl+Shift+A` | agents |
| `Ctrl+Shift+G` | right drawer (Source Control) |
| `Ctrl+Shift+D` | diff dialog (select lines → review comments → send to an agent) |
| `Ctrl+Shift+L` | switch layout |

In a terminal `Ctrl+G` also opens the diff dialog; in the editor the same key goes
to a line, so the dialog has its own `Ctrl+Shift+D`.

macOS uses `Cmd` where `Ctrl` is written.

## What it does on other machines

A space can live on WSL, an SSH box, or a cloud VM. Files there are read with
Herdr's own calls and written with one `exec`'d shell script: it checks the SHA-256
of the text the editor loaded, writes a temp file beside the target and renames it,
so a save lands whole or not at all, and an agent's edit becomes a conflict. Paths
and text travel as argv and base64, so quotes, newlines and non-ASCII names never
reach the shell parser. Saves stop at 512 KiB (argv limits); image previews at
5 MiB.

## Reviews

`plans/review-results.md` holds the per-commit review of this work: what each
reviewer said, which findings were acted on, and which claim was refuted with
evidence. The diffs they read are regenerated with:

```sh
for h in $(git rev-list --reverse HEAD); do git show --stat --patch "$h" > "plans/reviews/${h:0:7}.patch"; done
```

## Limits worth knowing

- No LSP: Herdr's editor highlights and folds, but has no completion or
  go-to-definition. Find in file, go to line, soft wrap, auto-save and the
  terminal-link jump are the ergonomics on offer.
- One scan per checkout: 2.5 s while an agent works, 10 s when none does, paused
  while the window is away.
- Visual previews support PNG, JPEG, GIF, WebP, SVG (with live `Edit | Split | Preview`),
  BMP, ICO, AVIF, and TIFF, including before/after image diffs on both local and
  remote/WSL machines (up to 5 MiB).
- Attribution for the Orca shell and IDE parts lives in `NOTICE` and
  `mods/herdr-ade/NOTICE`.
