// The UI scale guard: every text size in mods/herdr-ade comes from lib/tokens.js,
// and a numeric radius is allowed only when it rounds a dot or a hairline (the
// radius is at least half the element's smallest side). Shell mods cannot import
// the token module, so they are aligned by hand and not checked here.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../mods/herdr-ade/", import.meta.url));

function sources(dir = ROOT) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "icons" ? [] : sources(path);
    return entry.name.endsWith(".js") ? [path] : [];
  });
}

const files = sources();
const lines = files.flatMap((file) => readFileSync(file, "utf8").split("\n").map((line, i) => ({ file, line, at: i + 1 })));

test("every text size is a token", () => {
  const bad = [];
  for (const { file, line, at } of lines) {
    for (const [, value] of line.matchAll(/text_size\(([^)]*)\)/g)) {
      if (!/^type\.(meta|body|primary|title)$/.test(value)) bad.push(`${file.slice(ROOT.length)}:${at} ${value}`);
    }
  }
  assert.deepEqual(bad, [], "use type.meta/body/primary/title from lib/tokens.js");
});

test("a numeric radius only rounds a dot or a hairline", () => {
  const bad = [];
  for (const { file, line, at } of lines) {
    for (const [, digits] of line.matchAll(/rounded\((\d+)\)/g)) {
      const radius = Number(digits), side = 2 * radius;
      const size = Number(line.match(/\bsize\((\d+(?:\.\d+)?)\)/)?.[1]);
      const w = Number(line.match(/\bw\((\d+(?:\.\d+)?)\)/)?.[1]);
      const h = Number(line.match(/\bh\((\d+(?:\.\d+)?)\)/)?.[1]);
      const smallest = Math.min(...[size, w, h].filter(Number.isFinite));
      if (!Number.isFinite(smallest) || side < smallest) bad.push(`${file.slice(ROOT.length)}:${at} rounded(${radius})`);
    }
  }
  assert.deepEqual(bad, [], "use radius.tiny/control/container from lib/tokens.js");
});
