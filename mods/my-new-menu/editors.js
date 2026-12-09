// The editors the new menu offers, and how this computer is asked which of them exist.
// shortcut: a Linux Flatpak/Snap install registers zed:// without a CLI, so it reads as
// missing; add a CLI shim (or open it from Zed once) when that is the install you have.

export const EDITORS = [
  { id: "vscode", mod: "open-vscode", name: "Open in VS Code", icon: "mods/open-vscode/vscode.svg", tint: true },
  // The Zed logo is a brand mark in its own colour, so it is an asset (image), not a tinted glyph.
  { id: "zed", mod: "open-zed", name: "Open in Zed", icon: "mods/open-zed/zed.svg", tint: false },
];

// One script prints the id of every editor found: the CLI on PATH, the registered URL
// scheme (Windows), or the app bundle (macOS, where the CLI is a separate install).
export const probeScript = (windows) => (windows
  ? [
      "if (Get-Command code -ErrorAction SilentlyContinue) { 'vscode' }",
      "if (Get-Command zed -ErrorAction SilentlyContinue) { 'zed' }",
      "if (Test-Path 'Registry::HKEY_CLASSES_ROOT\\vscode') { 'vscode' }",
      "if (Test-Path 'Registry::HKEY_CLASSES_ROOT\\zed') { 'zed' }",
    ]
  : [
      "if command -v code >/dev/null 2>&1; then echo vscode; fi",
      "if command -v zed >/dev/null 2>&1 || command -v zeditor >/dev/null 2>&1; then echo zed; fi",
      'if [ -d "/Applications/Visual Studio Code.app" ] || [ -d "$HOME/Applications/Visual Studio Code.app" ]; then echo vscode; fi',
      'if [ -d "/Applications/Zed.app" ] || [ -d "$HOME/Applications/Zed.app" ]; then echo zed; fi',
    ]).join("\n");

// What the probe printed -> { vscode: boolean, zed: boolean }.
export function editorsFrom(stdout) {
  const found = new Set(String(stdout).split(/\r?\n/).map((line) => line.trim()));
  return Object.fromEntries(EDITORS.map((e) => [e.id, found.has(e.id)]));
}
