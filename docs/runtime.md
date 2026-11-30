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
This is how `live-ports` sends its scan to `my-status`,
how `project-settings` reaches `better-sidebar` and `new-worktree`,
and how the panel receives `{ name, nonce }` on `shared("herdr-ade.command")`.

## A Hidden Part Receives No `nextCommand()`

A part that is not drawn never receives a request to act.
Thus the layout keeps a 0 px `ade-host` block (`part: "host"`) mounted at all times.
It makes the global `herdr-ade.*` commands (`newTerminal`, `focusSidebar`, `find`, `diff`, `search`, `agents`) operate while the right panel is hidden.

Panel-owned commands cannot use that host alone:
`TAB_COMMANDS` in `main.js` must show the `panel` block,
select the correct child in `panel-body`,
*then* transfer focus.
A panel entry point that assumes it is already visible causes the fault "command does nothing on first use".

## QuickJS `buffer` and `crypto` Are Stubs

- `Buffer.from(x, "utf8").toString("base64")` returns `""`.
- `createHash().update()` ignores byte arrays; it accepts strings only.

Thus `lib/remoteFs.js` encodes UTF-8 and base64 itself, and hashes through a string.
Both functions were checked inside the real runtime with `herdr-app check`, byte for byte against Node.
Keep all UTF-8/base64 encode and decode operations in that module.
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

**PowerShell curly quotes:**
`lib/powershell.js` intentionally doubles ASCII `'` **and** typographic `‘’‚‛` inside single-quoted PowerShell literals, because PowerShell reads typographic quotes as string limits.
Do not simplify it to `'` only.
That behavior was verified against a real `powershell.exe`, and the finding is recorded in `plans/review-results.md`.

## GPUI Images

| Call | Function |
|---|---|
| `image(path)` | Shows full colour: PNG, JPEG, GIF, WebP, SVG, BMP, ICO, AVIF, TIFF. Colours stay intact. |
| `svg(path)` | Shows a monochrome UI icon, tinted by `text_color(...)` |

Use of `svg()` for a user asset silently flattens it to a single tint.
Use of `image()` for a toolbar glyph ignores your theme.

## Builder Chains Fail Silently

A GPUI builder chain that misses a closing paren still parses and still runs.
It only nests one block inside a different block.
That occurred once, which is why `tests/panelHarness.mjs` exists.
See [`testing.md`](testing.md).
