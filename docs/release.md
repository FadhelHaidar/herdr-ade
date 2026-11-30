# Shipping and app homes

`scripts/sync.sh` is the only deployer. It is a POSIX `sh` wrapper around an
embedded Python 3 program, so it needs `python3` wherever you run it.

## App homes

| Home | What it is |
|---|---|
| `~/.config/herdr-app` | the primary config — default target of `sync.sh` |
| `~/.config/herdr-app-dev` | the detached dev config `sync.sh --dev` writes by default |
| `$HERDR_APP_HOME` | an explicit detached dev home when running with `--dev` |

Resolution order: `USERPROFILE` on Windows, the standard Windows install location
when running under WSL, otherwise `~/.config`. Set `HERDR_APP_HOME` when none of
those resolve (the script errors rather than guessing).

Two windows exist but **one core**: they share spaces and terminals. See
[`index.md`](index.md).

## What gets copied

- every file under `mods/` — minus dotfiles, minus `*.d.ts`, minus `*.error`
- `themes/herdr-ade-*.json` (dark and light)
- `layouts/herdr-ade.json` and `layouts/herdr-ade.png`
- `keys.json`, merged (below)

The app writes its own `AGENTS.md` guide and the `.d.ts` files into the home on
every start; `*.d.ts` is excluded from the copy for that reason, and the guide is
never touched.

It does **not** create a Herdr home. The target must already be one Herdr has run
in, because the layout mounts the stock `workspace-chrome` mod (brand block plus
10 icon files the shell mods load) and Herdr — not this script — puts that there.

Nothing else. Recovery data is not copied and the target is **not pruned**: a file
you deleted in this checkout stays behind in the app home until you remove it by
hand. Each file goes through a temp file plus `os.replace`, so a failed sync leaves
whole files, not half-written ones.

## Keys merging

`sync.sh` reads the target's `keys.json`, then adds only the entries from this
checkout's `keys.json` that are **missing** under `layout:herdr-ade` and
`mod:herdr-ade`. Values you changed are left alone. Before writing, the old file is
copied to `keys.json.bak-<UTC timestamp>` and the path is printed; if `keys.json`
changed during the sync, it aborts and asks you to rerun.

## Safety rails

The script refuses, with an error rather than a best guess, to:

- write the primary home when `--dev` is passed (or when `$HERDR_APP_HOME` points to or inside it)
- install to a primary home that does not already exist
- write to a home inside this checkout
- replace a symlink or a directory where a file should go
- merge a `keys.json` that is not a JSON object

## Flags

```sh
./scripts/sync.sh                  # install into the primary home
./scripts/sync.sh --dev            # detached dev home, print what to run next
./scripts/sync.sh --dev --launch   # detached dev home, then start that window
```

`--launch` uses `HERDR_APP_EXE` or `herdr-app*` on `PATH`, sets `HERDR_APP_HOME`
for the child (adding it to `WSLENV` on WSL — a Win32 child sees nothing
otherwise), starts it in its own session, and prints the executable, the app home,
and the `Ctrl+Shift+L` → `herdr-ade` switch. With `--dev` and without `--launch`,
it prints the PowerShell (or `export`) lines instead: `$env:HERDR_APP_HOME`,
`& $app check …`, `Start-Process`.

`--launch` without `--dev` is refused on purpose: a second window only makes
sense against a second config.

## Promotion

1. `./scripts/sync.sh --dev --launch` and run the live smoke test in
   [`testing.md`](testing.md).
2. The four verification commands pass in this checkout.
3. `./scripts/sync.sh`, then restart the primary window.

## When a build breaks the window

```powershell
& $app check (Join-Path $env:HERDR_APP_HOME 'mods\herdr-ade')
Get-ChildItem $env:HERDR_APP_HOME -Filter '*.error' -Recurse
```

`Ctrl+Alt+Shift+Escape` brings back the `main` layout and sets a broken
`keys.json` aside, so a bad key binding cannot lock you out. To undo a key merge,
restore the `keys.json.bak-*` file printed by the last sync.
