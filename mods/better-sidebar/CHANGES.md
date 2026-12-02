# Changes in this copy

This mod is Better Sidebar 3.0.0 from [munza/herdr-mods](https://github.com/munza/herdr-mods)
(Apache-2.0, see `licenses/` and `THIRD_PARTY.md` at the repository root), modified for the Orca layout.

Modified files:

- `main.js`: registers the `card` and `groups` views.
- `views/spaces.js`: the live-ports plug icon on the branch line; the hover card; repo-row hover buttons
  (fold worktrees, menu, new worktree); one section per machine (bold bar, green dot while connected, a
  rule between machines); folders (`views/groups.js`): any space or repo can be filed, by dragging
  it onto a folder header, beside a row in another folder, onto the take-out or new-folder targets
  shown while dragging, or from the space menu's "Move to folder…"; folders are shared by every
  machine but show under a machine only when they hold its spaces, fold per machine, sum their
  agents when folded, and a drag never leaves its machine; going to a space opens its machine,
  folder and repo; the space menu is `my-menu`;
  agents and their sub-agent trees drawn under each space (header "Agents" switch, which
  hides them), the fold chevron hides a space's worktrees and agents together;
  a moon and "Asleep" on a space the hibernate mod put to sleep; every + (Spaces, a machine's
  header, "New space there") starts the space in its machine's home, not the focused folder.
  It shares its drawn space order, and `agent.next` / `agent.prev` follow that order.
  The list scrolls itself (wheel, a draggable thumb) so it can follow the active space's row.
- `views/panel-toggle.js`: also takes `next-space` / `prev-space`, stepping through spaces in the list's order,
  and `next-agent` / `prev-agent`, stepping through agents as the list draws them (sub-agents under their parent).
- `views/ui.js`: exports `RADIUS`.
- `views/footer.js`: adapted to this layout; "N agents · N need you" while agents show in spaces.
- `views/agents.js`: the agents panel is removed; the file keeps the helpers the spaces list and the footer share (status mark, icon, labels, durations);
  a sub-agent kept as a pane shows only nested under its parent (not also
  as its own row), and clicking it focuses its pane instead of peeking.
- `mod.json`: settings for this layout.
- `git/project-icons.js`: not part of munza's Better Sidebar; it came with the Orca fork and says at
  its top that it was ported from "the paddock" mod. A repo logo is now a raster only (an SVG can be
  an icon set's template and draw nothing at all), no deeper than three path components and not filed
  under `icons`, `templates`, `fixtures`, `vendor` or a vendor-style folder, so a template
  `icon.svg` can no longer become an invisible tile. Every copy is checked on disk afterwards (the
  runtime's `fs.writeFile` can accept a byte array and leave an empty file), and an avatar download
  runs on this computer even when the space lives on another machine, because the file lands in this
  computer's app home. `iconOnDisk` keeps the sidebar from drawing an icon whose file is missing or
  empty; a miss retries in a minute instead of ten.
- `views/spaces.js`: icons chosen by the old rule are dropped once (`repo.icons.rule`) instead of
  being drawn until they age out, so a bad pick becomes the letter tile at the next draw; the space
  menu closes the hover card and the live-ports popup, which used to stay up under the Project
  settings dialog because the host only dismisses a popup on a press beside it.

Removed from the upstream mod: the GitHub PR and issue status (upstream's `git/pr-status.js`, the
PR/issue badges, the hover card's PR and issue sections, and `pull_request_status`).
It needed the `gh` CLI on every machine that hosts a checkout, which the app reaches through a plain
non-login shell; where `gh` was installed per-user the badge could only report a failure.
The sidebar and status bar now show branch, ahead/behind and ports only.

Added files: `views/card.js`, `views/groups.js`, `views/space-agents.js`, `views/space-nav.js`, `git/project-icons.js`, and icons
(`bot`, `moon`, `copy`, `ellipsis`, `external`, `folder`, `folder-plus`, `panel-bottom`, `plug`).
Removed: `mod.schema.json`, `icons/sliders.svg`, and with the PR status `git/pr-status.js` and the icons
`closed`, `draft`, `github`, `issue`, `issue-closed`, `merged`, `pull-request`.
