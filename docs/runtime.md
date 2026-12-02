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

An overlay mod copy also gets `View.close()` when the host closes its overlay
(Esc, a press beside it, `closeOverlay`), which `herdr.d.ts` does not say. A mod
that opens its own popup uses it to forget the popup: see `mods/live-ports/main.js`.

## A Hidden Part Receives No `nextCommand()`

A part that is not drawn never receives a request to act.
Thus the layout keeps a 0 px `ade-host` block (`part: "host"`) mounted at all times.
It makes the global `herdr-ade.*` commands (`newTerminal`, `focusSidebar`, `find`, `diff`, `search`) operate while the right panel is hidden.

Panel-owned commands run through that host too: `Host.command` handles them in the same switch.
For `search` it must show the `panel` block,
select the `search` child in `panel-body`,
*then* hand `{ name, nonce }` to the part on `shared("herdr-ade.command")`.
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

### Remote tools must work in a bare non-login shell

**Why.** A mod's `exec(..., { on })` does not run in your terminal.
The app asks herdr-core, and herdr-core runs it on the target machine as a plain `sh -c` —
`wsl.exe -e sh -c` for a WSL machine, ssh command execution for an SSH machine.
That shell is **non-login**: it reads nothing from `$HOME`.
No `.profile`, no `.bashrc` (its interactivity guard returns early).
So its PATH is only the system dirs (`/usr/local/bin`, `/usr/bin`, …).
Anything your terminal finds only because `.profile` or `.bashrc` added a per-user dir —
`~/.local/bin/gh`, `~/.cargo/bin`, nvm's node — is not on that PATH.
`HOME` and `USER` are correct, so a tool's per-user config (`~/.config/gh/hosts.yml`) works fine;
only finding the binary fails.

**What happens if you ignore it.** `exec("gh", …)` rejects with
`herdr.exec: cannot start gh: No such file or directory (os error 2)` —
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
so on Windows a user-scope install on the user PATH works — no symlink needed there.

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
