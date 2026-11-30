# Developing Herdr ADE

These pages are for people who build, test or ship the layout and its mods.
Everything a user needs is in [`../README.md`](../README.md). The rules a coding
agent must follow are in [`../AGENTS.md`](../AGENTS.md) — read those first, then
come back here for the reasoning.

| Page | Covers |
|---|---|
| [`runtime.md`](runtime.md) | what the mod runtime allows: no DOM, no `setTimeout`, QuickJS `buffer`/`crypto` stubs, GPUI `image()` vs `svg()` |
| [`architecture.md`](architecture.md) | the mod map, the layout geometry, and the invariants that keep the pieces coherent |
| [`remote-files.md`](remote-files.md) | the single write path, the SHA-256 save protocol, size caps, image decoding |
| [`testing.md`](testing.md) | test suites, the headless panel harness, the live smoke checklist |
| [`release.md`](release.md) | app homes, `sync.sh` flags (`--dev`, `--launch`), promoting a verified dev build |

## Prerequisites

- Herdr installed. On Windows/WSL the UI runs as `herdr-app.exe` while spaces
  live on `wsl` or SSH hosts. Set `HERDR_APP_EXE` when the app is not on `PATH`.
- `bash` and `python3` for `scripts/sync.sh` and the Python tests; `node` for the
  `.mjs` tests.
- Editor type hints: copy `herdr.d.ts` and `gpui-kit.d.ts` from your installed
  app home into `mods/herdr-ade/`. They are version-specific and deliberately
  ignored by Git and by sync.

## The dev loop

Always develop in this checkout and sync into a **detached** app home:

```sh
./scripts/sync.sh --dev            # sync mods, layout, themes, keys -> herdr-app-dev
./scripts/sync.sh --dev --launch   # sync, then start the detached dev window
```

The dev window is a second app home (`.config/herdr-app-dev`): its own layouts,
keys, mods, shared state and window size. The primary config is untouched, so
the two never collide.

`--launch` (which requires `--dev`) starts it with `HERDR_APP_HOME` set (on WSL
it adds `WSLENV=HERDR_APP_HOME`, the only way a Win32 child sees that variable)
and prints the launched executable, app home, and switch shortcut; without
`--launch`, `sync.sh --dev` prints the PowerShell to run by hand. Switch the dev
window with `Ctrl+Shift+L` → `herdr-ade`.

**What is *not* separate: herdr-core.** Both windows attach to the same core, so
they show the same spaces and terminals (`HERDR_APP_HOME` picks a window's
config, not its core; the app does not read `HC_SOCKET`). Test edits in a
throwaway space (`Ctrl+Shift+N`) over a throwaway repo; your daily spaces and
layout stay as they are.

Run the check and launch commands printed by `sync.sh` in **Windows PowerShell**.
Once the dev window opens:

```powershell
& $app status
& $app do layout.switch --name herdr-ade
Get-ChildItem $env:HERDR_APP_HOME -Filter '*.error' -Recurse
```

## What Herdr gives you

There is no `herdr-app dev` command — `herdr-app dev` answers *unknown argument*.
But mod and layout development is a default feature of the stock app:

| Command | Does |
|---|---|
| *save* | **Save to reload.** A saved change under the app home's `mods/` reloads in the window; a broken save keeps the old version running and reports the error. |
| `herdr-app check <mod dir>` | loads the mod, builds it and materializes its eager elements in a hidden window; exits nonzero with the exact error, and validates link rules and `handleLink`. `--print-spec` also dumps the element tree it built. |
| `herdr-app status` | current layout, focus, overlays, zoom, and file/mod errors. |
| `herdr-app shot /tmp/mod.png` | saves the window frame — the only visual check that counts. |
| `herdr-app commands` | every command with its arguments (`layout.*`, `mod.*`, …). |
| `mod.clone` / `layout.clone` | copy a shipped mod or layout before editing it; shipped ones belong to Herdr. |
| `layout.set` / `toggle` / `show` / `hide` / `resize` / `select` / `reset` | live layout surgery; `reset` keeps the old file aside. |

`check` only covers load and eager materialization — not layout, paint, deferred
slots, nested view renders, later interaction or async state. So the loop is
`check` → sync → look at `shot` → confirm in the window.

Two files are generated, so they are never part of this repo: Herdr rewrites
`$HERDR_APP_HOME/AGENTS.md` (1300 lines on settings, layouts, commands and the
`herdr` module) and the `.d.ts` files beside it on every start. Do not edit them;
`sync.sh` skips `*.d.ts` for the same reason.

**Two files named `AGENTS.md`:** the one at this repo's root holds the rules for
working on *this* checkout; `$HERDR_APP_HOME/AGENTS.md` is Herdr's installed guide
to *its own* APIs. Read that one before writing a timer, a `watchFolder`, or a
layout block.

`Ctrl+Alt+Shift+Escape` is the escape hatch: it brings back the `main` layout and
sets a broken `keys.json` aside.

## Verify before every commit

```sh
python3 -m unittest discover -s tests -v
node --test tests/*.test.mjs
find mods -name '*.js' -print0 | xargs -0 -n1 node --check
python3 -c 'import json, glob; [json.load(open(f)) for f in glob.glob("**/*.json", recursive=True)]'
```

Passing tests does not replace the live smoke test in
[`testing.md`](testing.md) — the Node suites run POSIX fixtures against a mocked
Herdr host API.

## Where things live

```
layouts/herdr-ade.json     the 3-column layout, theme binding, the 0 px ade-host block
themes/herdr-ade-*.json    dark and light
keys.json                  the source bindings sync.sh merges into an app home
mods/herdr-ade/            the IDE mod: main.js, parts/, lib/, icons/, .d.ts
mods/<13 orca mods>/       the shell, adapted from VladTemp27/herdr-orca
scripts/sync.sh            deploy to a detached or primary app home
tests/                     node --test suites + the panel harness, Python sync tests
plans/                     planning notes and per-commit reviews (historical)
```

`mods/` here is **only** the ADE's own mods. The app home additionally holds
Herdr's shipped mods (`workspace-chrome`, `menu`, `new-menu`, `pane`, `tabs`,
`worktree`, `workspace-status`, …), which are neither in this repo nor synced.
They matter: the layout mounts `workspace-chrome` as its brand block and the shell
mods load 10 of its SVGs — see [`architecture.md`](architecture.md).
