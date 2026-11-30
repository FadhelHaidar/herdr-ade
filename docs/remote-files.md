# Files on another machine

One module owns every save: `mods/herdr-ade/lib/remoteFs.js`. Do not add a second
path — a second path is a second place to get Unicode, argv limits, mode
preservation and conflict detection wrong.

## Two branches, one contract

`saveText(path, text, expected, on)` takes the text the editor last loaded as
`expected`, and either writes it or throws a `SaveError`.

**This computer (`on === null`)** — Herdr's `writeTextFile(path, text, expected)`
does it. It is already atomic and already rejects a stale snapshot; `saveText`
re-classifies a throw into `conflict` (re-reading to confirm the file really did
move) or `failed`.

**Another machine (`on` is a WSL/SSH machine)** — one `exec("sh", ["-c", SAVE_SCRIPT,
"herdr-ade", path, want, ...chunks], { on })` runs this on the far side:

1. `want` is the SHA-256 of `expected` (or `-` when the file must not exist yet).
   The script hashes the file with `sha256sum`, else `shasum -a 256`, else
   `openssl dgst -sha256`, and **exits 40** on a mismatch — a save lands on the
   text the editor actually showed.
2. It finds a base64 decoder (`-d`, else macOS `-D`) and **exits 4** if neither
   exists; no SHA-256 tool **exits 3**. Both report `unavailable`, so the editor
   does not pretend the save was a merge problem.
3. It writes to `.$dir/.herdr-ade-$$.tmp` and `mv -f`s it over the target, so a
   save is whole or nothing (`5` write failure, `6` rename failure). The temp file
   is copied from the target with `cp -p` first, so **the mode survives** — a
   `chmod +x`d script stays executable. A brand-new file gets the umask default.
4. `SAVE_SCRIPT` is passed as argv, never interpolated into a string: `$1` path,
   `$2` expected hash, `$3…` the text. Quotes, newlines, `$`, globs and non-ASCII
   names never reach the shell's parser, and CRLF/BOM bytes survive byte for byte.

Exit codes are decoded back into `SaveError.kind`: `conflict` (banner with
**Overwrite**, which re-reads before retrying), `tooLarge`, `unavailable`,
`failed`. A shell exit is one byte, so the script's own codes are 40 for conflict
and 3–6 for the rest — never 128+n status codes.

## Why base64 in argv, and why it stops at 512 KiB

Linux rejects one argv string over 128 KiB and caps argv + env near 2 MiB, so
`payloadChunks` slices the base64 into **60 000-byte** chunks and
`MAX_REMOTE_BYTES = 512 * 1024` keeps the whole call well clear of both. A larger
file throws `tooLarge` (message includes the byte count) instead of being
truncated. Text reads go through Herdr's own `readTextFile` and its 1 MiB read
limit; only image bytes take the `exec` route below.

## The encoder is ours on purpose

The runtime's `buffer` has no working base64 encoder
(`Buffer.from(x, "utf8").toString("base64")` is `""`) and its hash ignores byte
arrays, so `remoteFs.js` writes UTF-8 by hand (including surrogate pairs) and
base64 by hand, and hashes the *string*. `decodeBase64` validates that the length
is a multiple of 4 and the padding is `={0,2}`, so a truncated read fails loudly
instead of decoding garbage. `tests/remoteFs.test.mjs` covers Unicode, chunk
boundaries, padding and the size cap; the encoder and hasher were also checked
byte for byte against Node inside the real runtime via `herdr-app check`.

## Image bytes

`readBytes(path, on)` returns a `Uint8Array` or null: `readFile` here, or
`base64 < "$1"` on the far machine, decoded in JS and capped at **5 MiB**
(`MAX_BYTES` in `remoteFs.js`, `MAX_REMOTE_BLOB_BYTES` in `images.js`). Null means
"absent or too large", and the editor shows the metadata instead of a picture.

`lib/images.js` parses the natural dimensions itself — PNG, JPEG, GIF, WebP
(`VP8`/`VP8L`/`VP8X`), BMP, ICO, and SVG (`width`/`height` or `viewBox`) — so a
preview keeps its true aspect ratio before the image is fully laid out. Before/
after image diffs come from `git cat-file blob <rev>:<path> | base64` on remote
machines and a plain read here, so they work on both.

## What this does not promise

Atomic rename is "whole or nothing", **not** a compare-and-swap against a writer
that ignores the hash. Two saves within the same millisecond could interleave. The
hash check closes the window the editor actually cares about: an agent rewriting
the same file between load and save comes back as a conflict, never a silent loss.
