# Ship and App Homes

`scripts/sync.py` is the deployer (with `scripts/sync.sh` as a thin POSIX wrapper).
It requires only Python 3.8+ standard library, so it runs natively on Windows (`python scripts/sync.py`), macOS, Linux, and WSL.

## App Homes

| Home | Definition |
|---|---|
| `~/.config/herdr-app` | The primary config. Default target of `sync.py`. |
| `~/.config/herdr-app-dev` | The detached dev config. `sync.py --dev` writes there by default. |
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
because the brand strip opens Herdr's `picker`, `ade-tabs`/`ade-actions` open `confirm`, and `ade-sidebar` opens `machine-add`.
All UI chrome SVGs are bundled inside this repo (`mods/herdr-ade/icons/` and each `ade-*` folder).

After copying, each owned `mods/<name>/` folder is **pruned** of stale files removed from this checkout while preserving Herdr-generated files (`*.d.ts`, `jsconfig.json`, `runtime.json`) and dot-prefixed runtime directories (like `.cache/`).
Legacy unprefixed mod folders (`better-sidebar`, `my-tabs`, etc.) are left untouched by default so any separate `herdr-orca` installation stays intact; pass `--clean-legacy` to remove them.
Each file goes through a temporary file plus `os.replace`, so a failed sync leaves complete files, not half-written files.

## Keys Merge

`sync.py` reads the target `keys.json`, migrates legacy `better-sidebar.*` / `my-tabs.*` / `mod.open:new-worktree` / `mod.open:new-project` entries to their `ade-*` equivalents (never overwriting custom user bindings), and adds only the entries from this checkout's `keys.json` that are **absent** below `layout:herdr-ade` and `mod:herdr-ade`.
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
python3 scripts/sync.py                  # install into the primary home
python3 scripts/sync.py --check          # stage & run `herdr-app check` on all 15 mods first
python3 scripts/sync.py --dev            # detached dev home, print what to run next
python3 scripts/sync.py --dev --launch   # detached dev home, then start that window
python3 scripts/sync.py --clean-legacy   # also remove old unprefixed shell mod folders
python3 scripts/sync.py --uninstall      # remove owned mods, layout, themes, matching preview.png, and default keys
```

`./scripts/sync.sh` forwards all flags directly to `scripts/sync.py`.

`--launch` uses `HERDR_APP_EXE` or `herdr-app*` on `PATH`, sets `HERDR_APP_HOME` for the child (it adds it to `WSLENV` on WSL; a Win32 child sees nothing else), starts it in its own session, and prints the program, the app home, and the `Ctrl+Shift+L` → `herdr-ade` switch.
With `--dev` and without `--launch`, it prints the PowerShell (or `export`) lines instead:
`$env:HERDR_APP_HOME`, `& $app check …`, `Start-Process`.

`--launch` without `--dev` is refused by design:
a second window is valid only against a second config.
`--uninstall` cannot be combined with `--launch` or `--check`.

## Releases (Release Please)

Versioning, `CHANGELOG.md`, Git tags (`vX.Y.Z`), and GitHub Releases are automated by **Release Please** (`.github/workflows/release-please.yml`, `release-please-config.json`, `.release-please-manifest.json`), keeping `version.txt` and `mods/herdr-ade/mod.json` (`$.version`) in sync.

1. Run `python3 scripts/sync.py --dev --check --launch` and complete the live smoke test in [`testing.md`](testing.md).
2. Confirm CI passes (`.github/workflows/test.yml` runs all four verification commands on Linux and Windows).
3. Push Conventional Commits (`feat:`, `fix:`, `perf:`, `feat!:`, or `Release-As: X.Y.Z`) to `main`.
4. Review and merge the Release Please PR to tag `vX.Y.Z` and publish the GitHub Release (one-time repo setting: enable *Allow GitHub Actions to create and approve pull requests* under **Settings → Actions → General**).
5. Promote locally with `python3 scripts/sync.py --check`, then restart the primary window.

## When a Build Breaks the Window

```powershell
& $app check (Join-Path $env:HERDR_APP_HOME 'mods\herdr-ade')
Get-ChildItem $env:HERDR_APP_HOME -Filter '*.error' -Recurse
```

`Ctrl+Alt+Shift+Escape` restores the `main` layout and moves a broken `keys.json` aside, so a bad key binding cannot lock you out.
To undo a key merge, restore the `keys.json.bak-*` file printed by the last sync.
