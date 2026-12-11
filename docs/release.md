# Ship and App Homes

`scripts/sync.sh` is the only deployer.
It is a POSIX `sh` wrapper around an embedded Python 3 program, so it needs `python3` where you run it.

## App Homes

| Home | Definition |
|---|---|
| `~/.config/herdr-app` | The primary config. Default target of `sync.sh`. |
| `~/.config/herdr-app-dev` | The detached dev config. `sync.sh --dev` writes there by default. |
| `$HERDR_APP_HOME` | An explicit detached dev home when you run with `--dev`. |

Resolution order:
`USERPROFILE` on Windows, the standard Windows install location when you run below WSL, else `~/.config`.
Set `HERDR_APP_HOME` when none of those resolve.
The script stops with an error and does not guess.

Two windows exist but **one core**:
they share spaces and terminals.
See [`index.md`](index.md).

## What Is Copied

- Each file below `mods/`, minus dotfiles, minus `*.d.ts`, minus `*.error`
- `themes/herdr-ade-*.json` (four themes: classic and modern, dark and light)
- `layouts/herdr-ade.json`, and `preview.png` (its layout switcher picture)
- `keys.json`, merged (below)

The app writes its own `AGENTS.md` guide and the `.d.ts` files into the home on each start.
`*.d.ts` is excluded from the copy for that reason, and the guide is never touched.

It does **not** make a Herdr home.
The target must already be a home where Herdr ran,
because the shell mods load 10 icon files from the stock `workspace-chrome` mod and the brand strip opens Herdr's `picker`, and Herdr, not this script, puts that data there.

Nothing else is copied.
Recovery data is not copied and the target is **not** pruned:
a file that you deleted in this checkout stays in the app home until you remove it by hand.
Each file goes through a temporary file plus `os.replace`, so a failed sync leaves complete files, not half-written files.

## Keys Merge

`sync.sh` reads the target `keys.json`, then adds only the entries from this checkout `keys.json` that are **absent** below `layout:herdr-ade` and `mod:herdr-ade`.
Values that you changed stay unchanged.
Before it writes, it copies the old file to `keys.json.bak-<UTC timestamp>` and prints the path.
When `keys.json` changes during the sync, it stops and asks you to rerun.

## Safety Rails

The script refuses these operations, with an error and not a best guess:

- Write the primary home when `--dev` is given (or when `$HERDR_APP_HOME` points to it or inside it)
- Install to a primary home that does not already exist
- Write to a home inside this checkout
- Replace a symlink or a directory where a file must go
- Merge a `keys.json` that is not a JSON object

## Flags

```sh
./scripts/sync.sh                  # install into the primary home
./scripts/sync.sh --dev            # detached dev home, print what to run next
./scripts/sync.sh --dev --launch   # detached dev home, then start that window
```

`--launch` uses `HERDR_APP_EXE` or `herdr-app*` on `PATH`, sets `HERDR_APP_HOME` for the child (it adds it to `WSLENV` on WSL; a Win32 child sees nothing else), starts it in its own session, and prints the program, the app home, and the `Ctrl+Shift+L` → `herdr-ade` switch.
With `--dev` and without `--launch`, it prints the PowerShell (or `export`) lines instead:
`$env:HERDR_APP_HOME`, `& $app check …`, `Start-Process`.

`--launch` without `--dev` is refused by design:
a second window is valid only against a second config.

## Promotion

1. Run `./scripts/sync.sh --dev --launch` and run the live smoke test in [`testing.md`](testing.md).
2. Confirm that the four verification commands pass in this checkout.
3. Run `./scripts/sync.sh`, then restart the primary window.

## When a Build Breaks the Window

```powershell
& $app check (Join-Path $env:HERDR_APP_HOME 'mods\herdr-ade')
Get-ChildItem $env:HERDR_APP_HOME -Filter '*.error' -Recurse
```

`Ctrl+Alt+Shift+Escape` restores the `main` layout and moves a broken `keys.json` aside, so a bad key binding cannot lock you out.
To undo a key merge, restore the `keys.json.bak-*` file printed by the last sync.
