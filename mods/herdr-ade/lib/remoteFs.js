// Reads and writes text on this computer or another machine.
//
// This computer goes through Herdr's own calls: `readTextFile`, and
// `writeTextFile`, which already replaces a file atomically and refuses a stale
// snapshot. Another machine has no such call, so a save goes over `exec` as one
// POSIX shell script: it checks the SHA-256 of what the editor loaded, writes
// the new text to a temp file beside the target, and renames it into place, so
// a save lands whole or not at all, and a file an agent changed in the meantime
// is never clobbered.
//
// The script never sees a quoted path or quoted text: the path and the
// expected hash are positional arguments, and the text travels as base64 in
// further positional arguments. Quotes, newlines, `$`, globs and non-ASCII
// names therefore never reach the shell's parser, and CRLF/BOM bytes survive
// byte-for-byte.
//
// Herdr's own `buffer` module has no encoder and `createHash().update()` reads
// only strings (it ignores a byte array), so this file encodes UTF-8 and base64
// itself and hashes through a string. Probed in the real runtime
// (`herdr-app check`): update("héllo") matches sha256sum, Buffer.from(...)
// returns empty text.
import { exec, readTextFile, writeTextFile } from "herdr";
import { readFile } from "fs/promises";
import { createHash } from "crypto";

// Linux rejects one argv string over 128 KiB and caps argv + env near 2 MiB,
// so the base64 goes in chunks and the text stops well short of both. Reading
// stays under Herdr's 1 MiB read limit; anything larger is reported, not
// silently truncated.
const CHUNK = 60_000;
export const MAX_REMOTE_BYTES = 512 * 1024;

// A shell exit is one byte, so a status like 409 would arrive as 153.
const EXIT = { conflict: 40, noHasher: 3, noDecoder: 4, write: 5, rename: 6 };

// $1 path, $2 expected SHA-256 (or "-" for a file that must not exist yet),
// $3.. base64 text in chunks. Keeps the target's mode (and so its +x bit) by
// copying it to the temp file first; a new file gets the umask's default.
const SAVE_SCRIPT = [
  "file=$1",
  "expected=$2",
  "shift 2",
  'if [ -e "$file" ]; then',
  '  if command -v sha256sum >/dev/null 2>&1; then sum=$(sha256sum < "$file"); sum=${sum%% *}',
  '  elif command -v shasum >/dev/null 2>&1; then sum=$(shasum -a 256 < "$file"); sum=${sum%% *}',
  '  elif command -v openssl >/dev/null 2>&1; then sum=$(openssl dgst -sha256 < "$file"); sum=${sum##* }',
  '  else echo "no SHA-256 tool on this machine" >&2; exit 3',
  "  fi",
  '  [ "$sum" = "$expected" ] || exit 40',
  'elif [ "$expected" != "-" ]; then',
  "  exit 40",
  "fi",
  'if printf QQ== | base64 -d >/dev/null 2>&1; then dec="base64 -d"',
  'elif printf QQ== | base64 -D >/dev/null 2>&1; then dec="base64 -D"',
  'else echo "no base64 decoder on this machine" >&2; exit 4',
  "fi",
  'dir=$(dirname -- "$file")',
  'tmp=$dir/.herdr-ade-$$.tmp',
  'if [ -e "$file" ]; then cp -p -- "$file" "$tmp" 2>/dev/null || :; fi',
  'if ! printf "%s" "$@" | $dec > "$tmp" 2>/dev/null; then',
  '  rm -f -- "$tmp"; echo "could not write the new text" >&2; exit 5',
  "fi",
  'mv -f -- "$tmp" "$file" || { rm -f -- "$tmp"; echo "could not replace the file" >&2; exit 6; }',
].join("\n");

/** A save that did not happen, and why. `kind` picks the editor's advice. */
export class SaveError extends Error {
  /** @param {"conflict"|"tooLarge"|"unavailable"|"failed"} kind @param {string} message */
  constructor(kind, message) {
    super(message);
    this.name = "SaveError";
    this.kind = kind;
  }
}

const utf8 = (text) => {
  const bytes = [];
  for (let i = 0; i < text.length; i++) {
    let cp = text.charCodeAt(i);
    if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < text.length) {
      const low = text.charCodeAt(i + 1);
      if (low >= 0xdc00 && low <= 0xdfff) { cp = 0x10000 + ((cp - 0xd800) << 10) + (low - 0xdc00); i++; }
    }
    if (cp < 0x80) bytes.push(cp);
    else if (cp < 0x800) bytes.push(0xc0 | (cp >> 6), 0x80 | (cp & 63));
    else if (cp < 0x10000) bytes.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
    else bytes.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
  }
  return bytes;
};

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function encodeBase64Bytes(bytes) {
  const parts = [];
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i], b = bytes[i + 1], c = bytes[i + 2];
    parts.push(
      B64[a >> 2],
      B64[((a & 3) << 4) | ((b ?? 0) >> 4)],
      b === undefined ? "=" : B64[((b & 15) << 2) | ((c ?? 0) >> 6)],
      c === undefined ? "=" : B64[c & 63],
    );
  }
  return parts.join("");
}

/** Standard base64 of `text`'s UTF-8 bytes. Exported for the tests. */
export function base64Text(text) {
  return encodeBase64Bytes(utf8(text));
}

const B64_INDEX = (() => {
  const index = {};
  for (let i = 0; i < B64.length; i++) index[B64[i]] = i;
  return index;
})();

/** The bytes a standard base64 string carries; line breaks allowed, padding validated. */
export function decodeBase64(text) {
  const raw = String(text ?? "").replace(/\s+/g, "");
  if (!raw.length) return new Uint8Array(0);
  if (raw.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(raw)) throw new Error("not base64");
  const clean = raw.replace(/=+$/, "");
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let bits = 0, value = 0, at = 0;
  for (let i = 0; i < clean.length; i++) {
    const digit = B64_INDEX[clean[i]];
    if (digit === undefined) throw new Error("not base64");
    value = (value << 6) | digit;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[at++] = (value >> bits) & 0xff;
    }
  }
  return at === out.length ? out : out.subarray(0, at);
}

// Hashed as a string: the runtime's hash reads UTF-8 from one, and ignores a byte array.
const sha256 = (text) => createHash("sha256").update(text).digest("hex");

// Reads stay under Herdr's 8 MiB exec output bound once base64 is undone.
const MAX_BYTES = 5 * 1024 * 1024;

/**
 * Raw bytes of a file, up to 5 MiB (an image, not a text file): read here, or
 * fetched as base64 from another machine. Null when absent or too large.
 * @returns {Promise<Uint8Array|null>}
 */
export async function readBytes(path, on = null) {
  if (on === null) {
    const bytes = await readFile(path).catch(() => null);
    return bytes && bytes.length <= MAX_BYTES ? bytes : null;
  }
  const r = await exec("sh", ["-c", 'base64 < "$1"', "herdr-ade", path], { on, timeout: 60_000 }).catch(() => null);
  if (!r || r.code !== 0) return null;
  try {
    const bytes = decodeBase64(r.stdout);
    return bytes.length <= MAX_BYTES ? bytes : null;
  } catch { return null; }
}

/** Reads UTF-8 text on `on`'s machine (null: this one); null when absent. */
export function readText(path, on = null) {
  return on === null ? readTextFile(path) : readTextFile(path, { on });
}

function chunksFromBase64(b64) {
  const chunks = [];
  for (let i = 0; i < b64.length; i += CHUNK) chunks.push(b64.slice(i, i + CHUNK));
  return chunks;
}

/** Splits base64 into argv-sized chunks. Exported for the tests. */
export function payloadChunks(text) {
  return chunksFromBase64(base64Text(text));
}

/**
 * Writes `text` over `path` when the file still holds `expected` (null: the
 * file must not exist yet), atomically, on this computer or another machine.
 * @param {string} path absolute path on `on`'s machine
 * @param {string} text
 * @param {string|null} expected what the caller last read or wrote
 * @param {string|null} [on] Herdr machine, or null for this computer
 * @returns {Promise<null>}
 * @throws {SaveError}
 */
export async function saveText(path, text, expected, on = null) {
  if (on === null) {
    try {
      await writeTextFile(path, text, expected);
      return null;
    } catch (e) {
      const now = await readTextFile(path).catch(() => undefined);
      if (now !== undefined && now !== expected) throw new SaveError("conflict", "the file changed on disk");
      throw new SaveError("failed", String(e?.message ?? e));
    }
  }
  const bytes = utf8(text);
  if (bytes.length > MAX_REMOTE_BYTES) {
    throw new SaveError("tooLarge", `${bytes.length} bytes over ${MAX_REMOTE_BYTES}`);
  }
  const want = expected === null ? "-" : sha256(expected);
  const chunks = chunksFromBase64(encodeBase64Bytes(bytes));
  let result;
  try {
    result = await exec("sh", ["-c", SAVE_SCRIPT, "herdr-ade", path, want, ...chunks], { on, timeout: 30_000 });
  } catch (e) {
    throw new SaveError("unavailable", String(e?.message ?? e));
  }
  if (result.code === 0) return null;
  const why = (result.stderr || result.stdout || "").trim();
  if (result.code === EXIT.conflict) throw new SaveError("conflict", why || "the file changed on disk");
  if (result.code === EXIT.noHasher || result.code === EXIT.noDecoder) throw new SaveError("unavailable", why);
  throw new SaveError("failed", why || `exit ${result.code}`);
}
