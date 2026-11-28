# Herdr ADE

An Agent Development Environment for Herdr: agents' terminals in the middle,
the checkout on the left, Git's index in a right drawer, and an editor that
saves to whichever machine a file lives on. Forked from [2code at
`3be336e1205`](https://github.com/AkaraChen/2code/tree/3be336e1205ccc15896153e769ad9d34c4f7cdf9),
with its own layout geometry, mod, keys, shared state, cache and project config
(`herdr-ade.json`). See [`mods/herdr-ade/NOTICE`](mods/herdr-ade/NOTICE) for
inherited attribution; confirm 2code's redistribution terms before publishing.
[`RECIPE.md`](RECIPE.md) is the user-facing page; `plans/` holds the plan.

## Development

From the checkout in WSL (Bash and Python 3):

```sh
./scripts/sync.sh --launch   # sync, then start the dev window
python3 -m unittest discover -s tests -v
node --test tests/*.test.mjs
find mods/herdr-ade -name '*.js' -print0 | xargs -0 -n1 node --check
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

## Images on another machine

Image previews work where the file is: this computer reads the bytes directly,
another machine sends them as base64 over one `exec` (`readBytes`), decoded in
JS because the mod runtime's `buffer` has no decoder. The cap is 5 MiB, under
Herdr's 8 MiB exec bound once base64 is undone. The working-tree side of a diff
preview comes from the same path; a historical image (`git show <rev>:<file>`)
is still read on this computer only, because piping binary through `exec`'s
text stdout is not safe.

## Git

`lib/scmStatus.js` reads both sides of every changed path (index `X`, working
tree `Y`, untracked, unmerged). `lib/scm.js` is the write side: stage one file or
all, unstage, `commitStaged` (no pathspec and no `add`, so it commits the index
and an empty index is an error rather than a commit of everything), index and
working-tree diffs, `aheadBehind`, fetch/pull/push, branches, and `sendToAgent`
(`hc send`) for review notes. Every path goes after `--`, so a filename is never
read as a revision or an option.

`lib/repoCache.js` is the one scan behind the top bar, the Explorer and the
Source Control panels: one in-flight `git status` and one `--numstat` per
checkout, 2.5 s while an agent is working, 10 s when none is, nothing while the
window is inactive, and a fresh look the moment the last working agent stops.
Panels keep their own render; they just stop spawning their own `git`.

## Window: rail, panel, drawer

The layout is the Orca shape: a 44 px **activity rail** and 250 px **Projects /
Worktrees** sidebar on the left (with a collapsible 260 px left panel for
Search and Agents, hidden by default), the workspace in the middle, and a 360 px
**right drawer** with a mode bar switching between **Files**, **Source Control**,
and **All Changes** (2code's combined-against-`HEAD` view with inline diff
preview).

The rail's top icons toggle Search and Agents on the left panel (with a blocked-
agent badge). The rail's bottom group toggles the left panel, opens the diff
dialog, opens the app's settings, and toggles the right drawer (with the changed
files badge).

Keys: `Ctrl+Shift+G` toggles the drawer (that was the diff dialog; it moved to
`Ctrl+Shift+D`, and `Ctrl+G` still opens it from a terminal). `Ctrl+Shift+A`
Agents, `Ctrl+Shift+F` Search, `Ctrl+Shift+O` split the editor beside its
terminal, `Ctrl+Shift+K` find file.

## Agents panel (`parts/agents.js`)

An Agents tab lists every agent Herdr knows, grouped the way triage works:
**Needs you** (blocked), **Working**, **Done** (finished while you were away),
then **Idle**, with the blocked count in the header. A row focuses its agent;
the side buttons peek at it without leaving the tab, pin or unpin it, and
interrupt a working or blocked one (`hc interrupt`, the same stop key a person
would press). The panel hands its own order to `setAgentOrder`, so `Alt+Up` /
`Alt+Down` walk the list exactly as shown. `Ctrl+Shift+A` brings the tab forward.

`lib/agents.js` holds the pure parts: `groupAgents` (unknown statuses count as
idle, agents without an address never appear), `agentOrder`, and `pickAgent`,
which the review dialog uses to decide who receives comments.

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

The right drawer switches between **Files**, **Source Control** (`scm`, this
panel), and **All Changes** (`changes`, 2code's panel, which keeps its inline
diff preview and the combined-against-`HEAD` view).

- Sections in Git's order: Merge Conflicts, Staged Changes, Changes (working tree
  plus untracked, marked `U`). Rows open the file; the ⌗ button opens the big diff
  dialog at that file; staged rows offer unstage, working-tree rows offer stage
  and discard (a second click arms it), conflict rows offer neither.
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
  pane). Files, Search, Source Control and terminal links all use it.
- One scan: `lib/repoCache.js` owns `git status` and `--numstat`, at the agent-aware
  pace. A new panel asks it instead of spawning git.
- `Commit` is staged-only; stage-all stays an explicit button.
- Shortcuts: `Ctrl+Shift+G` is the drawer, `Ctrl+Shift+D` the diff; `Ctrl+G` is the
  diff in a terminal and go-to-line in the editor, which is why the dialog also has
  its own key. Leave the terminals' reserved keys alone.
- A panel's key or palette entry shows that panel's tab first (`main.js`
  `TAB_COMMANDS`), because a part that is not on screen never receives
  `nextCommand()`.
- The reviewer lane: one commit per phase, tests and `herdr-app check` before the
  commit, then an independent review of the diff.
