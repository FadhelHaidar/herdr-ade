// The two locales say the same things. A key added to one and forgotten in the
// other falls back to English, which is invisible until a Chinese user finds it.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";

const source = await readFile(join(import.meta.dirname, "../mods/herdr-ade/lib/i18n.js"), "utf8");
const block = (locale) => {
  const start = source.indexOf(`\n  ${locale}: {`);
  assert.ok(start > 0, `${locale} block exists`);
  const end = source.indexOf("\n  },", start + 1);
  return source.slice(start, end);
};
const keys = (text) => new Set([...text.matchAll(/^ {4}([A-Za-z0-9_]+):/gm)].map((match) => match[1]));

// Placeholders are positional: "{count} files" and "{files} count" would both
// substitute, but a key that gained a placeholder in one locale would not.
const placeholders = (text) => new Map([...text.matchAll(/^ {4}([A-Za-z0-9_]+): [^\n]*/gm)]
  .map((match) => [match[1], [...match[0].matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(",")]));

test("every key exists in both locales", () => {
  const en = keys(block("en")), zh = keys(block("zh"));
  assert.deepEqual([...en].filter((key) => !zh.has(key)), [], "missing from zh");
  assert.deepEqual([...zh].filter((key) => !en.has(key)), [], "missing from en");
  assert.ok(en.size > 150, `only ${en.size} keys`);
});

test("both locales fill the same placeholders", () => {
  const en = placeholders(block("en")), zh = placeholders(block("zh"));
  const mismatched = [...en].filter(([key, vars]) => zh.has(key) && zh.get(key) !== vars).map(([key, vars]) => `${key}: en needs "${vars}", zh has "${zh.get(key)}"`);
  assert.deepEqual(mismatched, []);
});
