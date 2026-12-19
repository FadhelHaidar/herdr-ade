// The editors the new menu offers, and how this computer is asked which of them exist.
// A Linux Flatpak or Snap install registers its URL scheme without a CLI on PATH, so the
// scheme itself is probed too (xdg-mime) and those rows stay usable.

export const EDITORS = [
  { id: "vscode", mod: "ade-open-vscode", name: "Open in VS Code", icon: "mods/ade-open-vscode/vscode.svg", tint: true },
  // The Zed logo is a brand mark in its own colour, so it is an asset (image), not a tinted glyph.
  { id: "zed", mod: "ade-open-zed", name: "Open in Zed", icon: "mods/ade-open-zed/zed.svg", tint: false },
];

// One script prints the id of every editor found: the CLI on PATH, the registered URL
// scheme (Windows, and Linux through xdg-mime), or the app bundle (macOS, where the CLI is
// a separate install).
export const probeScript = (windows) => (windows
  ? [
      "if (Get-Command code -ErrorAction SilentlyContinue) { 'vscode' }",
      "if (Get-Command zed -ErrorAction SilentlyContinue) { 'zed' }",
      "if (Test-Path 'Registry::HKEY_CLASSES_ROOT\\vscode') { 'vscode' }",
      "if (Test-Path 'Registry::HKEY_CLASSES_ROOT\\zed') { 'zed' }",
    ]
  : [
      // `found_*` keeps the scheme query off a machine whose answer is already known.
      'found_vscode=""; found_zed=""',
      'if command -v code >/dev/null 2>&1; then echo vscode; found_vscode=1; fi',
      'if command -v zed >/dev/null 2>&1 || command -v zeditor >/dev/null 2>&1; then echo zed; found_zed=1; fi',
      'if [ -d "/Applications/Visual Studio Code.app" ] || [ -d "$HOME/Applications/Visual Studio Code.app" ]; then echo vscode; found_vscode=1; fi',
      'if [ -d "/Applications/Zed.app" ] || [ -d "$HOME/Applications/Zed.app" ]; then echo zed; found_zed=1; fi',
      'if [ -z "$found_vscode" ] && command -v xdg-mime >/dev/null 2>&1 && [ -n "$(xdg-mime query default x-scheme-handler/vscode 2>/dev/null)" ]; then echo vscode; fi',
      'if [ -z "$found_zed" ] && command -v xdg-mime >/dev/null 2>&1 && [ -n "$(xdg-mime query default x-scheme-handler/zed 2>/dev/null)" ]; then echo zed; fi',
    ]).join("\n");

// What the probe printed -> { vscode: boolean, zed: boolean }.
export function editorsFrom(stdout) {
  const found = new Set(String(stdout).split(/\r?\n/).map((line) => line.trim()));
  return Object.fromEntries(EDITORS.map((e) => [e.id, found.has(e.id)]));
}
