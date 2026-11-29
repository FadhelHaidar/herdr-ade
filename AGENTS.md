# AGENTS.md — Working on Herdr ADE

Guidance for AI coding agents and contributors modifying this repository.

## What this repo is

**Herdr ADE** (`herdr-ade`) is a Herdr Desktop layout and mod suite combining:
- **Orca UI shell** (13 lean mods adapted from `VladTemp27/herdr-orca`, Apache-2.0):
  `better-sidebar`, `my-tabs`, `my-pane`, `my-status`, `my-menu`, `my-new-menu`,
  `my-worktree`, `t3-actions`, `live-ports`, `new-project`, `new-worktree`,
  `project-settings`, `open-vscode`.
- **IDE mod (`mods/herdr-ade/`)**: single multi-part ES module (`props.part`)
  providing the right panel (`drawerTabs`, `files`, `scm`, `search`),
  remote-writable code/Markdown/SVG/image tabs (`editor`), main-panel Git diff
  & agent review (`diff`, `review`), quick file finder (`finder`), file CRUD
  menus (`fileMenu`), terminal `Ctrl+Click` link handler (`link.js`), and a
  0 px always-mounted command host (`host`).
- **Layout, keys, themes, sync**: `layouts/herdr-ade.json`, `keys.json`,
  `themes/herdr-ade-*.json`, `scripts/sync.sh`.

## Runtime & Platform Constraints

Herdr runs mods inside **embedded QuickJS (plain ES Modules, zero build step)**
rendered via Rust/GPUI — **not** Electron, DOM, or Node.js.

1. **No DOM, no `setTimeout`, no cross-mod JS imports:**
   - Use `cx.timer.after(...)`, `cx.timer.every(...)`, and `cx.spawn(...)`.
   - Mods cannot `import` from sibling mod folders; communicate across mods only
     via `shared()` / `setShared()`, `run(...)`, and `openOverlay(...)`.
2. **QuickJS `buffer` & `crypto` quirks:**
   - `Buffer.from(x, "utf8").toString("base64")` is a stub returning `""`, and
     `createHash().update()` ignores byte arrays (strings only).
   - Keep UTF-8 / base64 encoding & decoding in `mods/herdr-ade/lib/remoteFs.js`
     (validated length % 4 and trailing `={0,2}` padding).
3. **`checking()` guard on `nextCommand()` loops:**
   - `herdr-app check` loads a mod once and flags stranded async tasks. Guard
     infinite `nextCommand()` loops with `if (cx.spawn && !checking())`.
4. **Hidden parts receive no `nextCommand()`:**
   - `layouts/herdr-ade.json` keeps a 0 px `ade-host` block (`part: "host"`)
     mounted at all times so global `herdr-ade.*` commands (`newTerminal`,
     `focusSidebar`, `find`, `diff`, `search`, `agents`) work even when the
     right panel (`panel`) is hidden.
   - Panel-owned commands (`TAB_COMMANDS` in `main.js`) show `panel`, select
     the child in `panel-body`, and pass `{ name, nonce }` via
     `shared("herdr-ade.command")`.
5. **Windows Host ↔ WSL2 / SSH Spaces:**
   - The UI often runs as `herdr-app.exe` on Windows while spaces live on
     `machine: "wsl"` or SSH hosts.
   - Never assume `pbcopy`, `osascript`, `sysctl`, or `sh` locally on Windows.
     Use `cx.write_to_clipboard(...)` for clipboard, `lib/powershell.js` for
     local Windows ops, and POSIX `sh` with positional argv (`"$1"`) on remote
     machines (`{ on }`).
   - **PowerShell curly quotes:** `lib/powershell.js` intentionally doubles
     ASCII `'` **and** typographic `‘’‚‛` inside single-quoted PowerShell
     literals because PowerShell parses typographic quotes as string delimiters.
     Do **not** "simplify" it to `'` only (verified against real `powershell.exe`
     in `plans/review-results.md`).
6. **GPUI `image()` vs `svg()`:**
   - `image(path)` renders full-color PNG, JPEG, GIF, WebP, SVG, BMP, ICO, AVIF,
     and TIFF assets preserving original colors.
   - `svg(path)` renders monochrome UI icons tinted by `text_color(...)`.

## Architectural Rules That Keep It Coherent

- **One write path (`lib/remoteFs.js`):** Local uses `writeTextFile`; remote
  (WSL/SSH) runs an atomic SHA-256-checked base64 shell script (capped at
  `MAX_REMOTE_BYTES = 512 KiB` in 60 KiB argv chunks). Never add a second write
  path. Auto-save ships off by default.
- **One editor/diff-open entry point (`lib/editor.js`):** Use `openFile` /
  `openEditor` (tabs), `openInSplit` (beside terminal), and `openDiffTab`
  (reusable main-panel Diff tab per space). Keep `herdr-ade.editorJump` keyed
  per file so rapid link clicks do not clobber each other.
- **One shared Git scan (`lib/repoCache.js`):** Panels read `readStatus`,
  `readDiffStat`, or `readChangesCached` instead of spawning their own `git`.
  Call `invalidate(root, on)` after any Git mutation.
- **Staged-only Commit & `--` safety (`lib/scm.js`):** `commitStaged` commits
  only the index; stage-all stays explicit. Pass `--` before paths and reject
  leading-`-` branch/base names in `createBranch`/`deleteBranch`.
- **Main-panel Diff, clean right panel:** Clicking a changed file in Source
  Control opens/reuses the full Diff tab in the center main panel rather than
  squeezing an inline diff into the right panel.
- **Locale parity (`lib/i18n.js`):** Every key must exist in both `en` and `zh`
  with identical `{placeholder}` names and zero duplicate keys (enforced by
  `tests/i18n.test.mjs`).

## Dev Sync & Testing

Always develop in this repo and sync to a **detached** app home during dev:

```sh
./scripts/sync.sh            # sync all mods, layout, themes, keys -> herdr-app-dev
./scripts/sync.sh --launch   # sync and launch detached dev window (never with --main)
./scripts/sync.sh --main     # promote verified build to primary herdr-app config
```

Run the full verification suite before every commit:

```sh
python3 -m unittest discover -s tests -v
node --test tests/*.test.mjs
find mods -name '*.js' -print0 | xargs -0 -n1 node --check
python3 -c 'import json, glob; [json.load(open(f)) for f in glob.glob("**/*.json", recursive=True)]'
```

- `tests/panelHarness.mjs` renders GPUI panel trees headless to catch broken
  builder chains and verify button IDs/handlers.
- Keep `NOTICE` and `mods/herdr-ade/NOTICE` accurate whenever adding or
  removing third-party or derived files.
