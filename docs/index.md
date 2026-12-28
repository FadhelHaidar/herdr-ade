# Develop Herdr ADE

These pages are for persons who build, test or ship the layout and its mods.
[`../README.md`](../README.md) is the user page: features, install and shortcuts.
[`../AGENTS.md`](../AGENTS.md) contains the rules for coding agents.
Read those rules first, then return here for background data.

| Page | Content |
|---|---|
| [`runtime.md`](runtime.md) | What the mod runtime permits: no DOM, no `setTimeout`, QuickJS `buffer`/`crypto` stubs, GPUI `image()` against `svg()` |
| [`architecture.md`](architecture.md) | The mod map, the layout geometry, and the rules that keep the parts coherent |
| [`remote-files.md`](remote-files.md) | The single write path, the SHA-256 save protocol, size limits, image decoding |
| [`testing.md`](testing.md) | Test suites, the headless panel harness, the live smoke checklist |
| [`release.md`](release.md) | App homes, `sync.py`/`sync.sh` flags (`--dev`, `--launch`, `--check`, `--uninstall`), Release Please |

## Prerequisites

- Install Herdr.
  On Windows/WSL the UI runs as `herdr-app.exe` while spaces are on `wsl` or SSH hosts.
  Set `HERDR_APP_EXE` when the app is not on `PATH`.
- Install `python3` (3.8+) for `scripts/sync.py` and the Python tests (`scripts/sync.sh` wraps it on POSIX).
  Install `node` for the `.mjs` tests.
- For editor type hints: copy `herdr.d.ts` and `gpui-kit.d.ts` from your installed app home into `mods/herdr-ade/`.
  They are version-specific.
  Git and sync ignore them by design.

## The Dev Loop

Always develop in this checkout.
Sync into a **detached** app home:

```sh
python3 scripts/sync.py --dev      # sync mods, layout, themes, keys -> herdr-app-dev
./scripts/sync.sh --dev --launch   # POSIX wrapper: sync, then start the detached dev window
```

The dev window is a second app home (`.config/herdr-app-dev`).
It has its own layouts, keys, mods, shared state and window size.
The primary config stays untouched, so the two homes never interfere.

`--launch` (which requires `--dev`) starts the window with `HERDR_APP_HOME` set.
On WSL it appends `HERDR_APP_HOME` to `WSLENV` (`:`-joined if already set).
This is the only way a Win32 child sees that variable.
It prints the launched program, app home, and switch shortcut.
Without `--launch`, `sync.sh --dev` prints the PowerShell commands on Windows/WSL or the `export` commands on Linux/macOS for manual start.
Switch the dev window with `Ctrl+Shift+L` → `herdr-ade`.

**What is *not* separate: herdr-core.**
Both windows use the same core, so they show the same spaces and terminals.
`HERDR_APP_HOME` selects a window config, not its core.
The app does not read `HC_SOCKET`.
Test edits in a temporary space (`Ctrl+Shift+N`) over a temporary repo.
Your daily spaces and layout stay unchanged.

Run the check and launch commands printed by `sync.sh` in **Windows PowerShell**.
After the dev window opens, run:

```powershell
& $app status
& $app do layout.switch --name herdr-ade
Get-ChildItem $env:HERDR_APP_HOME -Filter '*.error' -Recurse
```

## What Herdr Gives You

There is no `herdr-app dev` command.
`herdr-app dev` returns *unknown argument*.
But mod and layout development is a default function of the stock app:

| Command | Function |
|---|---|
| *save* | **Save to reload.** A saved change below the app home `mods/` reloads in the window. A broken save keeps the old version and reports the error. |
| `herdr-app check <mod dir>` | Loads the mod, builds it and makes its eager elements in a hidden window. Exits with non-zero status and the exact error. Validates link rules and `handleLink`. `--print-spec` also shows the element tree it made. |
| `herdr-app status` | Shows current layout, focus, overlays, zoom, and file/mod errors. |
| `herdr-app shot /tmp/mod.png` | Saves the window frame. This is the only visual check that counts. |
| `herdr-app commands` | Lists all commands with arguments (`layout.*`, `mod.*`, …). |
| `mod.clone` / `layout.clone` | Copies a shipped mod or layout before you edit it. Shipped mods belong to Herdr. |
| `layout.set` / `toggle` / `show` / `hide` / `resize` / `select` / `reset` | Live layout operations. `reset` keeps the old file aside. |

`check` covers load and eager materialization only.
It does not cover layout, paint, deferred slots, nested view renders, later interaction or async state.
So use this loop: `check` → sync → look at `shot` → confirm in the window.

Two files are generated, so they are never in this repo:
Herdr rewrites `$HERDR_APP_HOME/AGENTS.md` (1300 lines about settings, layouts, commands and the `herdr` module) and the `.d.ts` files adjacent to it on each start.
Do not edit them.
`sync.sh` skips `*.d.ts` for the same reason.

**Two files named `AGENTS.md`:**
The file at the root of this repo contains the rules to work on *this* checkout.
`$HERDR_APP_HOME/AGENTS.md` is the installed Herdr guide to *its own* APIs.
Read that file before you write a timer, a `watchFolder`, or a layout block.

`Ctrl+Alt+Shift+Escape` is the escape procedure:
it restores the `main` layout and moves a broken `keys.json` aside.

## Verify Before Each Commit

```sh
python3 -m unittest discover -s tests -v
node --test tests/*.test.mjs
find mods -name '*.js' -print0 | xargs -0 -n1 node --check
python3 -c 'import json, glob; [json.load(open(f, encoding="utf-8")) for f in glob.glob("**/*.json", recursive=True)]'
```

Run all four commands before each commit.
The last two are fast.
They find the two failures that are invisible in a diff:
a syntax error in a mod that Herdr refuses to load,
and an unbalanced brace in a JSON layout.

Passing tests does not replace the live smoke test in [`testing.md`](testing.md).
The Node suites run POSIX fixtures against a mocked Herdr host API.

## Where Files Are

```
layouts/herdr-ade.json     the 3-column body, 42 px tabs-row, 28 px status-row, ade-pane headers, and 0 px ade-host block
themes/herdr-ade-*.json    four themes: classic and modern, dark and light
keys.json                  the source bindings sync.py (wrapped by sync.sh) merges into an app home
mods/herdr-ade/            the IDE mod: mod.json, main.js, link.js, parts/, lib/, icons/, NOTICE, LICENSE-Herdr.txt, jsconfig.json, gitignored .d.ts
mods/<14 ade-* mods>/      the shell mods, all chrome icons bundled locally
scripts/sync.py            cross-platform deployer (Windows, macOS, Linux)
scripts/sync.sh            thin POSIX wrapper around scripts/sync.py
tests/                     node --test suites + the panel harness, Python sync tests
plans/                     planning notes (gitignored, historical when present locally)
```

All UI chrome icons are bundled inside this repo. Only Herdr's host dialogs (`picker`, `confirm`, `machine-add`) are opened by name.
See [`architecture.md`](architecture.md).
