# Herdr ADE

An Agent Development Environment for Herdr: **Orca's UI shell** (forked from
[VladTemp27/herdr-orca](https://github.com/VladTemp27/herdr-orca), Apache-2.0)
combined with an IDE right panel (**Files**, **Source Control**, **Project
Search**), **main-panel Git diff & agent review**, terminal `Ctrl+Click` file
links, and an editor that saves to whichever machine a file lives on. IDE parts
originated from [2code at `3be336e1205`](https://github.com/AkaraChen/2code/tree/3be336e1205ccc15896153e769ad9d34c4f7cdf9).
See [`NOTICE`](NOTICE) and [`mods/herdr-ade/NOTICE`](mods/herdr-ade/NOTICE) for
attribution. [`RECIPE.md`](RECIPE.md) is the user-facing page; `plans/` holds
planning notes.

## Development

From the checkout in WSL (Bash and Python 3):

```sh
./scripts/sync.sh --launch   # sync all mods, then start the dev window
python3 -m unittest discover -s tests -v
node --test tests/*.test.mjs
find mods -name '*.js' -print0 | xargs -0 -n1 node --check
```

The dev window is a second app home (`.config/herdr-app-dev`): its own layouts,
keys, mods, shared state and window size. The primary config is untouched, so
the two never collide. `--launch` starts it with `HERDR_APP_HOME` set (on WSL it
adds `WSLENV=HERDR_APP_HOME`, the only way a Win32 child sees that variable) and
prints the launched executable, app home, and switch shortcut; without it,
`sync.sh` prints the PowerShell to run by hand. `--launch` cannot be combined
with `--main`.
Set `HERDR_APP_EXE` when the app is not on `PATH`. Switch the dev window with
`Ctrl+Shift+L` → `herdr-ade`.

What is *not* separate: herdr-core. Both windows attach to the same core, so
they show the same spaces and terminals (`HERDR_APP_HOME` picks a window's
config, not its core; the app doesn't read `HC_SOCKET`). Test edits in a
throwaway space (`Ctrl+Shift+N`) over a throwaway repo; your daily spaces and
layout stay as they are.

`sync.sh` defaults to the Windows user's `.config/herdr-app-dev` when it can find the Windows profile, or `~/.config/herdr-app-dev` on native Linux/macOS. On WSL it uses `USERPROFILE` or the standard Windows Herdr installation on `PATH`; set `HERDR_APP_HOME` to an explicit detached path if neither is available. It copies only ADE assets and adds missing `layout:herdr-ade` and `mod:herdr-ade` bindings, backing up existing keys before changing them. It doesn't copy recovery data or prune the target. `--main` ignores `HERDR_APP_HOME` and targets the existing primary config; don't use it during development.

Run the check and launch commands printed by `sync.sh` in **Windows PowerShell**. Once the dev window opens, use the same shell and app home:

```powershell
& $app status
& $app do layout.switch --name herdr-ade
Get-ChildItem $env:HERDR_APP_HOME -Filter '*.error' -Recurse
```

Use a throwaway Herdr space and Git repo: a detached app home isolates UI configuration, not the core's live spaces or terminals. Verify the layout and Files / Changes panels load, a WSL file opens, edits and saves with `Ctrl+S`, and re-syncing a small edit reloads the dev window without errors. In a Windows-local space, check the three window controls, create and rename a throwaway file with spaces and an apostrophe, and open a changed image in the editor and diff. In a WSL terminal, Ctrl-click an existing `./path/to/file:12:3` link and verify it jumps to the right spot both when the file is closed and when its tab is already open. The Node tests run POSIX fixtures and mock the Herdr host API; passing them does not replace the live smoke test.

For JS editor type hints, copy `herdr.d.ts` and `gpui-kit.d.ts` from your installed app home into `mods/herdr-ade/`. These version-specific declarations are ignored by Git and sync.

## Files on another machine

`lib/remoteFs.js` is the one save path. This computer uses Herdr's
`writeTextFile`, which is already atomic and rejects a stale snapshot. Another
machine (a WSL or SSH space) has no such call, so one `exec` runs a POSIX shell
script there: it checks the SHA-256 of the text the editor loaded, writes the new
text to a temp file in the target's directory, and renames it over the file, so a
save lands whole or not at all. A file an agent changed in the meantime is
reported as a conflict instead of being overwritten (`Overwrite` in the banner
re-reads first). The target keeps its mode, so `chmod +x` survives a save.

- The path and the expected hash are argv, and the text travels as base64 in
  more argv. Quotes, newlines, `$`, globs and non-ASCII names never reach the
  shell's parser, and CRLF/BOM bytes survive byte for byte.
- Saves stop at 512 KiB (`MAX_REMOTE_BYTES`): Linux caps one argv string at
  128 KiB and argv + env near 2 MiB, so base64 goes in 60 KiB chunks and larger
  files report a size error instead of being truncated.
- Atomic rename is "whole or nothing", not a compare-and-swap against a writer
  that ignores the hash. Two saves in the same millisecond could interleave; the
  hash check closes the window the editor cares about (an agent rewriting the
  same file).

The mod runtime's `buffer` module is a stub (`Buffer.from(x, "utf8").toString("base64")`
returns `""`) and `createHash().update()` ignores byte arrays, so `remoteFs.js`
encodes UTF-8 and base64 itself and hashes through a string. Both were checked
inside the real runtime with `herdr-app check`, byte for byte against Node.

## Visual & image previews (local and remote)

The editor previews raster and vector formats (`png`, `jpg`/`jpeg`, `gif`,
`webp`, `svg`, `bmp`, `ico`, `avif`, `tif`/`tiff`) wherever the file lives:
this computer reads bytes directly, another machine (WSL/SSH) sends them as
base64 over one `exec` (`readBytes`), decoded and validated in JS because the
mod runtime's `buffer` has no decoder (capped at 5 MiB).

- `lib/images.js` parses natural dimensions for PNG, JPEG, GIF, WebP
  (`VP8`/`VP8L`/`VP8X`), BMP, ICO, and SVG (`width`/`height` or `viewBox`), so
  images keep their true aspect ratio.
- The viewer offers **Zoom** (`−` / `Fit` ↔ `100%` / `+`, 25%–400%), a
  **Backdrop** toggle (`Canvas` | `Dark` | `Light`) for transparent assets and
  icons, format/dimension/size metadata, and cache-busted reload.
- `.svg` files support **`Edit | Split | Preview`** (defaulting to Preview)
  with live visual updates as you edit XML source.
- Before/after image diffs work on both local and remote/WSL repositories
  (`git cat-file blob | base64` on remote machines).

## Git

`lib/scmStatus.js` reads both sides of every changed path (index `X`, working
tree `Y`, untracked, unmerged). `lib/scm.js` is the write side: stage one file or
all, unstage, `commitStaged` (no pathspec and no `add`, so it commits the index
and an empty index is an error rather than a commit of everything), index and
working-tree diffs, `aheadBehind`, fetch/pull/push, branches (with `--` and
leading-dash guards), and `sendToAgent` (`hc send`) for review notes. Every path
goes after `--`, so a filename is never read as a revision or an option.

`lib/repoCache.js` is the one scan behind the Explorer, Source Control, and Diff
views: one in-flight `git status` and one `--numstat` per checkout, 2.5 s while
an agent is working, 10 s when none is, nothing while the window is inactive,
and a fresh look the moment the last working agent stops.

## Window: Orca shell + ADE right panel

The layout uses Orca's 3-column geometry (`layouts/herdr-ade.json`), combining
13 lean mods adapted from `VladTemp27/herdr-orca` with the multi-part
`herdr-ade` mod:

- **Left sidebar (268 px, `better-sidebar` + `workspace-chrome`):** machines,
  folders, projects with nested worktrees and inline agents/sub-agents, hover
  cards with PR/issue/live-port details, worktree notes, and a collapsible
  Agents panel (`Ctrl+Shift+A`).
- **Center workspace:** 42 px pill tab bar (`my-tabs` with Windows controls,
  editor dirty dots, diff-tab icon, and unsaved-close confirmation) + run
  actions (`t3-actions`) + right-panel toggle; framed terminal/editor/diff panes
  with `my-pane` headers; 28 px bottom status bar (`my-status` + `live-ports`).
- **Right panel (368 px, hideable with `Ctrl+Shift+G` / `Ctrl+Shift+B`):**
  `DrawerTabs` switching between **Files**, **Source Control**, and **Search**.
  Clicking a changed file in Source Control opens its full Unified/Split diff
  (with review comments → `hc send`, History, and Open File) in a reusable
  **Diff** tab in the **main panel**.
- **Command host (`ade-host`, 0 px):** always-mounted `Host` part in `main.js`
  that detects locale, prunes closed editor/diff tabs, and dispatches global
  `herdr-ade.*` commands even when the right panel is hidden.

Keys: `Ctrl+Shift+T` new terminal, `Ctrl+Shift+G` / `Ctrl+Shift+B` toggle the
right panel, `Ctrl+Shift+D` opens the main-panel Diff view, `Ctrl+Shift+A`
toggles Agents, `Ctrl+Shift+F` Search, `Ctrl+Shift+O` splits the editor beside
its terminal, `Ctrl+Shift+K` finds a file (`Cmd` equivalents on macOS).

## Agents & review handoff

Orca's `better-sidebar` displays live agents and sub-agents nested directly
under each project/worktree (plus a toggleable Agents view via `Ctrl+Shift+A`).
`lib/agents.js` holds pure agent grouping/selection helpers (`groupAgents`,
`agentOrder`, `pickAgent`), which `parts/review.js` uses to pick the target
running agent when sending diff review comments via `hc send`.

## Project search (`parts/search.js`)

A Search tab next to Files and Source Control. Typing waits 250 ms, then
`rg --vimgrep --smart-case` searches the checkout; when rg is missing (a rejected
exec) or refuses (exit 2), `git grep -n -I` answers instead, and the header shows
which tool did. Hits are grouped by file; a click opens that file in the editor at
that line through the same `openFile` the Files tree and terminal links use. The
box stops at 300 hits and says so. `Ctrl+Shift+F` brings the tab forward and
focuses the field.

`lib/search.js` holds the parsing (paths stay literal, so a path with colons still
parses; `git grep` has no column) and the tool choice; `tests/search.test.mjs`
covers both parsers and the fallback against a real checkout.

## Source Control panel (`parts/scm.js`)

The right panel switches between **Files**, **Source Control** (`scm`), and
**Search** (`search`).

- Sections in Git's order: Merge Conflicts, Staged Changes, Changes (working tree
  plus untracked, marked `U`), with Material file icons and header `+add -del`
  stats. Clicking a row opens the full Unified/Split diff (staged vs. working
  tree) in a reusable **Diff** tab in the main panel; the file button opens the
  file in the editor, the expand button opens the diff dialog; staged rows offer
  unstage, working-tree rows offer stage and discard (a second click arms it),
  conflict rows offer neither.
- The commit box commits **what is staged**: no summary means no commit, and
  `Commit & Push` pushes after it. `Amend` rewrites the last commit instead of
  adding one. `Stage all` / `Unstage all` sit in the group headers.
- The sync row shows the upstream and `↓behind ↑ahead` with Fetch, Pull and Push.
  A diverged branch makes a plain `git pull` refuse (Git's own rule) and the
  message appears under the box — resolve it in a terminal.
- `discardWorktree` throws away working-tree changes only: an untracked file is
  deleted, a tracked one goes back to the index, so anything staged stays staged.

`tests/panelHarness.mjs` renders a panel against a stand-in `gpui-kit` and Herdr
host, and hands back the element tree. `tests/scmPanel.test.mjs` and
`tests/searchPanel.test.mjs` use it to assert shape (four siblings under the root,
the summary inside the commit box, one row per side, hits under their file
header). It exists because a builder chain can lose a closing paren, still parse,
and quietly nest one block inside another — which is what happened once.

Editor keys: `Ctrl+S` saves, `Ctrl+F` finds in the file (Enter next, `Shift+Enter`
previous), `Ctrl+G` goes to `line` or `line:column`. Soft wrap and auto-save are
toolbar toggles kept in `localStorage`; auto-save ships off and stops itself after
a failed save.

## Rules that keep it coherent

- One write path: `lib/remoteFs.js` saves here and on every other machine. Don't
  add a second one; it is what keeps conflicts, Unicode, paths and the size limit
  honest. Auto-Save ships off.
- One editor-open entry point: `openFile`/`openEditor` (with `openInSplit` for a
  pane and `openDiffTab` for main-panel diffs). Files, Search, Source Control
  and terminal links all use it.
- One scan: `lib/repoCache.js` owns `git status` and `--numstat`, at the agent-aware
  pace. A new panel asks it instead of spawning git.
- `Commit` is staged-only; stage-all stays an explicit button.
- Shortcuts: `Ctrl+Shift+G` / `Ctrl+Shift+B` toggle the right panel,
  `Ctrl+Shift+D` opens the main-panel diff, `Ctrl+Shift+T` opens a new terminal;
  in the editor `Ctrl+G` is go-to-line. Leave the terminals' reserved keys alone.
- Always-mounted command host: the 0 px `ade-host` block (`Host` in `main.js`)
  handles global `herdr-ade.*` commands even while the right panel is hidden,
  and `TAB_COMMANDS` shows the right panel's tab before handing off focus.
- See [`AGENTS.md`](AGENTS.md) for development rules, runtime constraints, and
  verification commands.
