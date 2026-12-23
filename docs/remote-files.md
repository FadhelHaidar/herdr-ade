# Files on a Different Machine

One module owns each save: `mods/herdr-ade/lib/remoteFs.js`.
Do not add a second path.
A second path gives a second place for errors in Unicode, argv limits, mode preservation and conflict detection.

## Two Branches, One Contract

`saveText(path, text, expected, on)` receives the text that the editor last loaded as `expected`.
It either writes the file or throws a `SaveError`.

**This computer (`on === null`)**
Herdr `writeTextFile(path, text, expected)` does the work.
It is already atomic and already rejects a stale snapshot.
`saveText` re-classifies a throw into `conflict` (it re-reads to confirm that the file really changed) or `failed`.

**A different machine (`on` is a WSL/SSH machine)**
One `exec("sh", ["-c", SAVE_SCRIPT, "herdr-ade", path, want, ...chunks], { on })` runs these steps on the far side:

1. `want` is the SHA-256 of `expected` (or `-` when the file must not exist yet).
   The script hashes the file with `sha256sum`, else `shasum -a 256`, else `openssl dgst -sha256`.
   It **exits 40** on a mismatch.
   Thus a save lands only on the text that the editor showed.
2. It finds a base64 decoder (`-d`, else macOS `-D`) and **exits 4** when neither exists.
   No SHA-256 tool **exits 3**.
   Both report `unavailable`, so the editor does not show the save as a merge problem.
3. It writes to `$dir/.herdr-ade-$$.tmp` and moves it over the target with `mv -f`.
   Thus a save is complete or absent (`5` write fault, `6` rename fault).
   The temporary file is first copied from the target with `cp -p`, so **the mode remains**.
   A `chmod +x` script stays executable.
   A new file receives the umask default.
4. `SAVE_SCRIPT` goes as argv, never interpolated into a string:
   `$1` path, `$2` expected hash, `$3…` the text.
   Quotes, newlines, `$`, globs and non-ASCII names never enter the shell parser.
   CRLF/BOM bytes stay identical byte for byte.

Exit codes return as `SaveError.kind`:
`conflict` (banner with **Overwrite**, which re-reads before it retries),
`tooLarge`, `unavailable`, `failed`.
A shell exit is one byte, so the script uses 40 for conflict and 3 to 6 for the rest.
It never uses 128+n status codes.

## Why Base64 in Argv, and Why It Stops at 512 KiB

Linux rejects one argv string above 128 KiB and limits argv plus env near 2 MiB.
Thus `payloadChunks` cuts the base64 into **60 000-byte** chunks.
`MAX_REMOTE_BYTES = 512 * 1024` keeps the full call well below both limits.
A larger file throws `tooLarge` (the message includes the byte count).
It is not truncated.
Text reads (including `.svg` files opened in the editor) use Herdr `readTextFile` and its 1 MiB read limit.
Remote image reads, remote git image-diff blobs, remote repo logos (`ade-sidebar/git/project-icons.js`, 2 MiB cap), and remote hunk patches (`applyHunk` in `lib/scm.js`) pass base64 over `exec`.

## The Encoder Is Ours by Design

The runtime `buffer` has no working base64 encoder (`Buffer.from(x, "utf8").toString("base64")` is `""`) and its hash ignores byte arrays.
Thus `remoteFs.js` writes UTF-8 by hand (including surrogate pairs) and base64 by hand, and hashes the *string*.
`decodeBase64` validates that the length is a multiple of 4 and the padding is `={0,2}`.
Thus a truncated read fails clearly and does not decode bad data.
`tests/remoteFs.test.mjs` covers Unicode, chunk limits, padding and the size cap.
The encoder and hasher were also checked byte for byte against Node inside the real runtime through `herdr-app check`.

## Image Bytes

`readBytes(path, on)` returns a `Uint8Array` or null:
`readFile` here, or `base64 < "$1"` on the far machine, decoded in JS and limited to **5 MiB** (`MAX_BYTES` in `remoteFs.js`, `MAX_REMOTE_BLOB_BYTES` in `images.js`).
On a remote space, `cacheImage` throws if `readBytes` returns `null` (absent or over 5 MiB), and the editor shows its unreadable-file error state (`this.kind = "error"`); on the local machine, `cacheImage` copies the file directly without enforcing the 5 MiB cap.
In `Diff`, `imageVersions` catches failed or oversized sides and leaves them blank (`-`).

`lib/images.js` reads natural dimensions itself:
PNG, JPEG, GIF, WebP (`VP8`/`VP8L`/`VP8X`), BMP, ICO, and SVG (`width`/`height` or `viewBox`), and `ensureDrawable` converts JPEG, BMP, ICO, TIFF, and AVIF to local PNGs so GPUI `image()` can render them.
Thus a preview keeps its true aspect ratio before the image layout is complete.
Before/after image diffs come from `git cat-file blob <rev>:<path> | base64` on remote machines and a plain read here.
Thus they operate on both.

## What This Does Not Promise

Atomic rename is "complete or absent".
It is **not** a compare-and-swap against a writer that ignores the hash.
Two saves in the same millisecond can interleave.
The hash check closes the window that the editor cares about:
an agent rewrite of the same file between load and save returns as a conflict, never as silent loss.
