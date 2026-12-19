# Herdr ADE

An Agent Development Environment for Herdr: the spaces sidebar and pill tab bar of the Orca shell around a real IDE. The right panel holds a file tree, a Source Control drawer with a commit graph and a staged-only commit box, and project search; the center pane opens files, Markdown previews, images and a full-width Git diff; the bottom bar carries the branch, the command-palette hint, a live-ports button and the machine.

![Herdr ADE](preview.png?v=2026-12-03)

## What you see

```
column root (titlebar: none, background: canvas)
├─ row body (divider 1 px, hover: accent)
│  ├─ column sidebar (268 px, background: chrome)
│  │  ├─ block brand (46 px, draggable) — herdr-ade `brand`: logo, picker, hide-sidebar toggle
│  │  └─ block spaces (weight 1) — machines, folders, spaces, agents, embedded footer
│  └─ column work
│     ├─ row tabs-row (42 px, background: chrome)
│     │  └─ block tabs — pill tab bar, +, Actions control, right-panel toggle, window controls
│     └─ row work-body (divider 1 px, hover: accent)
│        ├─ column main-frame → block main
│        └─ column panel (368 px fixed, min 220 in a narrow window)
│           └─ block drawer → tabs + active files | scm | search
└─ row status-row (28 px)
   └─ block status — commands, live-ports button, machine
└─ block ade-host (0 px) — always mounted, never seen
```

- Sidebar rows are 12 px with 11 px captions and 13 px folder names, popups 12-13 px, the status bar 12 px; the editor and terminal use the person's terminal font.
- The center pane is flush: no padding, no radius, no border; a 1 px `border`-coloured ring on focus matches every other outline, so focus never tints the editor. Inner gap 8.
- Sidebar and tab row sit on `chrome` (`#0a0a0a`); the panel and editor on `background`; overlays on `popover` (`#262626`).
- The panel is flush to the window edge; the 1 px `work-body` divider is the only line between the editor and the panel.
- Both lines that touch the center pane — the `body` divider on its left edge and the `work-body` one on its right — turn `accent` on hover, so neither edge is the odd one out.

## How it behaves

- **Agents**, inline under their space and in the sidebar footer: `working` is a spinner turning once per 900 ms in `working` (`#34d399`); `blocked` is a filled `!` chip on `blocked` (`#facc15`) with a "Needs you" line in the footer; `done` is a solid dot in `done` (`#22c55e`); idle is a hollow ring in `dim` (`#a1a1a1`). Sub-agents are indented under their parent, and each row ends in its elapsed time.
- **Sidebar clicks:** a space selects it; a worktree row expands; an agent row focuses its pane; a branch-line plug opens that space's ports; hovering a space for 450 ms opens a card with its note and live ports; right-clicking a space opens `ade-menu` (rename, note, project settings, worktree, remove). Drag a space to reorder it inside its machine.
- **Tabs:** click selects, the dot on a name means unsaved, `×` closes (an unsaved editor asks first), `+` opens `ade-new-menu` (terminal, agent, worktree, VS Code, Zed). Dragging a tab moves it in the bar.
- **Right panel:** the mode bar switches Files / Source Control / Search; squeezed under 250 px it keeps the three icons and drops the labels. A row's action glyphs (open, diff, stage, discard) do the same below 300 px: the file name and its folder path keep the width, and the actions show on the row under the pointer. A changed file opens the full Diff tab in the *center*, never inline in the 368 px panel. The commit box commits the index only; an empty index is an error. Stage-all is its own button.
- **Center:** a terminal, an editor tab, or a Diff tab (Unified / Split, History, and a review box that sends notes to an agent with `hc send`). The editor saves over the same writer on every machine, so a stale file is a reported conflict, not data loss.
- **Keys** (macOS uses Cmd for Ctrl): `Ctrl+S` save, `Ctrl+F` find in file, `Ctrl+G` go to `line[:column]` — but in a terminal `Ctrl+G` opens the diff dialog, `Ctrl+Shift+D` always does. `Ctrl+Shift+K` file finder, `Ctrl+Shift+F` project search, `Ctrl+Shift+G` / `Ctrl+Shift+B` toggle the right panel, `Ctrl+Shift+O` open the file beside its terminal, `Ctrl+Shift+T` new terminal, `Ctrl+Shift+L` layout switcher.
- **Terminal `Ctrl+Click`** on a `path:line` opens it in the editor; a URL opens in the browser.
- **The plug button** in the status row toggles a popup listing listening ports per space, each with open-in-browser and stop actions.

## Built from

One layout file, `layouts/herdr-ade.json`, a `column` root with `titlebar: none`, `background: canvas`, and `terminal_menu: ade-menu` (the right-click menu for panes).

Fourteen `ade-*` shell mods (derived from `VladTemp27/herdr-orca`, Apache-2.0, with all chrome icons bundled locally) draw the frame. Six blocks are in the layout: `ade-sidebar` (`spaces`, with the footer and the group/note/card popups behind `props.view`), `ade-tabs` (`tabs`, which also carries the right-panel toggle, the Actions control and the window buttons), `ade-pane` (each pane's `header` block), `ade-status` (`status`, with its live-ports button), and `herdr-ade` twice (`brand`, `drawer`); plus its 0 px `host`. Ten open on demand as popups and dialogs: `ade-menu`, `ade-new-menu`, `ade-worktree`, `ade-new-worktree`, `ade-new-project`, `ade-open-vscode`, `ade-open-zed`, `ade-project-settings`, `ade-actions`, and `ade-ports`.

`mods/herdr-ade/` is one multi-part ES module for the IDE, selected by `props.part`: `host` (0 px command dispatcher), `files`, `scm`, `search`, `editor`, `diff`, `review`, `finder`, `brand`, `fileMenu`, `filePrompt`, `fileDelete`, `unsaved`, `drawerTabs`. Its `link.js` is the terminal Ctrl+Click handler. The IDE parts come from 2code at `3be336e1205`; `NOTICE` and `mods/herdr-ade/NOTICE` name both upstreams.

- **Herdr API it uses:** `openOverlay`, `closeOverlay`, `run`, `nextCommand`, `shared` / `setShared`, `cx.spawn`, `cx.timer.every`, `watchFolder`, `exec`, `panes`, `spaces`, `machines`, `window`, `settings`, `notify`, `FocusHandle`, `InputState`, `EditorState`, `TextView`. Mods never import each other; state crosses on `shared()` keys, such as `herdr-ade.command`, `herdr-ade.editors`, `ade.ports`, `ade.space-order`.
- **Herdr's own dialogs it calls by name** (they ship with Herdr, not this repo): `picker` for the brand strip's search button, `confirm` for destructive dialogs, `machine-add` for "Add machine". All chrome icons are bundled inside this repo (`mods/herdr-ade/icons/` and each `ade-*` folder).
- **Programs:** `git` (`status`, `diff --numstat`, `log` for the graph, commit/branch/sync), `rg` with `git grep` as the fallback, `hc send` for review notes, `sh` (POSIX, positional argv, base64 for bytes) for every remote read and write, PowerShell for local Windows operations.
- **Art:** Lucide icons (ISC) in `mods/herdr-ade/icons/`, Material Icon Theme (MIT) file-type icons in `icons/files/`, Herdr's own chrome glyphs; four themes, `themes/herdr-ade-dark.json`, `herdr-ade-light.json`, `herdr-ade-modern-dark.json` and `herdr-ade-modern-light.json`, applied with `app.theme`.

## Watch out

- **Only four of the fourteen `ade-*` shell mods are drawn at rest.** Editing `ade-menu`, `ade-new-worktree` or `ade-open-vscode` shows nothing until you actually open it. That is the first thing a fresh build gets wrong.
- **All UI chrome icons are bundled locally** in `mods/herdr-ade/icons/` (plus each `ade-*` mod's own icons). Do not reintroduce `mods/workspace-chrome/` or `mods/pane/` paths.
- **No DOM, no `setTimeout`, no cross-mod import.** Use `cx.timer.*`, `cx.spawn`, and `shared()` / `setShared()`. Timer loops that read `nextCommand()` need the `if (cx.spawn && !checking())` guard, or `herdr-app check` reports a stranded task.
- **QuickJS `buffer` and `crypto` are stubs.** `Buffer.from(x, "utf8").toString("base64")` returns `""`, and `createHash().update()` ignores byte arrays. Every UTF-8 and base64 conversion lives in `mods/herdr-ade/lib/remoteFs.js`.
- **A hidden part gets no `nextCommand()`.** The 0 px `ade-host` is always mounted for that reason, and panel commands go through `shared("herdr-ade.command")` with `{ name, nonce }`.
- **Never assume a local POSIX shell** while the UI may run on Windows: clipboard through `cx.write_to_clipboard`, local Windows work through `lib/powershell.js`, remote work through POSIX `sh`. Do not "simplify" the curly quotes in `powershell.js`: PowerShell parses typographic quotes as delimiters.
- **One write path, one scan, one editor entry point.** `lib/remoteFs.js`, `lib/repoCache.js`, `lib/editor.js`. A second path is how Unicode, argv limits and conflict detection drift apart.
- **Locale parity:** every string exists in `en` and `zh` with identical `{placeholder}` names. `tests/i18n.test.mjs` fails otherwise.
- **`lib/fileIcons.js` is generated** by a script that is not in this repo. Edit its map by hand only when needed, and say so in the commit.
- **`preview.png` is also the layout switcher picture** (`"preview"` in the layout file), so keep the name.
- Nothing here needs an account and nothing reaches the network except the URLs the person opens and `gh`, which the worktree dialog runs with your own login.

## Done when

```sh
python3 -m unittest discover -s tests -v      # sync script and its file list
node --test tests/*.test.mjs                  # panels, panels of panels, i18n, git writes
find mods -name '*.js' -print0 | xargs -0 -n1 node --check
python3 -c 'import json, glob; [json.load(open(f)) for f in glob.glob("**/*.json", recursive=True)]'
herdr-app check "$HOME/.config/herdr-app/mods/herdr-ade"
```

Then, in the running app, these still work: `python3 scripts/sync.py --check` installs cleanly without touching `keys.json` beyond its two entries; `Ctrl+Shift+L` shows `herdr-ade`; the File tree lists a project; a changed file opens the Diff tab in the center; the commit box commits the index and refuses an empty one; `Ctrl+Shift+K` finds a file by typing three letters; `Ctrl+Click` on a path in the terminal opens that file at its line; the plug button opens and closes the ports popup.
