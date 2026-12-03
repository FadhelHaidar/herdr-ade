// Reading a space's checkout from Git, with no view state.
import { exec } from "herdr";

const norm = (path) => String(path ?? "").replace(/\\/g, "/");
const basename = (path) => norm(path).replace(/\/+$/, "").split("/").pop();

// The first terminal defines a space's checkout, not whichever pane is focused.
// Pass a panes() snapshot: each API call copies the full pane list.
export function spaceFolder(space, paneList) {
  const tabIDs = new Set((space.tabs ?? []).map((tab) => tab.id));
  return paneList.find((pane) => tabIDs.has(pane.tab) && pane.cwd)?.cwd || space.folder;
}

export const checkoutKey = (space, paneList) =>
  JSON.stringify([space.machine ?? null, spaceFolder(space, paneList)]);

// Branch, ahead/behind and repository, or null if this isn't a repository.
// Throws when Git couldn't be asked, so the caller keeps what it knew.
// Uses ref-only Git reads (0 working-tree lstat() calls) and skips rev-list
// when `includeAheadBehind` is false (inactive spaces).
export async function readCheckout(cwd, on, { includeAheadBehind = true } = {}) {
  const [meta, ab] = await Promise.all([
    exec(
      "git",
      ["--no-optional-locks", "rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir", "--symbolic-full-name", "HEAD"],
      { cwd, on },
    ),
    includeAheadBehind
      ? exec("git", ["--no-optional-locks", "rev-list", "--left-right", "--count", "@{u}...HEAD"], { cwd, on })
      : null,
  ]);

  let topRaw, commonRaw, branch = null;
  if (meta.code === 0) {
    const lines = meta.stdout.trim().split(/\r?\n/);
    [topRaw, commonRaw] = lines;
    const ref = lines[2];
    if (!topRaw || !commonRaw) throw new Error("Cannot read repository metadata");
    if (!ref || ref === "HEAD") branch = "(detached)";
    else branch = ref.startsWith("refs/heads/") ? ref.slice(11) : ref;
  } else {
    if (/not a git repository/i.test(meta.stderr)) return null;
    // Unborn branch: `rev-parse HEAD` fails on unknown revision, so read paths
    // and symbolic-ref in parallel instead of scanning the worktree.
    const [metaOnly, sym] = await Promise.all([
      exec("git", ["--no-optional-locks", "rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"], { cwd, on }),
      exec("git", ["--no-optional-locks", "symbolic-ref", "--short", "-q", "HEAD"], { cwd, on }),
    ]);
    if (metaOnly.code !== 0) {
      if (/not a git repository/i.test(metaOnly.stderr)) return null;
      throw new Error("Cannot read repository metadata");
    }
    [topRaw, commonRaw] = metaOnly.stdout.trim().split(/\r?\n/);
    if (!topRaw || !commonRaw) throw new Error("Cannot read repository metadata");
    branch = sym.code === 0 && sym.stdout.trim() ? sym.stdout.trim() : "(detached)";
  }

  const top = norm(topRaw).replace(/\/+$/, "");
  const repo = norm(commonRaw).replace(/\/+$/, "");
  let ahead = 0, behind = 0;
  if (includeAheadBehind && ab?.code === 0) {
    const [behindRaw, aheadRaw] = ab.stdout.trim().split(/\s+/);
    behind = Math.abs(parseInt(behindRaw, 10)) || 0;
    ahead = Math.abs(parseInt(aheadRaw, 10)) || 0;
  }
  return {
    name: repo.endsWith("/.git")
      ? basename(repo.slice(0, -5))
      : basename(repo).replace(/\.git$/, ""),
    branch,
    ahead,
    behind,
    hasAheadBehind: Boolean(includeAheadBehind),
    repo: JSON.stringify([on, repo]),
    linked: repo !== `${top}/.git`,
  };
}
