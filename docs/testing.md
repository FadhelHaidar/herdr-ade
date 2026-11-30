# Testing

```sh
python3 -m unittest discover -s tests -v
node --test tests/*.test.mjs
find mods -name '*.js' -print0 | xargs -0 -n1 node --check
python3 -c 'import json, glob; [json.load(open(f)) for f in glob.glob("**/*.json", recursive=True)]'
```

Run all four before every commit. The last two are cheap and catch the two
failures that look like nothing in a diff: a syntax error in a mod that Herdr
would refuse to load, and an unbalanced brace in a JSON layout.

## The suites

| Suite | Covers |
|---|---|
| `remoteFs.test.mjs` | the save protocol against real files through the real POSIX shell: hash mismatch, missing file, Unicode, chunk boundaries, size cap, mode preservation |
| `scm.test.mjs` | staging, unstaging, index-only commit, index vs working-tree diffs, `--` and leading-dash guards, against real checkouts |
| `scmStatus.test.mjs` | the `X`/`Y` parser: both sides kept, unmerged codes first, literal NUL paths untrimmed |
| `repoCache.test.mjs` | one `git status` per checkout, a scan at a time, faster while an agent works, nothing while the window is away |
| `search.test.mjs` | `rg --vimgrep` and `git grep` output, grouping, and which tool answers when `rg` is missing or refuses |
| `panelHarness.mjs` + `scmPanel` / `searchPanel` / `drawerTabs` | the panel element trees, headless |
| `mainDispatch.test.mjs` | a key or palette entry for a hidden panel: `main.js` shows its tab and hands over the command |
| `editor-link.test.mjs` | `./path/to/file:12:3` parsing: diagnostics kept, remote paths kept, URLs and bare names rejected |
| `images.test.mjs` | base64 over `exec`, decode, cache write, and the metadata path for an image that is too large |
| `agents.test.mjs` | which agent a review goes to (pure: no window, no Herdr call) |
| `i18n.test.mjs` | `en` and `zh` say the same things: no missing key, no duplicate, matching `{placeholders}` |
| `platform.test.mjs` | a remote POSIX space keeps its own file ops on a Windows host; Windows creation quotes literal paths |
| `auditFixes.test.mjs` | regression guards from the layout audit: scroll containers, runtime crash guards, host command dedup, editor ID uniqueness |
| `test_sync.py` | `sync.sh` primary/dev app-home selection, key merging, backups, `--dev` isolation, and `--launch` checks |

## The panel harness

`tests/panelHarness.mjs` installs a stand-in for `gpui` and the Herdr host
(`registerHooks` from `node:module`), renders a part, and hands back the element
tree. Panels are chain-heavy builders, and a lost closing paren still parses — it
just quietly nests one block inside another. That happened once, so the shape is
asserted rather than eyeballed: four parts side by side under the root, the
summary inside the commit box, one row per side of each change, hits under their
file header.

When you add a panel, assert its *shape* here, not its styling.

## The live smoke test

Node tests mock the Herdr host and run POSIX fixtures. Passing them does not mean
the layout draws. In the dev window (see [`index.md`](index.md)), on a throwaway
space over a throwaway repo:

1. The layout and the Files / Source Control panels load, with no `*.error` files
   under the app home.
2. A WSL file opens, edits and saves with `Ctrl+S`.
3. Re-syncing a small edit reloads the dev window without errors.
4. In a Windows-local space: the three window controls work; create and rename a
   throwaway file whose name has a space and an apostrophe.
5. A changed image opens in both the editor and the diff.
6. In a WSL terminal, `Ctrl+Click` an existing `./path/to/file:12:3` link and check
   it jumps to the right spot — both when the file is closed and when its tab is
   already open.

## Screenshots in the README

The README shows two shots of the real window, both taken with `herdr-app shot`
from the dev app home: the full window at the top (`layouts/herdr-ade.png`, which
is also the layout switcher's `preview`) and the Source Control drawer
(`docs/images/source-control.png`). Retake them after a visible change —
`app.theme` cannot force the light theme, so both are dark (`atom-one-dark`) —
then resize to 1600 px before committing:

```sh
convert shot.png -resize 1600x -strip -colors 192 -depth 8 \
  -define png:compression-level=9 docs/images/source-control.png
```

## When a mod fails to load

```powershell
herdr-app check $env:HERDR_APP_HOME\mods\herdr-ade   # add --print-spec to see the tree
herdr-app status                                    # layout, focus, overlays, mod errors
herdr-app shot /tmp/mod.png                         # the visual check that counts
Get-ChildItem $env:HERDR_APP_HOME -Filter '*.error' -Recurse
```

`check` loads the mod, builds it and materializes its eager elements in a hidden
window; it exits nonzero with the exact error. Remember that `init()` runs during a
check, so a mod that spawns or writes needs `if (checking()) return;` — see
[`runtime.md`](runtime.md). `Ctrl+Alt+Shift+Escape` restores the `main` layout and
sets a broken `keys.json` aside.
