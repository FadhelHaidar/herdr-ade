// Worktree removal dialog: { space, action: "remove" }.
// Creation and opening live in `ade-new-worktree`.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, Scrollbar } from "gpui-base";
import { run, props, closeOverlay, theme, spaces, panes, exec, home, shared, setShared, checking } from "herdr";

// ade-sidebar's worktree notes (views/notes.js), by the same key: removing a worktree can take its note.
const NOTES = "ade.notes";
const readNotes = () => shared(NOTES) ?? {};
const noteKey = (s) => JSON.stringify([s.machine ?? null, s.folder || s.id]);

// Where a space is now: its first terminal's live folder, else where it was made.
function place(s, all = panes()) {
  if (!s) return null;
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return all.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder || null;
}

// Home as ~ (git says C:/Users/x where Windows says C:\Users\x).
const tilde = (path, userHome) => {
  if (!path) return "";
  if (!userHome) return path;
  const norm = (s) => String(s).replace(/\\/g, "/").replace(/\/+$/, "");
  const p = norm(path), h = norm(userHome);
  if (!h) return path;
  return p === h ? "~" : p.startsWith(h + "/") ? `~${p.slice(h.length)}` : path;
};
const SPIN = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

// From Herdr's worktree 0.1.14: exec stops a command after 30s unless told otherwise, so
// worktree remove (a big checkout, a node_modules) gets up to 10 minutes.
async function git(cwd, args, on, timeout) {
  const r = await exec("git", args, { cwd, on, ...(timeout === undefined ? {} : { timeout }) });
  return { ok: r.code === 0, out: (r.stdout ?? "").trim(), err: (r.stderr ?? r.stdout ?? "").trim() };
}

// The submodule repos git keeps for a checkout (nested ones too, checked out
// or not): { name, dir, pinned }. `config` is the args that read its
// .gitmodules; `pinned` is the commit its parent records ("" if none).
async function modules(gitDir, config, on, out = [], parent = "") {
  const keys = await git(gitDir, ["--git-dir", gitDir, "config", ...config, "-z", "--get-regexp", "^submodule\\..*\\.path$"], on);
  if (!keys.ok) return out; // no .gitmodules, or no submodules in it
  // -z: "key\nvalue" records ended by NUL, so names and paths may hold spaces.
  for (const record of keys.out.split("\0").filter(Boolean)) {
    const at = record.indexOf("\n");
    const name = record.slice("submodule.".length, at - ".path".length);
    const dir = `${gitDir}/modules/${name}`;
    if (!(await git(gitDir, ["--git-dir", dir, "rev-parse", "--git-dir"], on)).ok) continue; // never checked out
    const pinned = await git(gitDir, ["--git-dir", gitDir, "rev-parse", `HEAD:${record.slice(at + 1)}`], on);
    // Names are only unique within their parent: nested ones carry its name.
    out.push({ name: parent + name, dir, pinned: pinned.ok ? pinned.out : "" });
    if ((await git(gitDir, ["--git-dir", dir, "cat-file", "-e", "HEAD:.gitmodules"], on)).ok) await modules(dir, ["--blob", "HEAD:.gitmodules"], on, out, `${parent + name}/`);
  }
  return out;
}

// The worktree's submodules, and the names of those with commits that exist
// nowhere else: not on a remote, and not the commit the parent pins (git
// fetches that by hash, so it is often on no remote branch here).
async function submodules(top, on) {
  const gitDir = await git(top, ["rev-parse", "--absolute-git-dir"], on);
  if (!gitDir.ok) throw new Error(gitDir.err || "git rev-parse failed.");
  const mods = await modules(gitDir.out, ["--file", `${top}/.gitmodules`], on);
  const unpushed = [];
  for (const m of mods) {
    const local = await git(gitDir.out, ["--git-dir", m.dir, "rev-list", "-n1", "--all", "--not", "--remotes", ...(m.pinned ? [m.pinned] : [])], on);
    if (!local.ok) throw new Error(local.err || `Couldn't check submodule ${m.name}.`);
    if (local.out) unpushed.push(m.name);
  }
  return { mods, unpushed };
}

// The repo a folder belongs to: its main checkout and name, and whether
// the folder is itself a linked worktree. null outside git.
async function repoOf(folder, on) {
  const meta = await git(folder, ["--no-optional-locks", "rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"], on);
  if (!meta.ok) return null;
  const [topRaw, commonRaw] = meta.out.split(/\r?\n/);
  if (!topRaw || !commonRaw) return null;
  const norm = (s) => s.replace(/\\/g, "/").replace(/\/+$/, "");
  const top = norm(topRaw), common = norm(commonRaw);
  const main = common.endsWith("/.git") ? common.slice(0, -5) : common;
  return { top, main, name: main.split("/").pop(), linked: main !== top };
}

export default class Worktree extends View {
  init(_props, cx) {
    const p = props() ?? {};
    this.on = this.space()?.machine;
    this.userHome = this.on ? null : home();
    this.busy = false;
    this.error = "";
    this.repo = undefined; // undefined: looking, null: not in git
    this.dirty = false;
    this.unpushed = [];
    this.keepNote = false;
    this.closedSpace = false;
    this.handle = cx.focus_handle();
    this.handle.focus();
    if (checking()) return;
    cx.spawn(async (cx) => {
      try {
        if (this.on) {
          let result;
          try { result = await exec("sh", ["-c", 'printf %s "$HOME"'], { on: this.on }); } catch {}
          if (!result || result.code !== 0 || !result.stdout.trim()) result = await exec("powershell.exe", ["-NoProfile", "-Command", "[Console]::Write($HOME)"], { on: this.on }).catch(() => null);
          if (!result || result.code !== 0 || !result.stdout.trim()) throw new Error("Could not find the remote home folder.");
          this.userHome = result.stdout.trim().replace(/\\/g, "/");
        }
        this.folder = p.folder || place(this.space()) || this.userHome;
        // The repo is set last: Enter does nothing until the warnings it consents to are known.
        const repo = await repoOf(this.folder, this.on);
        if (repo) {
          const [st, sub, br] = await Promise.all([
            git(repo.top, ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain"], this.on),
            submodules(repo.top, this.on),
            git(repo.top, ["branch", "--show-current"], this.on),
          ]);
          this.dirty = st.out !== "";
          this.unpushed = sub.unpushed;
          this.branch = br.out;
        }
        this.repo = repo;
        cx.notify();
      } catch (error) { this.repo = null; this.error = String(error); cx.notify(); }
    });
  }

  space() {
    const p = props() ?? {};
    return spaces().find((s) => s.id === p.space) ?? (p.folder ? { folder: p.folder, machine: p.machine ?? null, name: "" } : undefined);
  }

  dismiss() {
    closeOverlay(props()?.overlay);
  }

  close() {
    this.handle?.release?.();
  }

  note() {
    const s = this.space();
    return (s && readNotes()[noteKey(s)]) || "";
  }

  go(cx) {
    if (this.busy || !this.repo) return;
    cx.spawn(async (cx) => this.work(cx));
  }

  async work(cx) {
    if (this.busy || !this.repo) return;
    this.busy = true;
    this.error = "";
    cx.notify();
    try { this.error = await this.remove(cx); }
    catch (error) { this.error = String(error); }
    this.busy = false;
    if (!this.error) this.dismiss();
    cx.notify();
  }

  // Other open spaces on this checkout (same machine): then only this space closes.
  sharers() {
    const s = this.space(), top = this.repo?.top;
    if (!s || !top) return [];
    const inside = (p, dir) => p === dir || p.startsWith(dir + "/");
    return spaces().filter((x) => x.id !== s.id && (x.machine ?? null) === (s.machine ?? null) && inside((place(x) ?? "").replace(/\\/g, "/"), top));
  }

  async remove(cx) {
    const s = this.space();
    if (s && this.sharers().length) {
      run("space.close", { id: s.id, confirmed: true });
      return "";
    }
    const status = await git(this.repo.top, ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain"], this.on);
    if (!status.ok) return status.err || "git status failed.";
    // git refuses a worktree with submodules unless forced, because their
    // history goes with it. The popup already showed what's at risk; only
    // risk that appeared since it opened gets one more warning.
    const { mods, unpushed } = await submodules(this.repo.top, this.on);
    const changed = (status.out && !this.dirty) || unpushed.some((name) => !this.unpushed.includes(name));
    this.dirty ||= status.out !== "";
    this.unpushed = [...new Set([...this.unpushed, ...unpushed])];
    if (changed) return "It changed since this opened. Enter again removes it anyway.";
    const note = s ? noteKey(s) : null;
    // Terminals first: a shell sitting in the folder keeps it busy on Windows.
    if (s && !this.closedSpace) {
      this.closedSpace = true;
      run("space.close", { id: s.id, confirmed: true });
      await cx.sleep(150);
    }
    const force = this.dirty || mods.length > 0;
    const r = await git(this.repo.main, ["worktree", "remove", ...(force ? ["--force"] : []), this.repo.top], this.on, 600_000);
    if (!r.ok) return r.err || "git worktree remove failed.";
    if (note && readNotes()[note] && !this.keepNote) {
      const { [note]: _gone, ...rest } = readNotes();
      setShared(NOTES, rest);
    }
    return "";
  }

  key(e, cx) {
    if (e.key === "escape") return this.dismiss();
    if (e.key === "enter") return this.go(cx);
  }

  // The remove confirm: what goes, what stays, what would be lost, and real buttons.
  render() {
    const t = theme();
    const s = this.space(), r = this.repo, note = this.note();
    const shared = r?.linked ? this.sharers() : [];
    const lose = !shared.length && (this.dirty || this.unpushed.length > 0);
    const ready = Boolean(r && r.linked) && !this.busy;
    const icon = (path, size, color) => svg(path).size(size).flex_none().text_color(color);
    const pill = (text, color) => div().flex_none().h(20).px(8).flex().items_center().rounded(10)
      .bg(color + "22").text_size(11).font_medium().text_color(color).child(text);
    const line = (path, label, value, tag, sub) => h_flex().gap(10).items_center().px(12).py(9)
      .child(icon(path, 14, t.muted))
      .child(div().w(46).flex_none().text_size(12).text_color(t.dim).child(label))
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(div().truncate().text_size(13).text_color(t.foreground).child(value))
        .when(Boolean(sub), (el) => el.child(div().truncate().text_size(11).text_color(t.dim).child(sub))))
      .child(tag);
    const warn = (text) => h_flex().gap(10).items_start().px(12).py(9).rounded(8).bg(t.blocked + "1a").border_1().border_color(t.blocked + "55")
      .child(div().pt(1).child(icon("mods/ade-worktree/alert.svg", 14, t.blocked)))
      .child(div().flex_1().text_size(13).text_color(t.foreground).child(text));
    const button = (id, label, hint, danger, onClick, enabled = true) => h_flex().id(id).h(34).px(14).gap(8).items_center().rounded(8)
      .text_size(13).font_medium().border_1()
      .bg(danger ? t.blocked : t.raised).border_color(danger ? t.blocked : t.border).text_color(danger ? "#ffffff" : t.foreground)
      .when(!enabled, (el) => el.opacity(0.5))
      .when(enabled, (el) => el.cursor_pointer().hover((st) => st.opacity(0.88)).on_click((_e, cx) => onClick(cx)))
      .when(danger && this.busy, (el) => el.child(div().frames(SPIN, 90)))
      .child(label).child(div().text_size(11).opacity(0.7).child(hint));
    const body = r === undefined
      ? div().text_size(12).text_color(t.muted).child("Checking for unsaved work…")
      : r === null
        ? div().text_size(12).text_color(t.muted).child(`${this.folder ? tilde(this.folder, this.userHome) : "This folder"} is not in a git repository.`)
        : !r.linked
          ? div().text_size(12).text_color(t.muted).child("This is the repository's main checkout, not a worktree, so there is nothing to remove.")
          : v_flex().gap(10)
            .child(v_flex().rounded(8).border_1().border_color(t.border).bg(t.background)
              .child(line("mods/herdr-ade/icons/folder.svg", "Folder", r.top.split("/").pop(), shared.length ? pill("Kept", t.done) : pill("Deleted", t.blocked), tilde(r.top.slice(0, r.top.lastIndexOf("/") + 1), this.userHome)))
              .child(div().h(1).bg(t.border))
              .child(line("mods/herdr-ade/icons/git-branch.svg", "Branch", this.branch || "detached", pill("Kept", t.done)))
              // Its note goes with it unless kept: the tag switches.
              .when(Boolean(note) && !shared.length, (el) => el
                .child(div().h(1).bg(t.border))
                .child(line("mods/herdr-ade/icons/file-text.svg", "Note", note.split("\n")[0],
                  div().id("wt-note-keep").cursor_pointer().tooltip(this.keepNote ? "Click to delete it" : "Click to keep it")
                    .on_click((_e, cx) => { this.keepNote = !this.keepNote; cx.notify(); })
                    .child(this.keepNote ? pill("Kept", t.done) : pill("Deleted", t.blocked))))))
            .when(shared.length > 0, (el) => el.child(div().text_size(12).text_color(t.muted)
              .child(`${shared.map((x) => x.name).join(", ")} also ${shared.length === 1 ? "uses" : "use"} this worktree, so it stays. Only this space closes.`)))
            .when(!shared.length && this.dirty, (el) => el.child(warn("Uncommitted changes in this worktree will be lost.")))
            .when(!shared.length && this.unpushed.length > 0, (el) => el.child(warn(`Submodule ${this.unpushed.join(", ")} has commits that aren't pushed anywhere: they will be lost.`)));
    return v_flex()
      .id("worktree")
      .track_focus(this.handle)
      .on_key_down((e, cx) => this.key(e, cx))
      .size_full()
      .min_h(0)
      .p(20)
      .gap(16)
      .bg(t.popover)
      .text_size(13)
      .child(h_flex().flex_none().gap(12).items_center()
        .child(div().size(40).flex_none().flex().items_center().justify_center().rounded(8).bg(t.blocked + "22")
          .child(icon("mods/ade-worktree/trash.svg", 18, t.blocked)))
        .child(v_flex().flex_1().min_w(0).gap(2)
          .child(div().text_size(15).font_semibold().text_color(t.foreground).child(shared.length ? "Close space" : "Remove worktree"))
          .child(div().truncate().text_size(12).text_color(t.muted).child([s?.name, r?.name].filter(Boolean).join(" · ")))))
      .child(div().flex_1().min_w(0).min_h(0).relative()
        .child(v_flex().id("wt-remove-body").absolute().inset_0().overflow_y_scroll().gap(10)
          .child(body)
          .when(Boolean(this.error), (el) => el.child(div().text_size(12).text_color(t.blocked).child(this.error))))
        .child(Scrollbar.vertical("wt-remove-body").absolute().inset_0()))
      .child(h_flex().flex_none().gap(8).items_center()
        .child(div().flex_1().text_size(12).text_color(t.dim).child(r?.linked && !shared.length ? "Its space closes too." : ""))
        .child(button("wt-cancel", "Cancel", "esc", false, () => this.dismiss()))
        .when(Boolean(r?.linked), (el) => el.child(button("wt-remove", shared.length ? "Close space" : this.busy ? "Removing…" : lose ? "Remove anyway" : "Remove", "↵", !shared.length, (cx) => this.go(cx), ready))));
  }
}
