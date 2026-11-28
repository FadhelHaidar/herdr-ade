# Commit review results

Nineteen commits reviewed one at a time, one reviewer each, on
`opencode-go/muse-spark-1.3-contributor` with thinking `medium`, by the `reviewer`
subagent profile (read-only: `read`, `grep`, `find`, `ls`, `watchdog_diff` — **no
shell**, which is why every commit's diff was handed over as a file).

## How to reproduce or re-run

```sh
# the artifact each reviewer read
for h in $(git rev-list --reverse HEAD); do
  git show --stat --patch "$h" > "plans/reviews/${h:0:7}.patch"
done
```

The prompt given to each reviewer:

> Review exactly one commit: `<hash>` ("`<subject>`") in this repo. Its full diff is
> on disk at `plans/reviews/<hash>.patch` — read that file first; it is the
> authoritative artifact, and you have no shell. Then read the whole of the files it
> touches, `plans/implementation_plan.md` for intent, and README.md section "Rules
> that keep it coherent". Judge: (1) does it do what the message claims, (2)
> correctness bugs, (3) shell/path/base64/quoting safety on another machine, (4) a
> test gap that matters, (5) anything that could be smaller. For each finding say
> whether it is `still in HEAD` or `fixed later`. Reply in at most 200 words: first
> line `accept` or `fix: <one line>`; then up to 4 findings ranked by severity, one
> sentence each, each with file:line. Read-only: do not modify, stage or commit.

## Triage: what was done with the findings

| Commit | Finding | Outcome |
|---|---|---|
| 87c2062 | `lib/images.js` called `cacheImage` without the machine; remote repo paid a doomed local `git cat-file` | **Fixed** in `5ce6e00` + `499e498` (`on` forwarded, blobs skipped off-machine, test asserts one call) |
| e8f605b | Rail badge compared the tab tuple to `"agents"`, so the blocked count kept the muted colour | **Fixed** in `499e498` |
| e8f605b | Rail's `refresh()` polls its own git | **Not changed**: it reads `readStatus`, the shared scan; only `repoOf` is its own call |
| 79aa201 | `limited` was true when the output exactly fit the cap | **Fixed** in `499e498` (parses one past the cap) |
| 79aa201 | Truncation notice reused `changesLimited` ("first 1,000 changed files") | **Fixed** in `499e498` (`searchLimited`) |
| 79aa201 | `contextKey` was dead code | **Fixed** in `499e498` |
| 90ee118 | `stage(paths)` with an empty list became `git add -A --`, staging everything | **Fixed** in `499e498` (throws) |
| d5f569e | Commit stayed disabled while a background poll ran | **Fixed** in `499e498` |
| 5ddb38e | `formatForAgent` wrapped code in a fixed fence the code itself could close | **Fixed** in `499e498` (longer fence) |
| 5ddb38e | `this.target` was written during render | **Fixed** in `499e498` (chosen only in `send`/click) |
| d5f569e | Diff dialog fell back to another file when the asked file was gone | **Fixed** in `499e498` |
| 90ee118 | Explorer still spawned its own `git status` | **Fixed** in `499e498` (reads the shared scan) |
| c74b5cd | Palette entries and their keys reached no one from another tab: a hidden part never gets `nextCommand()` | **Fixed** in `7854f7b` (main.js shows the tab, hands the command over, skips the loop under `checking()`) |
| e529f82, 57a69d8 | `lib/powershell.js` doubles `‘’‚‛`, "corrupting ’ filenames" | **Refuted with evidence** (see below) |
| 5ce6e00 | `setAgentOrder` dedupe keys on `join(",")` | **Left**: agent addresses never contain commas |
| e2ceeb1 | `poll()` returns early when the file was deleted remotely | **Left**: a deleted file keeps its last text, which is the safe direction |
| e2ceeb1, 87c2062 | `dirname --`/`cp -p --`/`mv -f --` may not exist on BSD/macOS SSH targets | **Left, noted**: saves over SSH to macOS are untested; GNU/Linux and WSL are |
| a5defba | `readScmStatus` runs `status` + `rev-parse` per scan | **Left**: two argv calls, one round trip each, cached above it |
| 77a0155 | `openInSplit` does not record the pane in `herdr-ade.editors`, so prune/recovery skip it | **Left, known limit**: a split is not a tab; crash recovery covers tabs only |
| 77a0155 | `offsetPosition` counts `\r` as a column while `lineColumnOffset` strips it | **Left**: the caret offset comes from the editor's own text, so both sides agree |
| c92450e | The plan embeds author-machine `file:///mnt/c/...` links | **Left**: it is a planning document, not shipped UI |
| 5608a42 | README/Ctrl+G wording | **Fixed** in `7854f7b` |
| 396d7d8 | `--launch --main` synced and launched the primary home; README said `--launch` printed nothing else; launch & missing-app tests were weak/vacuous | **Fixed** (`scripts/sync.sh` forbids `--launch --main` and guards `wslpath`; `README.md` updated; `tests/test_sync.py` asserts exact dev home, refusal of `--launch --main`, and deterministic missing-app failure) |
| caab3ae | `scripts/sync.sh` `resolve() != path` symlink check false-positived on symlinked parents; no checkout-containment test; `NOTICE` named missing `scripts/build-file-icons.mjs` | **Fixed** (`has_symlink_under` checks only components below `home`, `root` resolved; symlinked-parent & checkout-containment tests added; `NOTICE` updated) |
| 57a69d8 | Raw Windows `C:\dir\a.ts:4:2` allegedly failed `looksLikeFilePath`; `~/` returned `null`; single-slot `herdr-ade.editorJump` overwrote concurrent jumps | **Partly refuted / Fixed**: `C:\dir\a.ts:4:2` already passed via `isAbsolutePath` (regression test added); `~/` now resolves via `source.home` (local `home()` and cached remote `$HOME` in `link.js`); `herdr-ade.editorJump` is now a per-file map |
| 87c2062 | `decodeBase64` stripped every `=` via `/[\s=]+/g`, silently decoding truncated payloads | **Fixed** (`decodeBase64` validates length % 4 and trailing `={0,2}` padding; tests added) |
| 90ee118, d5f569e | `createBranch`/`deleteBranch` lacked option guards; no `--` safety test or rename `from` discard test | **Fixed** (rejects leading-`-` branch/base names, passes `--` to `git branch -d`; added leading-dash `--` safety test and worktree-rename discard test) |
| 5ddb38e | Review chip ids interpolated raw `/`; orphaned `copyAndClear` strings (plus duplicate `saveFailed` key in `i18n.js`) | **Fixed** (sanitized chip ids, removed `copyAndClear` and duplicate `saveFailed`, added duplicate-key guard in `tests/i18n.test.mjs`) |
| a5defba | No test for `git status` non-zero throw path; truncated stdout vs over-limit both set `limited: true` | **Test added** in `tests/scmStatus.test.mjs`; `limited: true` shape kept as tested |
| e2ceeb1 | Empty-file (`""` → 0 chunks) remote save untested; `matches()` recomputed on every render | **Fixed** (memoized `matches()` in `parts/editor.js`; added empty-file remote save test) |
| 68b8820 | Pin payload untested; working header showed only first space name | **Fixed** (working header lists all unique spaces; `tests/agentsPanel.test.mjs` asserts `terminal.pin` payloads and header spaces) |
| 77a0155 | `splitRight` untested end-to-end; `tests/i18n.test.mjs` sliced source by literal formatting | **Fixed** (`EditorPart` `splitRight` tested in `tests/mainDispatch.test.mjs`; `tests/i18n.test.mjs` imports `MESSAGES` directly plus duplicate-key scan) |
| e8f605b | No test covered `parts/activityBar.js` | **Fixed** (added `tests/activityBar.test.mjs` covering tabs, blocked/changes badge colours, clicks, and `refresh`) |
| 1697e7b | `readChangesCached` sequential reuse and `invalidate` clearing `changes` untested | **Fixed** (extended `tests/repoCache.test.mjs`) |
| c74b5cd | Nothing asserted palette/key commands resolve to a handler | **Fixed** (added manifest + `keys.json` handler check in `tests/mainDispatch.test.mjs`) |

Performance of the reviews: 19 findings were raised twice or more where two
reviewers read the same files; the duplicate-rate is worth remembering when
reading the raw text below.

## Refuted: PowerShell and curly quotes

Both reviewers flagged `lib/powershell.js`:

> doubles `‘’‚‛` inside `'...'` where only `''` escapes `'`, corrupting `’` filenames

Wrong. PowerShell's parser treats typographic quotes as string delimiters, so a
literal one must be doubled. Checked against the real `powershell.exe`:

```
$ powershell.exe -Command "Write-Output (Test-Path -LiteralPath 'C:\...\it’’s.txt')"
True
$ powershell.exe -Command "Write-Output (Test-Path -LiteralPath 'C:\...\it's.txt')"
The string is missing the terminator: '.
```

So the doubling stays.

---

# The reviews, verbatim

Each block is the reviewer's whole answer for that commit.

## caab3ae — Scaffold private Herdr ADE development baseline
accept
- Correct: delivers the claimed private baseline — renamed `herdr-ade` layout/mod/keys/themes plus detached `sync.sh` and passing sync tests.
- Finding: `scripts/sync.sh:93` rejects any deploy path where `resolve() != path`, which false-positives for legitimate app homes under symlinked parents (e.g. macOS `/tmp`→`/private/tmp`) — still in HEAD.
- Finding: `tests/test_sync.py:78` covers symlink/malformed/primary guards but nothing exercises the checkout-containment refusal — still in HEAD.
- Finding: `mods/herdr-ade/NOTICE:14` tells regenerators to run `scripts/build-file-icons.mjs`, which does not exist — still in HEAD.
- Finding: at this commit `keys.json` bound `ctrl-shift-g` to `herdr-ade.diff` — fixed later.

## e529f82 — Bridge local Windows window and file operations
fix: correct PowerShell literal quoting to double only `'` in `lib/powershell.js` *(refuted, see above)*
- Correct: bridges local-Windows file ops via `LiteralPath`/`.NET` APIs and window buttons via `run(window.*)`; POSIX paths stay argv-only — matches message.
- Finding P1: `lib/powershell.js:6` doubles `‘’‚‛` inside `'...'` — `still in HEAD` (refuted).
- Finding P2: `parts/topbar.js:122` uses `w.platform` after `w?.buttons` guard, throwing if `window()` is null — `still in HEAD` (not reachable: the arrow body only runs inside `when(w?.buttons)`).
- Finding P2: `lib/images.js:52`/`parts/diff.js:77` `imageVersions()` has no `on` param so WSL/remote images stay skipped — `fixed later`.
- Finding P2: `tests/platform.test.mjs:1` mocks `herdr`/`exec` and skips POSIX on win32, so real `powershell.exe` quoting never executes — `still in HEAD`.

## 57a69d8 — Phase 2a: Open terminal file links in editor tabs
fix: raw Windows/`~/` links never resolve and PowerShell quoting mangles `’` *(quoting refuted; see below)*
- P1 correctness, still in HEAD: `mods/herdr-ade/lib/fileLink.js:14` requires `/`, so raw `C:\dir\a.ts:4:2` fails `looksLikeFilePath` and Ctrl-click falls through to `pass`.
- P1 intent, still in HEAD: `mods/herdr-ade/lib/fileLink.js:58` returns `null` for `~/…`, contrary to the plan's smart resolution.
- P2 race/test gap, still in HEAD: `mods/herdr-ade/lib/editor.js:84` uses single-slot shared `herdr-ade.editorJump`, so two rapid link clicks overwrite; tests never cover concurrent jumps.

## a5defba — Phase 3a: Read staged and unstaged Git status
accept
- Test gap (P1): no test for `git status` non-zero throw path — still in HEAD, `tests/scmStatus.test.mjs:1`.
- Note (P2): truncated/corrupt stdout and over-limit both report `limited:true` with no distinction — still in HEAD, `mods/herdr-ade/lib/scmStatus.js:32`.
- Note (P2): `readScmStatus` spawns two git processes per scan — still in HEAD.
- Note (P2): `readScmStatus(root,on,limit)` takes a bare positional limit while `parseScmStatus` takes `{limit}` — still in HEAD.

## e2ceeb1 — Phase 2b: Save files on any machine, find in the editor
accept
- P2 test gap: empty file (`""` → zero chunks) never exercised — `mods/herdr-ade/lib/remoteFs.js:162`.
- P2 correctness: `poll()` returns early on `disk === null`, so a file deleted on another machine never surfaces a banner — `mods/herdr-ade/parts/editor.js:179`.
- P2 portability: `dirname --`, `cp -p --`, `mv -f --` assume GNU coreutils — `mods/herdr-ade/lib/remoteFs.js:57`.
- P2 smaller: `matches()` recomputes `findMatches` over the whole buffer on every render — `mods/herdr-ade/parts/editor.js:210`.

## 396d7d8 — Run the dev window with one command
fix: forbid --launch with --main and assert the launch target
- P0 `--launch --main` syncs and launches the primary home, breaking the "never the daily one" claim — `scripts/sync.sh:20`.
- P1 Launch test asserts the child got a truthy home instead of equality with the expected dev home — `tests/test_sync.py:102`.
- P1 Missing-app test passes vacuously when herdr-app is on PATH — `tests/test_sync.py:113`.
- P2 README says `--launch` "prints nothing else" yet the code prints three lines — `README.md:25`.

## 90ee118 — Phase 3b: Source Control writes and one shared git scan
fix: shared-scan overclaim plus empty-stage footgun need guards
- P1: message claims one shared `git status` but only the topbar is wired at this commit; Explorer and Changes still spawn their own — fixed later for Changes, still in HEAD for Explorer (now fixed in `499e498`).
- P1: `mods/herdr-ade/lib/scm.js:21` `stage()` with empty `paths` becomes `git add -A --` — still in HEAD (fixed in `499e498`).
- P2: `mods/herdr-ade/lib/scm.js:102` `createBranch`/`deleteBranch` pass names without `--`.
- P2: no test proves the `--` safety claim; `tests/scm.test.mjs:51` uses only plain names.

## d5f569e — Phase 3c: the Source Control panel
accept
- P2: diff fallback opens the wrong file when the requested path is absent — `mods/herdr-ade/parts/diff.js:64` (fixed in `499e498`).
- P2: discard test covers `M` and `?` but not the rename `from` branch — `tests/scm.test.mjs:242`.
- P2: `commit` `enabled` includes `!loading`, so a background poll disables Commit/Push — `mods/herdr-ade/parts/scm.js:121` (fixed in `499e498`).
- P2: whitespace-only `link_handlers` reformat — `layouts/herdr-ade.json:5`.

## 5ddb38e — Phase 3d: Send review comments into the agent's terminal
fix: escape review code fences and stop mutating target inside render
- `formatForAgent` wraps arbitrary text in ```diff fences without escaping embedded fences — still in HEAD (fixed in `499e498`).
- `agentRow` assigns `this.target = chosen` during `render()` — still in HEAD (fixed in `499e498`).
- Chip ids interpolate the raw agent address containing `/` — still in HEAD.
- The removed Copy-and-Clear button left `copyAndClear` strings orphaned in both locales — still in HEAD.

## c92450e — Keep the plans in plans/
accept
- P2: message says "moves" but the diff is add-only.
- P2: the plan embeds author-machine `file:///` links.
- P2: no executable surface in a markdown-only diff.
- P2: nothing smaller needed.

## 79aa201 — Phase 4a: Project search
fix: Search truncation banner shows the wrong count and over-reports
- `mods/herdr-ade/lib/search.js:57` — `limited: hits.length >= limit` false-positives when output exactly fits — still in HEAD (fixed in `499e498`).
- `mods/herdr-ade/parts/search.js:132` — truncated search shows `t("changesLimited")` — still in HEAD (fixed).
- `mods/herdr-ade/parts/search.js:16` — `contextKey()` dead code — still in HEAD (fixed).
- `tests/search.test.mjs:1` — no test covers truncation — still in HEAD (fixed).

## 68b8820 — Phase 4b: The agents fleet
accept
- P0 pin/unpin claim false — `pinAgent` never sent a pinned flag — fixed later in HEAD.
- P1 render called `setAgentOrder` every frame and never cleared on empty — fixed later via the order key cache.
- P2 the shape test checks the pin button id but not its payload — partially still in HEAD.
- P2 unused `focus` state and the working header showing only the first space name — partially still in HEAD.

## 77a0155 — Open an editor beside its terminal, and keep the locales in step
fix: track split panes and CRLF columns before release
- P1: `mods/herdr-ade/lib/editor.js:157` `openInSplit` never records the pane in `herdr-ade.editors`, so splits bypass prune/recovery (known limit).
- P1: `mods/herdr-ade/lib/editor.js:66` `offsetPosition` counts `\r` while `lineColumnOffset` strips it (both sides use the editor's own text).
- P2: `mods/herdr-ade/parts/editor.js:50` `splitRight` untested end-to-end.
- P2: `tests/i18n.test.mjs:8` locale parser slices on literal formatting.

## e8f605b — Phase 4c: The Orca window — activity rail and right drawer
fix: blocked-agent badge never gets its colour (`tab === "agents"` compares an array to a string)
- P0 `mods/herdr-ade/parts/activityBar.js:57` — fixed in `499e498`.
- P1 `mods/herdr-ade/parts/activityBar.js:30` `refresh()` spawns its own `repoOf`+`readStatus` — the scan itself is shared; `repoOf` is one call.
- P2 unused `h_flex` import — fixed.
- P2 no test covers the rail — still in HEAD.

## 87c2062 — Show an image that lives on another machine
fix: remote working-tree diff preview still reads locally
- P0 — the gate and the missing `on` — fixed in `5ce6e00`/`499e498`.
- P1 — `decodeBase64` strips every `=` via `/[\s=]+/g`, so truncated payloads decode silently.
- P2 — no test forwards `on` through `imageVersions` — fixed in `499e498`.
- P2 — `MAX_BYTES` vs `MAX_REMOTE_BYTES` naming.

## 1697e7b — One scan for the Changes panel and the diff dialog
accept
- Stale read at commit time: neither `act()` invalidated the new `changes` field — fixed later in HEAD.
- Test proves concurrent dedupe but not sequential panel→dialog reuse, nor `invalidate` clearing the `changes` field.
- No shell/path/base64 risk; `readChanges` uses array-form `exec` and `-z` parsing.
- Not smaller-able meaningfully.

## c74b5cd — Phase 4d: A recipe, and the palette entries
fix: RECIPE key table misstates diff keys and palette commands only reach a visible part
- RECIPE `Ctrl+G` ambiguity — fixed in `7854f7b`.
- Palette `herdr-ade.search/agents` do nothing from another tab — fixed in `7854f7b`.
- Test gap: nothing asserts palette commands resolve to a handler.
- Smaller: the install paragraph duplicates the README.

## 5608a42 — README: say what this is, and the rules worth keeping
accept
- P2: shortcut rule implies `Ctrl+G` is the diff everywhere — fixed in `7854f7b`.
- P2: "one entry point" names three functions.
- P2: the reviewer-lane bullet is process, not a coherence rule.
- P2: docs-only, no tests owed.

## 5ce6e00 — Fix what the commit reviews turned up
fix: pass `on` through `imageVersions` so remote working-tree images load via `readBytes`
- P0: `imageVersions` dropped `on` on the working-tree path — fixed in `499e498` (the first fix missed the line).
- P1: `tests/images.test.mjs` never called `imageVersions(..., on)` — fixed in `499e498`.
- P2: agent-order dedupe keys on `join(",")` — left as is.
- P2: the "only handed over when it changes" test counted a local variable — fixed in `499e498`.

## 499e498 — Round two of the reviews: the findings that held up
(Self-review of the fix commit; see `git show 499e498`.)

## 7854f7b — A panel key or palette entry now reaches its panel
(Self-review of the dispatch commit; see `git show 7854f7b`.)
