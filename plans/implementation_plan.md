# Herdr ADE (`herdr-ade`) — Orca & VS Code-Style Layout & Mod Plan

## Goal Description

Build **`herdr-ade`**, a custom `herdr-app` layout and multi-part mod that transforms Herdr into an **Agent Development Environment (ADE)** combining **Orca's** agent-centric workflow (worktree fleet, live changes tracker, diff annotations fed back to agents) with **VS Code's** core coding ergonomics (activity bar, file explorer, editable code tabs/splits, full Git Source Control tab, and project-wide search).

Rather than building from scratch, this plan evaluates existing gallery & locally installed layouts/mods and recommends **forking and patching `2code`** (already installed at [2code.json](file:///mnt/c/Users/FADHELH/.config/herdr-app/layouts/2code.json) and [mods/2code](file:///mnt/c/Users/FADHELH/.config/herdr-app/mods/2code/main.js)) inside your dedicated workspace [herdr-ade](file:///home/fadhelh/extensions-herdr/herdr-ade), synced cleanly into `/mnt/c/Users/FADHELH/.config/herdr-app/`.

---

## Tech Stack & Herdr Architecture

Based on [AGENTS.md](file:///mnt/c/Users/FADHELH/.config/herdr-app/AGENTS.md), [herdr.d.ts](file:///mnt/c/Users/FADHELH/.config/herdr-app/herdr.d.ts), and [gpui-kit.d.ts](file:///mnt/c/Users/FADHELH/.config/herdr-app/gpui-kit.d.ts), `herdr-app` mods do **not** use Electron, HTML/CSS, Node.js, or Monaco/CodeMirror. Everything runs natively on GPU via Rust/GPUI:

| Layer | Technology | Details & Constraints |
|---|---|---|
| **Host Application** | **Herdr (`herdr-app`)** — Rust + GPUI | Native GPU-rendered desktop app (`herdr-app.exe` on Windows). Hot-reloads layout JSON & mod JS on save (~1s). |
| **Terminal / Agent Backend** | **`herdr-core` (`hc`)** | Manages persistent PTYs, coding agents (OSC 7501 status), and remote machines (your active spaces run on the `wsl` machine). |
| **Window Structure** | **JSON Layout Tree** (`layouts/<name>.json`) | Declarative tree of `row`, `column`, `stack`, `block`, `floating` nodes, pane headers, themes, fonts, and `link_handlers`. |
| **Mod Runtime** | **Embedded QuickJS (ES Modules `.js`)** | Standard JS ESM with zero build step required. No DOM, no Node APIs, no `setTimeout` (uses `cx.timer` / `cx.spawn`), no cross-mod JS imports. |
| **UI Primitives** | **`gpui-kit` & `gpui-base`** | Chained GPUI builders (`div()`, `h_flex()`, `v_flex()`, `svg()`, `image()`), native `EditorState`/`Editor`, `InputState`/`Input`, `TextareaState`/`Textarea`, `TextView.markdown`, `v_virtual_list`, `Scrollbar`, `ScrollHandle`. |
| **System & Git Bridge** | **`herdr` Host Module** | `exec(cmd, args, { cwd, on })` (runs `git`, `rg`, `gh` locally or on `wsl`), `hc(args)`, `readTextFile(path, { on })`, `writeTextFile` (local-only), `watchFolder` (local-only), `shared()`/`setShared()`, `openOverlay()`, `localStorage`, `fs/promises` (read home, write under `appHome()`). |
| **Terminal Link Bridge** | **`link.js` (`handleLink`)** | Intercepts `Ctrl+Click` on file paths (`path:line:col`) in agent terminals to jump directly into the ADE editor. |
| **Keybindings** | **`keys.json`** | Scoped bindings (`global`, `layout:herdr-ade`, `mod:herdr-ade`, `terminal`) routed to `nextCommand()`. |

### Key Platform Capabilities & Windows Host ↔ Linux/WSL2 Bridge

> [!IMPORTANT]
> **Environment Split — `herdr-app.exe` (Windows Host) ↔ Dev Runtime & Spaces (Linux / WSL2):**
> `herdr-app.exe` renders the UI natively on **Windows** (`C:\Users\FADHELH\.config\herdr-app\`, mounted in WSL at `/mnt/c/Users/FADHELH/.config/herdr-app/`), while your development workspace and active Herdr spaces run inside **Linux (WSL2)** (`space.machine === "wsl"` in [view.json](file:///mnt/c/Users/FADHELH/.config/herdr-app/view.json)).
>
> Because `2code` was primarily authored for single-machine macOS/Linux setups, patching it for **Windows GUI + Linux/WSL runtime** requires six explicit bridge fixes:
>
> | Area | Problem in Stock `2code` | `herdr-ade` Bridge Solution |
> |---|---|---|
> | **File Saving (`on: "wsl"`)** | `writeTextFile()` is local-only, so `editor.js` hardcodes `readonly = Boolean(this.on)` — every WSL file is read-only. | `lib/remoteFs.js` writes atomically on `{ on }` via `exec("sh", [...], { on })` using base64 payload + SHA-256 optimistic lock check + temp-file `mv`, returning a conflict signal if an agent modified the file first. |
> | **Live File & Git Refresh** | `watchFolder()` is local Windows-only; `2code` falls back to a flat 10s poll on WSL, feeling sluggish during agent edits. | `lib/repoCache.js` uses **agent-aware adaptive polling** on remote/WSL spaces: ~2.5s while any agent in the active space is `working`, immediate refresh on `working → done/idle`, backing off to 10s when idle and pausing when `window()?.active === false`. |
> | **Window Controls** | `"titlebar": "none"` without Windows buttons (`window().buttons`), leaving no min/max/close buttons on Windows. | `parts/topbar.js` renders vector Windows minimize / maximize-restore / close controls using `window.minimize`, `window.maximize`, `window.close` (matching shipped `mods/tabs`). |
> | **Image Preview & Diff** | `editor.js` and `lib/changes.js` skip remote images (`!this.on`) and shell out to Unix `cp`/`mkdir`/`sh` locally on Windows. | Fetch remote/WSL image bytes (capped at 5 MiB) via `exec("base64", ...)` and write to `${appHome()}/mods/herdr-ade/.cache/` via `fs/promises` (pure cross-platform JS, zero local `cp`/`sh`). |
> | **Open in External IDE / Explorer** | `topbar.js` hides "Open in…" & Reveal when `on` is set; `openIn.js` runs Unix `sh -c command -v` on Windows. | On `on: "wsl"`, detect & launch WSL-aware tools (`code`, `cursor`, `orca-ide` via `{ on: "wsl" }`, plus Windows Explorer via `wslpath -w` → `explorer.exe`). On local Windows, use `where.exe` instead of `sh`. |
> | **Dev & Hot-Reload Loop** | Editing directly in `%USERPROFILE%\.config\herdr-app\` mixes source control with live runtime state. | Develop & version-control on fast Linux FS in [herdr-ade](file:///home/fadhelh/extensions-herdr/herdr-ade), then run `./scripts/sync.sh` to copy into `/mnt/c/Users/FADHELH/.config/herdr-app/`, triggering Windows `herdr-app.exe` live hot-reload (~1s). |

> [!NOTE]
> **Native Editor Scope (`EditorState`):**
> Herdr's built-in `EditorState` supports syntax highlighting, line numbers, brace folding, soft wrap, configurable tab size, programmatic selection (`selected_range` / `set_selected_range` / `replace`), and undo/redo. It does **not** include a full LSP (no autocomplete/go-to-definition). We can add **Find-in-File**, **Go-to-Line**, **Auto-Save**, **Soft-Wrap toggle**, and **Terminal Ctrl-Click Jump-to-Line** on top of `EditorState`.

---

## Starting Point Evaluation (Gallery & Local Mods)

| Candidate | Already Built | Gaps for Orca / VS Code Feel | Verdict |
|---|---|---|---|
| **`2code`** (`AkaraChen/2code`) — *locally installed* | Single-mod multi-part architecture (`props.part`); Projects + Git Worktrees sidebar; Material file icons + File CRUD; Native `EditorPart` (tabs, dirty state, crash recovery, Markdown split/preview, images); Changes panel + Full Split/Unified Diff dialog + Review comment queue + History; Quick File Finder (`Ctrl+Shift+K`); Branch Switcher; `gh` PR chip. | Remote/WSL files forced read-only; no true Git Staged vs. Unstaged sections (checkbox-only); no pull/fetch/stash/amend/branch-create; review comments only copy to clipboard (no direct `hc send` to agent); no project-wide `rg` search; no dedicated Agents fleet view; missing Windows titlebar buttons (`window().buttons`); Unix-only local image caching (`cp`/`sh`); no terminal `link.js` jump-to-editor; no split-pane editor beside terminal. | **Recommended Starting Point (~75% complete)** |
| **`herdr-mIDE`** (`SOUMITRO-SAHA/herdr-mIDE`) | Lightweight; Files tree, Changes panel with tri-state staging & branch create/delete, Editor pane with Markdown preview. | Split across separate mods (harder to share git/UI/icon helpers); lacks Worktree sidebar, split-diff dialog, review comment queue, quick file finder, and PR integration. | Good reference for branch create/delete & staging UX, weaker base than `2code`. |
| **Shipped `main` + `better-files` + `herdr-gitview` / `herdr-reviewr`** | Native Herdr `spaces` + `agents` sidebar, native Windows controls, `better-files` gutter hunks. | `better-files` is intentionally read-only; stitching 4–5 separate mods duplicates git polling & state without shared JS imports. | Higher integration friction; good reference for `repoStatus` dedupe & Windows controls. |

---

## Architecture Overview

```mermaid
flowchart LR
  subgraph Window["herdr-app Window (layouts/herdr-ade.json)"]
    direction LR
    AB["Activity Rail (44px)\nWorktrees | Files | SCM | Search | Agents"]
    LP["Left Panel (280px, stack)\nWorktrees & Agents | Explorer | Source Control | Search"]
    subgraph Center["Center Workspace (flex 1)"]
      TB["Topbar + Window Controls\nProject | Branch | PR | +/- Stats | Layout Toggles"]
      TABS["Unified Tab Strip\nAgent Terminals + Editable File Tabs + Split Toggle"]
      MAIN["Active Tab Panes\nLive Terminals <-> Split Editor Panes"]
    end
    RP["Right Drawer (340px, toggleable)\nOrca Changes Tracker + Quick Diff + Review Queue"]
  end

  subgraph Core["herdr-core (hc) on Windows + WSL"]
    AGENTS["Coding Agents (Claude, Codex, Pi)"]
    GIT["git / rg / gh via exec(..., { on })"]
    FS["Local writeTextFile + Remote Atomic Save"]
  end

  Window <-->|"herdr API + shared()"| Core
  AGENTS -->|"Ctrl+Click link.js"| MAIN
  RP -->|"hc send review comments"| AGENTS
```

---

## Locked-In Design Decisions

> [!NOTE]
> These architectural choices are now locked in for execution:
> - **Baseline & Language:** Fork and patch `2code` into a standalone `herdr-ade` layout/mod using **plain ES Module JavaScript (`.js`) + `jsconfig.json`** (zero build step, instant hot-reload, gallery-compatible; native Rust/GPUI handles all rendering).
> - **Window Geometry — Orca 3-Column ADE:**
>   - **Left:** `44px` Activity Bar + collapsible Left Panel (`260px` stack: **Worktrees & Projects** | **File Explorer** | **Project Search** | **Agents Fleet**).
>   - **Center:** Workspace Topbar (with OS-adaptive window buttons, Project, Branch, Sync, PR, Diff stats) + Unified Tab Strip (Agent Terminals + Editable File Tabs) + Active Panes (supports splitting an Editor pane right beside an Agent terminal).
>   - **Right:** Toggleable **Changes Tracker & Source Control Drawer** (`360px`) with mode switch between **VS Code Source Control (Staged / Unstaged)** and **Orca All-Changes (vs. `HEAD`)**, inline diff preview, and expandable full-screen Split/Unified Diff + Review Queue (`hc send` directly to active agent).
> - **Editor Ergonomics:** Open files in tabs by default (Shift-click or toolbar button to split beside the focused agent); `Ctrl+S` save by default with an in-toolbar **Auto-Save toggle** (~800ms debounce, persisted in `localStorage`) for Orca-style editing.
> - **Cross-OS & Multi-Machine Portability:** Works on Windows, macOS, and Linux clients across **any** `herdr-core` connection (`local`, `wsl`, SSH, cloud VMs, `--via` transports) — nothing hardcoded to WSL.
> - **Detached Dev Testing:** `./scripts/sync.sh` defaults to a detached `HERDR_APP_HOME` (`herdr-app-dev`) so development never disrupts your daily-driver Herdr window; `./scripts/sync.sh --main` promotes verified builds to your main config.

---

## Proposed Changes

All development will live cleanly in [herdr-ade](file:///home/fadhelh/extensions-herdr/herdr-ade) as a standalone, gallery-ready Herdr layout repository, with a cross-platform sync script that deploys to your detached dev instance (`herdr-app-dev`) by default and promotes to your main Herdr config only with `--main`.

### 1. Repository & Sync Scaffolding (`/home/fadhelh/extensions-herdr/herdr-ade`)

#### [NEW] `herdr-ade/scripts/sync.sh`
- Auto-detects target Herdr config directory (`$HERDR_APP_HOME`, or defaults to detached `herdr-app-dev` on Windows/WSL/macOS/Linux; `--main` targets the primary `herdr-app` config).
- Copies `layouts/herdr-ade.json`, `themes/herdr-ade-*.json`, and `mods/herdr-ade/` cleanly (excluding `.cache/`).
- Safely merges `layout:herdr-ade` and `mod:herdr-ade` keybindings into `<target>/keys.json` (with automatic timestamped backup before merging).
- Prints exact Windows/macOS/Linux launch & `herdr-app check` commands for the detached `HERDR_APP_HOME` window.

#### [NEW] `herdr-ade/layouts/herdr-ade.json`
- Forked from [2code.json](file:///mnt/c/Users/FADHELH/.config/herdr-app/layouts/2code.json) into the **Orca 3-Column ADE** tree:
  - Renamed mod references (`"mod": "herdr-ade"`).
  - `"link_handlers": ["herdr-ade"]` so `Ctrl+Click` on `file:line:col` in any terminal opens directly in the ADE editor.
  - Node tree:
    - Left: `activity-bar` (`44px`) + `left-panel` (`260px` stack: `worktrees`, `files`, `search`, `agents`, collapsible via `Ctrl+Shift+B`)
    - Center: `topbar` (`46px`, `window_drag: true`) + `tabs` (`34px`) + `main` (`{ "tab": "active" }`)
    - Right: `right-drawer` (`360px`, toggleable via `Ctrl+Shift+G` or topbar diff chip: `scm` — Source Control & Orca Changes Tracker)
  - Light/dark theme pair (`herdr-ade-dark`, `herdr-ade-light`) cloned from `2code-dark`/`2code-light` and tuned for high-contrast diff/status badges.

---

### 2. Core Library Upgrades (`herdr-ade/mods/herdr-ade/lib/`)

#### [NEW] `lib/remoteFs.js` — Remote/WSL-Safe Read & Atomic Write
- Unifies local (`writeTextFile`) and remote/WSL (`exec(..., { on })`) saving:
  ```js
  // Conceptual flow for remote save (WSL / SSH):
  // 1. Compute SHA-256 of expected snapshot (or pass expected content length/hash)
  // 2. Encode payload as base64 (safe for binary/UTF-8/quotes/newlines)
  // 3. Run atomic script via exec("sh", ["-c", ..., path, expectedSha, b64], { on })
  //    - Verifies current file sha256 === expectedSha (prevents clobbering agent edits!)
  //    - Writes to temp file in same directory + mv (atomic rename)
  //    - Returns exit 409 on conflict so EditorPart shows the Conflict/Reload banner
  ```
- Fixes Windows-host local operations (`copyToCache`, `mkdir`) by using `fs/promises` instead of Unix `cp`/`mkdir`/`sh`.

#### [NEW] `lib/repoCache.js` — Deduplicated Git Polling & Window-Active Backoff
- Adopts Herdr's shipped `repoStatus` pattern from [mods/files/main.js](file:///mnt/c/Users/FADHELH/.config/herdr-app/mods/files/main.js#L7-L48):
  - Shares in-flight `git status` scans across Explorer, Source Control, Topbar, and Changes Tracker so 4 panels don't spawn redundant `git` processes on WSL.
  - Pauses polling when `window()?.active === false` and applies adaptive backoff if a repo's `git status` is slow.

#### [MODIFY] `lib/git.js` & `lib/changes.js` — True Git Source Control Operations
- Extend `readChanges()` to parse **both index (`X`) and working-tree (`Y`) columns** from `git status --porcelain=v1 -z`:
  - Returns `{ staged: FileChange[], unstaged: FileChange[], untracked: FileChange[], conflicts: FileChange[], hasHead, limited }`.
- Add full Source Control primitives:
  - `stageFile(root, on, path)` / `unstageFile(root, on, path)` / `stageAll` / `unstageAll`
  - `fileDiff(root, on, file, { staged, hasHead })` — supports `git diff --cached` (staged) vs. working-tree diff (unstaged) vs. `HEAD` (Orca combined view)
  - `commitStaged(root, on, summary, body, { amend })` — commits staged files (or auto-stages all if none staged, matching VS Code's smart commit behavior)
  - `aheadBehind(root, on)` — returns `{ ahead, behind, upstream }`
  - `pull(root, on)` / `fetch(root, on)` / `push(root, on)`
  - `createBranch(root, on, name, base)` / `deleteBranch(root, on, name)`
  - `sendToAgent(terminalAddress, promptText)` — wraps `hc(["send", address, promptText])` for one-click review feedback!

#### [MODIFY] `lib/editor.js` — Tab & Split-Pane Editor Opening + Jump-to-Line
- Support opening files either as a **tab** (`tab.new { mod: "herdr-ade", props: { part: "editor", ... } }`) OR as a **side-by-side split pane** (`pane.split { direction: "right", mod: "herdr-ade", props: { part: "editor", ... } }`).
- Support passing `line` and `column` props (and updating via `shared("herdr-ade.editorJump")`) so clicking a search result, git change, or terminal link jumps straight to the target line via `EditorState.set_selected_range(...)`.

---

### 3. UI Parts & Orca / VS Code Features (`herdr-ade/mods/herdr-ade/parts/`)

#### [NEW] `parts/activityBar.js` — VS Code Activity Bar
- Vertical `44px` icon rail with live badges:
  1. **Worktrees / Projects** (with aggregate agent status dot: blocked/working/done)
  2. **File Explorer**
  3. **Source Control** (badge showing total changed file count)
  4. **Project Search** (`rg`)
  5. **Agents Fleet** (badge showing active/blocked agent count)
- Bottom buttons: Toggle Right Changes Drawer, Diff Overlay (`Ctrl+Shift+G`), Settings.

#### [MODIFY] `parts/topbar.js` — Windows Controls + Orca Workspace Header
- Add native Windows window buttons (`window().buttons` → `window.minimize`, `window.maximize` with restore icon, `window.close`) modeled on shipped `mods/tabs`, fixing the missing buttons in `2code`.
- Show current Project, clickable Branch switcher, Git ahead/behind sync chip (`↓0 ↑2`), PR status chip, `+add / -del` diff badge (toggles Right Changes Tracker), and Quick Split Editor button.

#### [MODIFY] `parts/editor.js` — Full WSL-Writable Editor + Orca Polish
- Remove `this.readonly = Boolean(this.on)` — enable editing on **both local and `wsl`/SSH machines** via `lib/remoteFs.js` (keeping an explicit read-only lock toggle if the user wants it).
- Add **Find-in-File bar (`Ctrl+F`)** with match count + next/prev jump using `EditorState.set_selected_range`.
- Add **Go-to-Line (`Ctrl+G`)** inline prompt.
- Add **Soft-Wrap toggle**, **Auto-Save toggle** (persisted in `localStorage`), **Open Diff for this file**, and **Split Right / Open Beside Terminal** toolbar actions.
- Keep `2code`'s strengths: unsaved dot, crash recovery cache, external-edit conflict banner (essential when an AI agent edits the same file you have open!), Markdown Edit/Split/Preview, and Image Viewer.

#### [NEW] `parts/scm.js` — VS Code-Style Source Control Panel + Orca Changes Tracker
- Mode switch at top: **Source Control (Staged / Unstaged)** vs. **All Changes (Orca combined view against HEAD)**.
- **Commit Box:** Summary input, optional description textarea, **Commit** / **Commit & Push** / **Amend** toggle, plus **Fetch / Pull / Push** action row with ahead/behind counts.
- **Grouped File Sections:**
  - `Merge Conflicts` (if any)
  - `Staged Changes` (each row has Open File, View Diff, Unstage `-`)
  - `Changes` (each row has Open File, View Diff, Discard ↩ with arm-confirm, Stage `+`)
- **Inline Diff Preview** at the bottom of the panel (or click Expand to open the full-screen Split/Unified Diff overlay).

#### [MODIFY] `parts/diff.js` & `parts/review.js` — Orca Annotated Diff → Agent Feedback Loop
- Keep `2code`'s unified/split diff viewer, commit history tab, and line-range commenting.
- Upgrade `parts/review.js` so users can:
  - Pick a target running agent in the current space (defaults to the space's active/focused agent from `agents()`).
  - Click **"Send to Agent"** → executes `hc(["send", agentAddress, formattedReview])` directly into the agent terminal, plus **"Copy for Agent"** fallback.
- Add **"Open in Editor"** button on any diff header to jump straight into editing that file at the selected line.

#### [NEW] `parts/search.js` — Project-Wide Text Search (`rg` / `git grep`)
- Fast debounced search across the active space's repo using `exec("rg", ["--vimgrep", "--smart-case", ...], { cwd, on })` with automatic fallback to `git grep -n`.
- Grouped results by file with line numbers and matched snippets; clicking a result opens the file in the editor and jumps to that exact line.

#### [NEW] `parts/agents.js` — Orca-Style Live Agents Fleet Panel
- Lists all agents across spaces (including sub-agents via `terminals()` parent links), grouped by status (`Blocked / Needs You`, `Working`, `Done`, `Idle`), calling `setAgentOrder(...)` so `Alt+Up`/`Alt+Down` follow the panel order.
- One-click focus, peek (`terminal.peek`), pin (`terminal.pin`), interrupt, or spawn new agent from `knownAgents({ on })`.

#### [NEW] `link.js` & `mod.json` — Terminal File Link Handler (Orca-Style `Ctrl+Click`) + Command Palette
- `mod.json`: declares `"focusable": true`, `"link_handlers": [{ "kind": "file", "pattern": ".*" }]`, and `"palette"` entries (`Herdr ADE: Find File`, `Herdr ADE: Git Diff & Review`, `Herdr ADE: Project Search`, `Herdr ADE: Switch Branch`).
- `layouts/herdr-ade.json`: registers `"link_handlers": ["herdr-ade"]` on the root node.
- `link.js`: exports `async function handleLink({ link, source })` so `Ctrl+Click` (`Cmd+Click` on macOS) on any file link in a terminal opens directly inside `herdr-ade`'s editor:
  - **Handles local AND remote/WSL/SSH terminals:** Herdr sets `link.path = null` for remote terminals (including `wsl`), while preserving `link.raw` and parsed 1-based `link.line` / `link.column` (covering `:42`, `:42:10`, `:5-12`, `#L5`, `#L5-L12`). `link.js` falls back to parsing `link.raw` whenever `link.path` is `null`.
  - **Smart path resolution:** Resolves absolute paths, `file://` URIs, `~/` paths, `source.cwd`-relative paths, and git-repo-root-relative paths (e.g., `src/foo.ts:42:10` from `tsc`/`vitest`/`rg`/`git diff` output when in a subdir) on `{ on: source.machine }`.
  - **File vs. Folder handling:** Verifies existence on `{ on: source.machine }`; opens files in the ADE editor (reusing existing open tab or splitting beside the terminal) and jumps/selects `line:column` via `EditorState.set_selected_range(...)`. If the clicked path is a folder, reveals/expands it in the Files explorer. Returns `"pass"` only if unresolved so Herdr falls back to the OS opener on local terminals.

---

## Phased Execution Roadmap

1. **Phase 1 — Fork, Rename & Platform Baseline:** Scaffold [herdr-ade](file:///home/fadhelh/extensions-herdr/herdr-ade), clone `2code` as clean base, rename namespaces (`2code.*` → `herdr-ade.*`), add `scripts/sync.sh`, add Windows titlebar controls, fix local Windows file ops, and verify `herdr-ade` loads cleanly in Herdr alongside `2code`.
2. **Phase 2 — Remote/WSL Writable Editor & Terminal Links:** Implement `lib/remoteFs.js` (atomic WSL/SSH save with conflict check), upgrade `parts/editor.js` (editable WSL files, Find-in-File, Go-to-Line, soft-wrap, auto-save toggle, split-beside-terminal), and add `link.js` (`Ctrl+Click` file paths from agent output).
3. **Phase 3 — VS Code Source Control & Orca Changes/Review Loop:** Implement `lib/repoCache.js`, upgrade `lib/changes.js` (staged vs. unstaged, pull/fetch/amend/branch-create), build `parts/scm.js` (Source Control + Orca Changes Tracker), and wire direct `hc send` review feedback in `parts/review.js`.
4. **Phase 4 — Activity Bar, Project Search & Agents Fleet:** Add `parts/activityBar.js`, `parts/search.js` (`rg` / `git grep`), and `parts/agents.js`, finalize `layouts/herdr-ade.json` + `keys.json` + `RECIPE.md` + `preview.png`.

---

## Verification Plan

### Automated / CLI Checks
1. **Linux / WSL Validation (runs directly in this runtime):**
   - JS syntax check across all `.js` modules in `mods/herdr-ade/`:
     ```bash
     find /home/fadhelh/extensions-herdr/herdr-ade/mods/herdr-ade -name '*.js' -print0 | xargs -0 -n1 node --check
     ```
   - JSON validation (`layouts/herdr-ade.json`, `mod.json`, `themes/*.json`, `keys.json`):
     ```bash
     python3 -c 'import json, glob; [json.load(open(f)) for f in glob.glob("/home/fadhelh/extensions-herdr/herdr-ade/**/*.json", recursive=True)]'
     ```
   - Unit tests for pure logic (`lib/changes.js` porcelain/diff parsers, `lib/remoteFs.js` conflict lock script, `parts/finder.js` fuzzy scoring) via `node --test`.
   - Sync to the detached dev config (`./scripts/sync.sh`) and inspect `<herdr-app-dev>/*.error` to confirm zero layout/key/mod parse errors after live hot-reload.
2. **Detached Dev Window Validation (run from Windows PowerShell using `HERDR_APP_HOME`, or macOS/Linux terminal):**
   ```powershell
   $env:HERDR_APP_HOME = "$env:USERPROFILE\.config\herdr-app-dev"
   herdr-app check "$env:HERDR_APP_HOME\mods\herdr-ade"
   herdr-app status
   herdr-app do layout.switch --name herdr-ade
   herdr-app shot "$env:HERDR_APP_HOME\herdr-ade-shot.png"
   ```

### Manual Verification in Detached Dev Herdr Window
1. **Layout & Window Chrome:** Launch the detached `herdr-app-dev` window, switch to `herdr-ade` (`Ctrl+Shift+L`), verify Windows/Linux min/max/close buttons work, the Orca 3-column panels resize/toggle smoothly, and no `*.error` files appear in `%USERPROFILE%\.config\herdr-app-dev\`.
2. **Remote/WSL & Local File Editing + Conflict Safety:** Open a file in a `wsl` (or SSH/local) space, edit and save (`Ctrl+S` and Auto-Save toggle), verify the file updates with `git diff`. Modify the same file from a terminal while unsaved edits exist in the editor, confirm the Conflict/Reload banner appears without data loss.
3. **Source Control & Changes Loop:** Stage individual files, unstage, commit staged only, verify `git log -1 --stat`, test pull/push/ahead-behind indicators, and create/switch a branch.
4. **Orca Agent Review Loop:** Open the Diff dialog, select changed lines, add 2 review comments, click **Send to Agent**, and confirm the formatted review arrives in the active agent terminal.
5. **Terminal Links & Search:** `Ctrl+Click` a `path/to/file.js:25` link printed in a terminal and confirm it opens in `herdr-ade`'s editor at line 25; run a repo search in the Search panel and jump to a match.
6. **Visual Inspection:** Capture a screenshot via `herdr-app shot` to verify spacing, contrast in light/dark themes, and zero layout clipping.
