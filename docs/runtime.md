# The mod runtime

Herdr runs mods inside **embedded QuickJS** — plain ES Modules, zero build step —
rendered through Rust/GPUI. Not Electron, not a DOM, not Node. Almost every rule
below exists because one of those three is missing where you expect it.

## Timers, spawning and talking to other mods

| You want | You cannot | Use |
|---|---|---|
| a delay | `setTimeout` / `setInterval` | `cx.timer.after(...)`, `cx.timer.every(...)` |
| async work | `await` at module top level | `cx.spawn(...)` |
| another mod's function | `import "../other-mod/main.js"` | `shared()` / `setShared()` |
| opening a mod's UI | mounting it yourself | `run(...)`, `openOverlay(...)` |

Cross-mod communication is one-way in practice: publish state with `setShared` and
read it with `shared`. That is how `live-ports` hands its scan to `my-status`, how
`project-settings` reaches `better-sidebar` and `new-worktree`, and how the panel
receives `{ name, nonce }` on `shared("herdr-ade.command")`.

## A hidden part sees no `nextCommand()`

A part that is not drawn is never asked to act. So the layout keeps a 0 px
`ade-host` block (`part: "host"`) mounted at all times: it is what makes the
global `herdr-ade.*` commands (`newTerminal`, `focusSidebar`, `find`, `diff`,
`search`, `agents`) work while the right panel is hidden.

Panel-owned commands cannot rely on that: `TAB_COMMANDS` in `main.js` must show
the `panel` block, select the right child in `panel-body`, *then* hand off focus.
Writing a panel entry point that assumes it is already visible produces the
"command does nothing the first time" bug.

## QuickJS `buffer` and `crypto` are stubs

- `Buffer.from(x, "utf8").toString("base64")` returns `""`.
- `createHash().update()` ignores byte arrays; it only accepts strings.

So `lib/remoteFs.js` encodes UTF-8 and base64 itself, and hashes through a
string. Both were checked inside the real runtime with `herdr-app check`, byte
for byte against Node. Keep every UTF-8/base64 encode and decode in that module —
and keep the validation (encoded length `% 4 == 0`, trailing `={0,2}` padding) that
makes a truncated remote read fail loudly instead of decoding garbage.

## `checking()`

`herdr-app check` loads the mod for real. `init()` runs, shared state starts empty
and stays in memory (your `shared.json` is untouched), and `exec`, `hc` and
`writeTextFile` still execute — with a warning. `checking()` is true for the whole
check and false in a live window, so guard both kinds of "only in a real window":

```js
if (checking()) return;                     // side effects in init(): spawning, writing
if (cx.spawn && !checking()) { /* loop */ }  // an endless nextCommand() loop
```

Without the first, merely checking a mod starts agents and writes files. Without
the second, a correct loop looks like a hang at check time.

## Windows host, WSL and SSH spaces

The UI often runs as `herdr-app.exe` on Windows while spaces live on `machine:
"wsl"` or an SSH host. Never assume `pbcopy`, `osascript`, `sysctl` or a local
`sh`:

- clipboard → `cx.write_to_clipboard(...)`
- local Windows operations → `lib/powershell.js`
- anything on the other machine → POSIX `sh` with positional argv (`"$1"`) via
  `{ on }`, never string interpolation into the script

**PowerShell curly quotes:** `lib/powershell.js` intentionally doubles ASCII `'`
**and** typographic `‘’‚‛` inside single-quoted PowerShell literals, because
PowerShell parses typographic quotes as string delimiters. Do not "simplify" it to
`'` only — that was verified against a real `powershell.exe`, and the finding is
recorded in `plans/review-results.md`.

## GPUI images

| Call | Renders |
|---|---|
| `image(path)` | full colour: PNG, JPEG, GIF, WebP, SVG, BMP, ICO, AVIF, TIFF — colours preserved |
| `svg(path)` | a monochrome UI icon, tinted by `text_color(...)` |

Using `svg()` for a user asset silently flattens it to a single tint; using
`image()` for a toolbar glyph ignores your theme.

## Builder chains fail quietly

A GPUI builder chain that loses a closing paren still parses and still runs — it
just nests one block inside another. That happened once, which is why
`tests/panelHarness.mjs` exists; see [`testing.md`](testing.md).
