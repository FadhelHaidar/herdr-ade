# The Mod Runtime

Herdr runs mods inside **embedded QuickJS** as plain ES Modules with zero build step.
Rust/GPUI renders them.
It is not Electron, not a DOM, not Node.
Almost each rule below exists because one of those three is absent.

## Timers, Spawning and Talk to Other Mods

| Objective | Forbidden Form | Approved Form |
|---|---|---|
| a delay | `setTimeout` / `setInterval` | `cx.timer.after(...)`, `cx.timer.every(...)` |
| async work | `await` at module top level | `cx.spawn(...)` |
| use a function from a different mod | `import "../other-mod/main.js"` | `shared()` / `setShared()` |
| open UI from a different mod | mount it directly | `run(...)`, `openOverlay(...)` |

Cross-mod communication is one-way in practice:
publish state with `setShared` and read it with `shared`.
This is how `ade-status` shares its port scan with `ade-ports`,
how `ade-project-settings` reaches `ade-sidebar` and `ade-new-worktree`,
and how the panel receives `{ name, nonce }` on `shared("herdr-ade.command")`.

An overlay mod copy also gets `View.close()` when the host closes its overlay
(Esc, a press beside it, `closeOverlay`). `herdr.d.ts` documents `async close(cx)` for bounded final cleanup, without calling out Esc/outside-press overlay dismissal specifically; `mods/ade-ports/main.js` uses `close()` to forget its open popup state.

## A Hidden Part Receives No `nextCommand()`

A part that is not drawn never receives a request to act.
Thus the layout keeps a 0 px `ade-host` block (`part: "host"`) mounted at all times.
It makes the global `herdr-ade.*` commands (`newTerminal`, `focusSidebar`, `find`, `diff`, `files`, `search`, `scm`, `navBack`, `navForward`) operate while the right panel is hidden.

Panel-owned commands run through that host too: `Host.command` handles them in the same switch.
For `files`, `search`, and `scm` it must show the `panel` block,
*then* hand `{ name, nonce, at }` to the part on `shared("herdr-ade.command")`.
`Host.init()` clears any persisted `herdr-ade.command` and `herdr-ade.finderOpen` on startup, and `Drawer.takeCommand()` clears consumed commands outside `render()` so reloads never replay a stale command.
A panel entry point that assumes it is already visible causes the fault "command does nothing on first use".

## QuickJS `buffer`, `crypto`, and Missing APIs

- `Buffer.from(x, "utf8").toString("base64")` returns `""`.
- `createHash().update()` ignores byte arrays; it accepts strings only.
- `TextEncoder`, `Intl`, and `navigator` are absent (`ade-open-vscode/uri.js` uses `encodeURIComponent` for UTF-8 hex; `lib/i18n.js` detects locale via `exec`).
- `fs.exists` may be missing on older runtimes (`editor.js` and `ade-sidebar/git/project-icons.js` guard `typeof fs.exists === "function"`).

Thus `lib/remoteFs.js` encodes UTF-8 and base64 itself, and hashes through a string.
Both functions were checked inside the real runtime with `herdr-app check`, byte for byte against Node.
Inside `mods/herdr-ade/`, keep all UTF-8/base64 encode and decode operations in `lib/remoteFs.js` (shell mods such as `ade-sidebar/git/project-icons.js` keep a local `decodeBase64` copy because cross-mod imports are forbidden).
Keep the validation (encoded length `% 4 == 0`, trailing `={0,2}` padding).
It makes a truncated remote read fail clearly and not decode bad data.

## `checking()`

`herdr-app check` loads the mod for real.
`init()` runs, shared state starts empty and stays in memory (your `shared.json` stays untouched), and `exec`, `hc` and `writeTextFile` still run, with a warning.
`checking()` is true for the full check and false in a live window.
Thus guard both types of "only in a real window" operations:

```js
if (checking()) return;                     // side effects in init(): spawning, writing
if (cx.spawn && !checking()) { /* loop */ }  // an endless nextCommand() loop
```

Without the first guard, a check of a mod starts agents and writes files.
Without the second guard, a correct loop looks like a hang at check time.

## Windows Host, WSL and SSH Spaces

The UI often runs as `herdr-app.exe` on Windows while spaces are on `machine: "wsl"` or an SSH host.
Never assume `pbcopy`, `osascript`, `sysctl` or a local `sh`:

- clipboard → `cx.write_to_clipboard(...)`
- local Windows operations → `lib/powershell.js`
- operations on the other machine → POSIX `sh` with positional argv (`"$1"`) through `{ on }`, never string interpolation into the script

### Remote tools must work in a bare non-login shell

**Why.** A mod's `exec(..., { on })` does not run in your terminal.
The app asks herdr-core, and herdr-core runs it on the target machine as a plain `sh -c`:
`wsl.exe -e sh -c` for a WSL machine, ssh command execution for an SSH machine.
That shell is **non-login**: it reads nothing from `$HOME`.
No `.profile`, no `.bashrc` (its interactivity guard returns early).
So its PATH is only the system dirs (`/usr/local/bin`, `/usr/bin`, …).
Anything your terminal finds only because `.profile` or `.bashrc` added a per-user dir
(`~/.local/bin/gh`, `~/.cargo/bin`, nvm's node) is not on that PATH.
`HOME` and `USER` are correct, so a tool's per-user config (`~/.config/gh/hosts.yml`) works fine;
only finding the binary fails.

**What happens if you ignore it.** `exec("gh", …)` rejects with
`herdr.exec: cannot start gh: No such file or directory (os error 2)`,
the same text as "gh not installed", although it is installed.
A mod that shells out to a user-installed tool therefore sees a failure the user cannot explain,
while `git` (`/usr/bin/git`) keeps working.
A mod that catches it can hide the failure, which makes it harder still to find.
Verified live: `hc exec --on wsl 'command -v gh'` → nothing, while `command -v git` → `/usr/bin/git`.

**How to fix.** One-time setup **per machine**, not a mod change:
install the tool system-wide, or link the existing user binary into a system PATH dir:

```sh
sudo ln -s "$HOME/.local/bin/gh" /usr/local/bin/gh
```

A symlink tracks gh's own updates; a copy goes stale.
Do not solve it by exporting PATH in `.profile` (never read) or below `.bashrc`'s interactivity guard (never reached).

**How to check** before writing an `exec` to a user-installed tool:

```sh
hc exec --on <machine> 'command -v <tool>'   # empty output = the app won't find it either
```

`hc run` obeys the same rule, and fails the same way: `hc run --bg --name helper ghost "…"` reports
`cannot start "ghost": No such file or directory`, while `hc run --bg --name helper ~/.local/bin/ghost "…"` works.
Herdr-core spawns from its own environment, not from yours; a login shell exporting PATH does not reach it.

**Local checkouts** (`machine: null`) are different: no shell is involved.
The app spawns the program directly with its own inherited environment,
so on Windows a user-scope install on the user PATH works without a symlink.

**PowerShell curly quotes:**
`lib/powershell.js` (and the `ps`/`psQuote` helpers in shell mods such as `ade-sidebar`, `ade-open-vscode`, `ade-open-zed`, `ade-new-worktree`, and `ade-new-project`) intentionally doubles ASCII `'` **and** typographic `‘’‚‛` inside single-quoted PowerShell literals, because PowerShell reads typographic quotes as string limits.
Do not simplify it to `'` only.
That behavior was verified against a real `powershell.exe`.

## GPUI Images

| Call | Function |
|---|---|
| `image(path)` | Renders PNG, GIF, WebP, and SVG natively in full color (`NATIVE_DRAWABLE`). JPEG, BMP, ICO, TIFF, and AVIF must be converted locally to PNG first (`ensureDrawable` in `lib/images.js` or `convertAndResizeToPng` in `ade-sidebar/git/project-icons.js`). |
| `svg(path)` | Shows a monochrome UI icon, tinted by `text_color(...)` |

Use of `svg()` for a user asset silently flattens it to a single tint.
Use of `image()` for a toolbar glyph ignores your theme.
GPUI `resvg` also rejects `<foreignObject>` in SVGs (`lib/mermaid.js`).
Write cached images under `appHome/data/` (never dot-directories inside `mods/`), so GPUI resolves them reliably and writes never trigger mod reloads.

## GPUI Scroll, Popups, Mouse-Up, and Lifecycle Rules

- **Scroll containers (`tests/auditFixes.test.mjs`).** Never call `.overflow_y_scrollbar()` or `.overflow_x_scrollbar()`, which break `absolute().inset_0()` sizing for `v_virtual_list`. Use `.overflow_y_scroll()` / `.overflow_x_scroll()` / `.overflow_scroll()` paired with `Scrollbar.vertical(id)` / `Scrollbar.horizontal(id)` (and `.viewport_from_layout()` for `v_virtual_list`). Unified `Diff` uses `overflow_scroll()` plus an inner `on_scroll_wheel` `cx.stop_propagation()` when `!shift && |delta.y| > |delta.x|` to prevent diagonal trackpad scrolling.
- **Popup explicit heights.** `kind: "popup"` overlays size to content, so scrollable children with `absolute().inset_0()` collapse to 0 px unless an ancestor sets an explicit numeric `.h(...)`.
- **Capture-phase `on_window_mouse_up`.** Window mouse-up fires before element `on_mouse_up`; defer press/drag cleanup with `cx.timer.after(0, ...)` and a press token instead of clearing synchronously (`ade-tabs`, `ade-sidebar`).
- **No synchronous side effects in `render()`.** Defer `shared()`-triggered `init()` / `cx.notify()` work via `cx.timer.after(0, ...)` or poll timers (`drawer.js`, `editor.js`, `diff.js`).
- **Zoom-scaled geometry.** `e.position`, `e.bounds`, `on_size_change`, `window().viewport_size()`, and `layout().traffic_lights` divide by `Number(settings()?.zoom) || 1`.
- **Cleanup and hibernation.** `close(cx)` cancels timers and `watchFolder` handles and calls `.release()` on input/scroll/editor handles (`main.js`, `ade-sidebar/main.js`). Background views pause scans when `!window().active`, hibernate clean editors after 5 min and Diff tabs after 2 min, and clear hidden Search results after 60 s.

## Builder Chains Fail Silently

A GPUI builder chain that misses a closing paren still parses and still runs.
It only nests one block inside a different block.
That occurred once, which is why `tests/panelHarness.mjs` exists.
See [`testing.md`](testing.md).
