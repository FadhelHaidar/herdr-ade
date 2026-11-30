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
| [`release.md`](release.md) | app homes, `sync.sh` flags, promoting a verified dev build with `--main` |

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
./scripts/sync.sh             # sync mods, layout, themes, keys -> herdr-app-dev
./scripts/sync.sh --launch    # sync, then start the detached dev window
```

The dev window is a second app home (`.config/herdr-app-dev`): its own layouts,
keys, mods, shared state and window size. The primary config is untouched, so
the two never collide.

`--launch` starts it with `HERDR_APP_HOME` set (on WSL it adds
`WSLENV=HERDR_APP_HOME`, the only way a Win32 child sees that variable) and
prints the launched executable, app home, and switch shortcut; without it,
`sync.sh` prints the PowerShell to run by hand. It cannot be combined with
`--main`. Switch the dev window with `Ctrl+Shift+L` → `herdr-ade`.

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

`herdr-app check` loads a mod once and flags stranded async tasks, which catches
most breakage before a restart. `Ctrl+Alt+Shift+Escape` is the escape hatch: it
brings back the `main` layout and sets a broken `keys.json` aside.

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
