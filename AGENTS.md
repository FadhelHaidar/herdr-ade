# AGENTS.md — Working on Herdr ADE

**Herdr ADE** is a Herdr Desktop layout and mod suite: 13 lean Orca mods (adapted
from `VladTemp27/herdr-orca`, Apache-2.0) plus **`mods/herdr-ade/`**, one
multi-part ES module that provides the IDE (right panel `files`/`scm`/`search`,
editor, main-panel `diff`, `review`, `finder`, `fileMenu`, `link.js`, and the 0 px
`host`).

Two things about the mod set that bite:

- Only 4 of the 13 shell mods are drawn by the layout (`better-sidebar`, `my-tabs`,
  `my-pane`, `my-status`, plus the IDE's own `brand` and `drawer` blocks); the other 9
  (`t3-actions`, `live-ports`, `my-menu`, `my-new-menu`, `my-worktree`, `new-project`,
  `new-worktree`, `open-vscode`, `project-settings`) open as overlays or popups, and so
  does `open-zed`, a copy of `open-vscode` for Zed. A change there
  shows up only when you trigger it — see the tables in
  [`docs/architecture.md`](docs/architecture.md).
- The shell mods load their icons from **`mods/workspace-chrome/`**, which is a
  stock Herdr mod and is not in this repo. Do not "fix" those paths or copy the
  icons in; the IDE mod's own icons live in `mods/herdr-ade/icons/`.

## Documentation map

| Page | Read it when |
|---|---|
| [`README.md`](README.md) | you need what a user sees — it is the only usage page |
| [`docs/index.md`](docs/index.md) | before your first dev loop: sync, launch, verify |
| [`docs/runtime.md`](docs/runtime.md) | you are about to write a timer, a spawn, an import, or bytes |
| [`docs/architecture.md`](docs/architecture.md) | you touch a part, a lib, the layout, or shared state |
| [`docs/remote-files.md`](docs/remote-files.md) | you touch saving, reading, or images |
| [`docs/testing.md`](docs/testing.md) | you add a panel, a test, or run the smoke test |
| [`docs/release.md`](docs/release.md) | you run `sync.sh` or promote a build |
| `plans/` | history only: planning notes. Do not edit or reorganize. |

`$HERDR_APP_HOME/AGENTS.md` is a **different file**: Herdr's own installed guide to
its APIs, rewritten by the app on every start. Read it for timers, `watchFolder`,
layout blocks and the `herdr` module; never edit it. This file holds the rules for
this checkout.

## Hard rules (short form — the *why* is in `docs/`)

1. **No DOM, no `setTimeout`, no cross-mod imports.** Use `cx.timer.*`,
   `cx.spawn`, and `shared()`/`setShared()`; nothing may import from a sibling mod
   folder.
2. **QuickJS `buffer`/`crypto` are stubs.** `Buffer.from(x,"utf8").toString("base64")`
   returns `""`; `createHash().update()` ignores byte arrays. Every UTF-8/base64
   encode and decode stays in `lib/remoteFs.js`.
3. **Guard infinite `nextCommand()` loops** with `if (cx.spawn && !checking())` —
   `herdr-app check` loads a mod once and flags stranded async tasks.
4. **A hidden part receives no `nextCommand()`.** The layout keeps the 0 px
   `ade-host` (`part: "host"`) mounted always; `Host.command` in `main.js` must
   show `panel`, select the child in `panel-body`, then pass `{ name, nonce }`
   via `shared("herdr-ade.command")`.
5. **Never assume a local POSIX shell** while the UI runs on Windows: clipboard via
   `cx.write_to_clipboard`, local Windows ops via `lib/powershell.js`, remote work
   via POSIX `sh` with positional argv (`"$1"`), never interpolated.
6. **Do not simplify the curly quotes in `lib/powershell.js`.** It doubles ASCII
   `'` *and* typographic `‘’‚‛` inside single-quoted PowerShell literals because
   PowerShell parses typographic quotes as delimiters. Verified against real
   `powershell.exe`.
7. **`image(path)` for assets, `svg(path)` for tinted UI icons.** No exceptions.

## Architectural rules

- **One write path:** `lib/remoteFs.js`. One editor-open entry point:
  `openFile`/`openEditor` (+ `openInSplit`, `openDiffTab`), with
  `herdr-ade.editorJump` keyed per file. One Git scan: `lib/repoCache.js`
  (`readStatus`/`readDiffStat`/`readChangesCached`, `invalidate(root, on)` after a
  mutation).
- **Staged-only commit:** `commitStaged` takes no pathspec and no `add`; an empty
  index is an error. Every path goes after `--`; reject leading-`-` branch and base
  names in `createBranch`/`deleteBranch`.
- **Diffs open in the main panel**, not inline in the 368 px right panel.
- **Locale parity:** every key in both `en` and `zh`, identical `{placeholder}`
  names, no duplicates (`tests/i18n.test.mjs`).
- **`NOTICE` and `mods/herdr-ade/NOTICE` stay accurate** whenever files derived
  from third-party code are added or removed.

## Before every commit

```sh
python3 -m unittest discover -s tests -v
node --test tests/*.test.mjs
find mods -name '*.js' -print0 | xargs -0 -n1 node --check
python3 -c 'import json, glob; [json.load(open(f)) for f in glob.glob("**/*.json", recursive=True)]'
```

Develop in this repo and sync to the detached app home
(`./scripts/sync.sh --dev --launch`; omit `--dev` only when promoting to the
primary config). Passing tests does not replace the live smoke test in
[`docs/testing.md`](docs/testing.md).
