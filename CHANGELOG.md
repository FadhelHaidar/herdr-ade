# Changelog

## [0.2.6](https://github.com/FadhelHaidar/herdr-ade/compare/v0.2.5...v0.2.6) (2026-12-29)


### Features

* add file copy, cut, and paste across spaces and machines ([792b8e4](https://github.com/FadhelHaidar/herdr-ade/commit/792b8e4e9d3eb7cf6d9c8bc882ade4432f4af6a6))
* add files undo/redo, transfer progress bar, and focus preservation ([14fbc75](https://github.com/FadhelHaidar/herdr-ade/commit/14fbc75ecc1784e10228896146d0987179251331))


### Bug Fixes

* harden file undo/redo, batch ops, transfer cancel, and editor save ([066f8a5](https://github.com/FadhelHaidar/herdr-ade/commit/066f8a50ab028eacb2984216f4309c213f98b416))

## [0.2.5](https://github.com/FadhelHaidar/herdr-ade/compare/v0.2.4...v0.2.5) (2026-12-28)


### Bug Fixes

* open Diff as a change overview and answer Find on the key release ([596dfbd](https://github.com/FadhelHaidar/herdr-ade/commit/596dfbdf90fd180a4abbfaae683601ada96fc19b))

## [0.2.4](https://github.com/FadhelHaidar/herdr-ade/compare/v0.2.3...v0.2.4) (2026-12-26)


### Bug Fixes

* fix Find wrap-around, Preview gating, split editor close, and retired key migration ([8f2332a](https://github.com/FadhelHaidar/herdr-ade/commit/8f2332a8f19ce618438c3b2c2962389a4d89cff0))

## [0.2.3](https://github.com/FadhelHaidar/herdr-ade/compare/v0.2.2...v0.2.3) (2026-12-23)


### Bug Fixes

* overhaul shortcut routing, focus gating, and keybinding sync ([c738df9](https://github.com/FadhelHaidar/herdr-ade/commit/c738df9060a42e38d10f92003dda4ccaba988c32))

## [0.2.2](https://github.com/FadhelHaidar/herdr-ade/compare/v0.2.1...v0.2.2) (2026-12-21)


### Features

* **ade-tabs:** follow pointer with tab drag ghost and empty origin slot ([e7a4b14](https://github.com/FadhelHaidar/herdr-ade/commit/e7a4b14426e024f5cf8b39a8157792e1e2bf3e8c))

## [0.2.1](https://github.com/FadhelHaidar/herdr-ade/compare/v0.2.0...v0.2.1) (2026-12-20)


### Features

* **ade-tabs:** add drag ghost, drop marker, and keyboard navigation ([cf9b2f3](https://github.com/FadhelHaidar/herdr-ade/commit/cf9b2f373bd4a2018733798bfe825a2a9045f5d2))


### Bug Fixes

* detect WSL distro from hc machine target and init ade-actions menu ([5c54ed4](https://github.com/FadhelHaidar/herdr-ade/commit/5c54ed4ab83b44b5a722f694f3c2275a9879fb1b))

## [0.2.0](https://github.com/FadhelHaidar/herdr-ade/compare/v0.1.0...v0.2.0) (2026-12-19)


### ⚠ BREAKING CHANGES

* namespace shell mods under ade-*, bundle chrome icons, add sync.py and CI

### Features

* add 7 DX features and Finder live preview ([47a08f0](https://github.com/FadhelHaidar/herdr-ade/commit/47a08f0c29d9dee9e2594d154cb3e4104595f4ca))
* **editor:** toggle comments with Ctrl+/ over the selected lines ([682d090](https://github.com/FadhelHaidar/herdr-ade/commit/682d0907f76365fa9049596e0af3079ab8548e0b))
* **files:** create a file or folder from the empty space right-click menu ([64500a9](https://github.com/FadhelHaidar/herdr-ade/commit/64500a9980d5c7e31dc1ffe6a03122c3c5444206))
* **files:** Delete key removes the selected rows ([5acd84d](https://github.com/FadhelHaidar/herdr-ade/commit/5acd84d6181c35572795f83f37107b312edb8e18))
* **files:** dim untracked files and wholly untracked folders ([e73418c](https://github.com/FadhelHaidar/herdr-ade/commit/e73418c60799e5736dffb6dd0c207bb3176a33f6))
* **files:** select several rows and delete, copy, move or drag them ([3c40066](https://github.com/FadhelHaidar/herdr-ade/commit/3c40066870eec279f89c811d813203805bdd408c))
* **files:** Shift+Delete deletes the selection, and take the host's focus command ([5822c11](https://github.com/FadhelHaidar/herdr-ade/commit/5822c1149e5d4e08c0c566441337d51fe8a99753))
* **files:** take files dropped from Explorer, and drag rows out ([09d70e7](https://github.com/FadhelHaidar/herdr-ade/commit/09d70e7c2db99d16068123376a6505735dc87de9))
* **files:** walk the tree with the arrow keys and open with Enter ([4a6bad5](https://github.com/FadhelHaidar/herdr-ade/commit/4a6bad5eb8fd4fb6a8506d89f19d1879136d3735))
* **layout:** flush center pane, and rows that keep their file names ([4d16422](https://github.com/FadhelHaidar/herdr-ade/commit/4d16422db3ee60f4fe3766d7dd8b63f1a7090d84))
* **menu:** open a folder in Zed, and dim an editor that is not installed ([0979cd5](https://github.com/FadhelHaidar/herdr-ade/commit/0979cd5ef48d90546a1a7a71101f31e6613daa70))
* namespace shell mods under ade-*, bundle chrome icons, add sync.py and CI ([fa96d9e](https://github.com/FadhelHaidar/herdr-ade/commit/fa96d9ef788f2e1a2e40e4a9934f16739b531314))
* **pane:** keep the header controls visible and drop the duplicate spinner ([4f6e9f8](https://github.com/FadhelHaidar/herdr-ade/commit/4f6e9f8542162f4cbd57fa60f9a46c3437a0e6a0))
* **panel:** let the right panel squeeze to 220 px ([1982d8a](https://github.com/FadhelHaidar/herdr-ade/commit/1982d8a23b92d35b115ed5d417a10ed3f48b7f20))
* **scm:** a × clears the action message strip ([8dfbd62](https://github.com/FadhelHaidar/herdr-ade/commit/8dfbd62d865d9554e00a95839828daec4af230be))
* **scm:** an empty graph dot means no remote has the commit ([776460e](https://github.com/FadhelHaidar/herdr-ade/commit/776460e1d0b9c725dfa3cdbad95d537c7c0c1ac8))
* **scm:** ring the newest commit a remote has in the graph ([11006d2](https://github.com/FadhelHaidar/herdr-ade/commit/11006d2e541cc1bb13708a1c4577f0c8b144a0fb))
* **scm:** say which repo and branch an empty graph is about ([8ef1308](https://github.com/FadhelHaidar/herdr-ade/commit/8ef13085be216b91d1d935cdce7140e9ab8b8563))
* **scm:** show the commit message and details on hover in the graph ([b023c01](https://github.com/FadhelHaidar/herdr-ade/commit/b023c01ed3a6ea540766afcf33b2c3a011691935))
* **ui:** modernize the interface and give both panel toggles one control ([ad0fbb4](https://github.com/FadhelHaidar/herdr-ade/commit/ad0fbb40f798365ed2714066691d1128573b5883))


### Bug Fixes

* 4px space between project cards with no inline agents ([208341b](https://github.com/FadhelHaidar/herdr-ade/commit/208341b8fb8d8baa27d129148ad2f2b352b2924b))
* add 4pxspace in agent space between projects ([108bc6a](https://github.com/FadhelHaidar/herdr-ade/commit/108bc6a7c77079fb680c6c17b6ebe59b0ab95b64))
* **better-sidebar:** draw the letter tile, not an icon that draws nothing ([798301e](https://github.com/FadhelHaidar/herdr-ade/commit/798301e48e6202a299234afc93dcb8afd090421a))
* **better-sidebar:** lengthen hover card delay to 700ms ([169aedf](https://github.com/FadhelHaidar/herdr-ade/commit/169aedf43d08109964fec19e204155c4ce455871))
* **better-sidebar:** never cache or draw an icon file that is empty ([4e1a373](https://github.com/FadhelHaidar/herdr-ade/commit/4e1a3732d9f70cd26023757af2838a15dced1394))
* **better-sidebar:** stop a monochrome icon from becoming a blank tile ([6afd200](https://github.com/FadhelHaidar/herdr-ade/commit/6afd200899eb8d495c133c441375c80611188e22))
* **diff:** apply a re-targeted Diff from an init loop, not from render ([a16b9df](https://github.com/FadhelHaidar/herdr-ade/commit/a16b9dfecac29c00332570f8a366c9072c417a78))
* **diff:** clear the index before a picked commit ([1a69184](https://github.com/FadhelHaidar/herdr-ade/commit/1a69184afcca0768f22b7155a98bf8c278aa1073))
* **diff:** do not destructure the skipped changes list ([6a1011e](https://github.com/FadhelHaidar/herdr-ade/commit/6a1011e3c2fad92d5a680b96dc66658e8032dc13))
* **diff:** load a re-targeted Diff tab after render, not during it ([64f674e](https://github.com/FadhelHaidar/herdr-ade/commit/64f674ea32beef679d8650a8ccdce92ec91e2b2d))
* **drawer-tabs:** square, full-bleed tab highlight ([4ab6cff](https://github.com/FadhelHaidar/herdr-ade/commit/4ab6cfffafc9fdec883681b9155de328435aac01))
* **editor:** preserve Markdown preview scroll across tab and mode switches ([7237d28](https://github.com/FadhelHaidar/herdr-ade/commit/7237d283213a47dd56c00a07851cb4a6346fdab4))
* **editor:** scroll wide Markdown blocks sideways instead of clipping ([aec898b](https://github.com/FadhelHaidar/herdr-ade/commit/aec898b6a901c48db08b859483d173bf71ec3184))
* **editors:** open the project, not home, when a file tab has the focus ([28f6023](https://github.com/FadhelHaidar/herdr-ade/commit/28f6023d0d5f8a1188f185d94a5c1da2bfcbce74))
* **files:** keep the full poll when no watch is live ([f08ba67](https://github.com/FadhelHaidar/herdr-ade/commit/f08ba67cf68a7029f9fca71df28edeb5cb9ff73b))
* **files:** let a row press bubble so Delete reaches the panel ([fbaa20c](https://github.com/FadhelHaidar/herdr-ade/commit/fbaa20cbf84ff4eef0453df7982039fa5a973114))
* **graph:** tell an unborn branch from a failure by HEAD, not by wording ([0faa425](https://github.com/FadhelHaidar/herdr-ade/commit/0faa425e7bc69f2ca12cf413d022377b34e8399c))
* icon missing ([17048fd](https://github.com/FadhelHaidar/herdr-ade/commit/17048fd00e4e24f9dbcf0c8214ed78d0f7b44ab6))
* **icons:** show the Docker icon for .dockerignore ([248e45d](https://github.com/FadhelHaidar/herdr-ade/commit/248e45d5b93358376fcd6cd6f1a04f46b87178e7))
* **layout:** pin the right panel at 368 px ([85f8f33](https://github.com/FadhelHaidar/herdr-ade/commit/85f8f33dfd1e46d01247927b5e93fd4b1d14a956))
* **live-ports:** give a port to the space that lives in its checkout ([bb8747d](https://github.com/FadhelHaidar/herdr-ade/commit/bb8747d9752b1ec1f7c3c268e25c853ff177786a))
* **menu:** find a Flatpak or Snap editor, and survive a bad agent list ([34f98de](https://github.com/FadhelHaidar/herdr-ade/commit/34f98deb81741d50f18aea407a85bd865bd9c9cf))
* **my-new-menu:** the Terminal row loads mods/workspace-chrome/terminal.svg, the path every other mod uses, instead of a nonexistent icons/shell.svg. ([01c6a40](https://github.com/FadhelHaidar/herdr-ade/commit/01c6a40b69e778ff63626861bfb9f9f8010f31e1))
* **my-tabs:** keep the right panel open across spaces ([501a595](https://github.com/FadhelHaidar/herdr-ade/commit/501a595eb02379c6391f07d52efe71b64b53bc33))
* **my-tabs:** label unnamed tabs with their program, not the position ([71b4f75](https://github.com/FadhelHaidar/herdr-ade/commit/71b4f75c5c87ee31bf131a2a7c8addd43fe66bab))
* **popover:** make hover visible on every popover-rooted row ([788a705](https://github.com/FadhelHaidar/herdr-ade/commit/788a705ef2217c508136171b2b5a92facabf299b))
* **scm:** green for untracked, red only for deletions ([13fdb88](https://github.com/FadhelHaidar/herdr-ade/commit/13fdb8841ddaa0663ea67229cff4bc619a1ee65e))
* **scm:** mark graph and ahead/behind stale only when refs move ([d198480](https://github.com/FadhelHaidar/herdr-ade/commit/d19848066b4db15e0e6678908e3e466795d04c6e))
* **scm:** open the commit hover card after 2s ([6a868fd](https://github.com/FadhelHaidar/herdr-ade/commit/6a868fd3ac8f9af75149786f77bd4830115ed1f7))
* **scm:** send git log a printable format, and show why the graph is empty ([64148ac](https://github.com/FadhelHaidar/herdr-ade/commit/64148acf7113baab59a933ede92f4fc86dea2a9c))
* **scm:** stack the commit buttons instead of clipping at the narrow panel ([a3f8149](https://github.com/FadhelHaidar/herdr-ade/commit/a3f81495a633ceebb852197c482e8f3b15a9abbe))
* **tabs:** switch on mouse press for shortcut-like responsiveness ([2fceb46](https://github.com/FadhelHaidar/herdr-ade/commit/2fceb46ca9adac76c3337bcfb2a18ad547f26654))


### Performance Improvements

* **diff:** one Git round trip to open a changed file in a Diff tab ([d539e12](https://github.com/FadhelHaidar/herdr-ade/commit/d539e121cf280ff2d49ceff8e03699c7da2aab35))
* **files:** refresh expanded folders from watch batches ([cff5699](https://github.com/FadhelHaidar/herdr-ade/commit/cff569971e6b131a279abac3d679454c018cdeee))
* **layout:** consolidate mod blocks and bound idle and session memory ([c9d15ab](https://github.com/FadhelHaidar/herdr-ade/commit/c9d15abeb122e9623a9551be6affcc3dae447d8e))
* **markdown:** chunk prose blocks and drop per-wheel scroll hooks ([0c982e8](https://github.com/FadhelHaidar/herdr-ade/commit/0c982e838d508ceafb0bff6258418597d14ae9ab))
* **repo-cache:** count untracked lines once with one shared cap ([8efab47](https://github.com/FadhelHaidar/herdr-ade/commit/8efab47b5a5d2b1f348433b82608a86a6e9eaa1b))
* **scm:** keep the graph and ahead/behind off the fast tick ([295dfca](https://github.com/FadhelHaidar/herdr-ade/commit/295dfcacb1b43291c891825cb1f4af2e371192be))
