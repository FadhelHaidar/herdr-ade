// The two locales say the same things. A key added to one and forgotten in the
// other falls back to English, which is invisible until a Chinese user finds it.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { join } from "node:path";
import { test } from "node:test";

const mock = "data:text/javascript," + encodeURIComponent(`
  export const shared = () => undefined;
  export const setShared = () => null;
  export const exec = async () => ({ code: 0, stdout: "", stderr: "" });
  export const window = () => ({ platform: "linux" });
`);
const hook = registerHooks({ resolve: (id, ctx, next) => id === "herdr" ? { url: mock, shortCircuit: true } : next(id, ctx) });
const { MESSAGES } = await import("../mods/herdr-ade/lib/i18n.js");
hook.deregister();

const source = await readFile(join(import.meta.dirname, "../mods/herdr-ade/lib/i18n.js"), "utf8");
const placeholdersOf = (table) => new Map(
  Object.entries(table).map(([key, text]) => [key, [...String(text).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(",")]),
);

test("every key exists in both locales", () => {
  const en = new Set(Object.keys(MESSAGES.en)), zh = new Set(Object.keys(MESSAGES.zh));
  assert.deepEqual([...en].filter((key) => !zh.has(key)), [], "missing from zh");
  assert.deepEqual([...zh].filter((key) => !en.has(key)), [], "missing from en");
  assert.ok(en.size > 150, `only ${en.size} keys`);
});

test("both locales fill the same placeholders", () => {
  const en = placeholdersOf(MESSAGES.en), zh = placeholdersOf(MESSAGES.zh);
  const mismatched = [...en].filter(([key, vars]) => zh.has(key) && zh.get(key) !== vars)
    .map(([key, vars]) => `${key}: en needs "${vars}", zh has "${zh.get(key)}"`);
  assert.deepEqual(mismatched, []);
});

test("neither locale defines the same key twice", () => {
  // JS object literals silently overwrite duplicate keys, so scan each locale's source.
  for (const locale of Object.keys(MESSAGES)) {
    const match = new RegExp(`\\b${locale}:\\s*\\{([\\s\\S]*?)\\n\\s*\\},`).exec(source);
    assert.ok(match, `${locale} block exists`);
    const seen = new Set(), dupes = [];
    for (const [, key] of match[1].matchAll(/^\s+([A-Za-z0-9_]+):/gm)) {
      if (seen.has(key)) dupes.push(key);
      seen.add(key);
    }
    assert.deepEqual(dupes, [], `duplicate keys in ${locale}`);
  }
});
