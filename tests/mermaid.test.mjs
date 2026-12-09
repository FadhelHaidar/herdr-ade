// Pure-JS Mermaid parser + GPUI-safe SVG renderer and EditorPart integration.
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

globalThis.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };

const { loadPanel, context, walk } = await import("./panelHarness.mjs");
const { splitMarkdownMermaid, splitMarkdownBlocks, detectDiagramType, renderMermaidSvg } = await import("./panelHarness.mjs").then((h) => h.loadPanel("../mods/herdr-ade/lib/mermaid.js"));

const THEME = {
  background: "#16181d", raised: "#20242c", border: "#383e4a", foreground: "#e6edf3",
  muted: "#9aa4b2", dim: "#6e7681", accent: "#5b8def",
  ansi1: "#d9649a", ansi2: "#3fae6a", ansi3: "#e3814f", ansi4: "#5b8def", ansi5: "#8b7cf6", ansi6: "#22a99a",
};

function assertValidSvg(res, expectedType) {
  assert.equal(res.unsupported, undefined, `expected ${expectedType} to render natively`);
  assert.equal(res.type, expectedType);
  assert.ok(res.width > 0 && res.height > 0);
  assert.match(res.svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="\d+" height="\d+" viewBox="0 0 \d+ \d+">/);
  assert.ok(res.svg.endsWith("</svg>"));
  assert.ok(!/<foreignObject\b/i.test(res.svg), "must never emit <foreignObject> for GPUI resvg");
}

test("splitMarkdownMermaid splits multiple diagrams, ~~~ fences, and ignores nested fences", () => {
  const plain = "# Just markdown\n\n```js\nconst a = 1;\n```\n";
  assert.deepEqual(splitMarkdownMermaid(plain), [{ kind: "markdown", text: plain }]);

  const doc = [
    "# Title",
    "",
    "```mermaid",
    "flowchart TD",
    "  A --> B",
    "```",
    "",
    "````markdown",
    "Example nested fence:",
    "```mermaid",
    "pie",
    '  "Ignore" : 1',
    "```",
    "````",
    "",
    "~~~   mermaid  ",
    "pie",
    '  "Keep" : 5',
    "~~~",
  ].join("\n");

  const segs = splitMarkdownMermaid(doc);
  assert.equal(segs.length, 4);
  assert.equal(segs[0].kind, "markdown");
  assert.match(segs[0].text, /^# Title/);
  assert.equal(segs[1].kind, "mermaid");
  assert.equal(segs[1].startLine, 3);
  assert.match(segs[1].source, /A --> B/);
  assert.equal(segs[2].kind, "markdown");
  assert.ok(segs[2].text.includes('"Ignore" : 1'), "nested ```mermaid inside ````markdown stays markdown");
  assert.equal(segs[3].kind, "mermaid");
  assert.match(segs[3].source, /"Keep" : 5/);
});

test("splitMarkdownBlocks splits fenced code blocks out of the markdown text", () => {
  // A backtick fence, a tilde fence, a ````markdown block that nests a
  // ```mermaid, and an unclosed fence at the end of the document.
  const doc = [
    "# Title",
    "",
    "```js",
    "const a = 1;",
    "```",
    "",
    "````markdown",
    "Example:",
    "```mermaid",
    "pie",
    "```",
    "````",
    "",
    "~~~mermaid",
    "pie",
    '  "A" : 1',
    "~~~",
    "",
    "tail",
    "",
    "```python",
    "unclosed = 1",
  ].join("\n");
  const segs = splitMarkdownBlocks(doc);
  assert.deepEqual(segs.map((s) => s.kind), ["markdown", "code", "code", "mermaid", "markdown", "code"]);
  assert.equal(segs[1].lang, "js");
  assert.equal(segs[1].source, "const a = 1;");
  assert.equal(segs[2].lang, "markdown");
  assert.match(segs[2].source, /^Example:\n```mermaid\npie\n```$/, "a nested ```mermaid inside ````markdown stays code");
  assert.equal(segs[3].source, 'pie\n  "A" : 1', "Mermaid fences keep splitting into diagrams");
  assert.equal(segs[5].lang, "python");
  assert.equal(segs[5].source, "unclosed = 1", "an unclosed fence runs to the end of the document");

  // A document without fences is one markdown segment, byte for byte.
  assert.deepEqual(splitMarkdownBlocks("plain *text* only"), [{ kind: "markdown", text: "plain *text* only" }]);
  assert.deepEqual(splitMarkdownBlocks(""), [{ kind: "markdown", text: "" }]);
  // splitMarkdownMermaid still leaves code fences inside the markdown text.
  assert.deepEqual(splitMarkdownMermaid("```js\nconst a = 1;\n```"), [{ kind: "markdown", text: "```js\nconst a = 1;\n```" }]);
});

test("detectDiagramType handles leading comments and init directives", () => {
  assert.equal(detectDiagramType("%% comment\n%%{init: {'theme':'dark'}}%%\nsequenceDiagram\nA->>B: hi"), "sequenceDiagram");
  assert.equal(detectDiagramType("  \nflowchart LR\nA-->B"), "flowchart");
  assert.equal(detectDiagramType("graph TD\nA-->B"), "flowchart");
  assert.equal(detectDiagramType("stateDiagram-v2\n[*]-->Idle"), "stateDiagram");
  assert.equal(detectDiagramType('pie showData\n"A" : 1'), "pie");
  assert.equal(detectDiagramType("classDiagram\nclass Foo"), "classDiagram");
  assert.equal(detectDiagramType("erDiagram\nUSER ||--o{ ORDER : places"), "erDiagram");
  assert.equal(detectDiagramType("gantt\ntitle X"), "gantt");
});

test("renderMermaidSvg renders flowchart (TD/LR, subgraphs, cycles, shapes, labels) with XML escaping", () => {
  const td = renderMermaidSvg([
    "flowchart TD",
    "  subgraph Core [Core & Layer]",
    '    A["Start <1>"] --> B{Is Valid?}',
    "    B -->|yes & ok| C([Run])",
    "    B -.->|retry| A",
    "  end",
    "  C ==> D[(DB)]",
  ].join("\n"), THEME);
  assertValidSvg(td, "flowchart");
  assert.ok(td.svg.includes("Start &lt;1&gt;"), "XML-escapes < and >");
  assert.ok(td.svg.includes("yes &amp; ok"), "XML-escapes &");
  assert.ok(td.svg.includes("Core &amp; Layer"), "renders subgraph title escaped");
  assert.ok(td.svg.includes("<polygon "), "renders diamond shape");
  assert.ok(td.svg.includes("<ellipse "), "renders cylinder db shape");

  const lr = renderMermaidSvg("flowchart LR\n  A((Init)) --> B[[Sub]] --> C", THEME);
  assertValidSvg(lr, "flowchart");
  assert.ok(lr.width > lr.height, "LR flowchart expands horizontally");
});

test("renderMermaidSvg renders sequenceDiagram, stateDiagram-v2, pie, classDiagram, and erDiagram", () => {
  const seq = renderMermaidSvg([
    "sequenceDiagram",
    "  participant U as User",
    "  participant S as Server",
    "  U->>S: Login <token>",
    "  alt valid",
    "    S-->>U: 200 OK",
    "  else invalid",
    "    S--xU: 401",
    "  end",
    "  Note over U,S: Done",
  ].join("\n"), THEME);
  assertValidSvg(seq, "sequenceDiagram");
  assert.ok(seq.svg.includes("Login &lt;token&gt;"));
  assert.ok(seq.svg.includes("alt") && seq.svg.includes("Done"));

  const st = renderMermaidSvg([
    "stateDiagram-v2",
    "  [*] --> Idle",
    "  Idle --> Running : start",
    "  Running --> [*]",
  ].join("\n"), THEME);
  assertValidSvg(st, "stateDiagram");
  assert.ok(st.svg.includes("<circle "), "start/end state circles");

  const pie = renderMermaidSvg([
    "pie showData",
    "  title Language Share",
    '  "JS" : 60',
    '  "Rust" : 40',
  ].join("\n"), THEME);
  assertValidSvg(pie, "pie");
  assert.ok(pie.svg.includes("Language Share"));
  assert.ok(pie.svg.includes("60.0%"));

  const cls = renderMermaidSvg([
    "classDiagram",
    "  class Animal {",
    "    +String name",
    "    +speak()",
    "  }",
    "  Animal <|-- Dog : extends",
  ].join("\n"), THEME);
  assertValidSvg(cls, "classDiagram");
  assert.ok(cls.svg.includes("+speak()"));

  const er = renderMermaidSvg([
    "erDiagram",
    "  CUSTOMER ||--o{ ORDER : places",
    "  CUSTOMER {",
    "    string name",
    "  }",
  ].join("\n"), THEME);
  assertValidSvg(er, "erDiagram");
  assert.ok(er.svg.includes("CUSTOMER") && er.svg.includes("places"));
});

test("renderMermaidSvg returns unsupported gracefully for unsupported diagram types", () => {
  const res = renderMermaidSvg("mindmap\n  root((Root))\n    child", THEME);
  assert.equal(res.unsupported, true);
  assert.equal(res.type, "mindmap");
});

async function waitFor(predicate, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("Timed out waiting for async EditorPart state");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

test("EditorPart renders inline Mermaid cards in markdown and standalone .mmd files", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "ade-mmd-home-"));
  t.after(() => rm(home, { recursive: true, force: true }));

  const mdContent = [
    "# Docs",
    "",
    "```mermaid",
    "flowchart TD",
    "  A[Alpha] --> B[Beta]",
    "```",
    "",
    "Trailing paragraph.",
    "",
    "```js",
    "const wide = computeSomethingFromManyArguments(alpha, beta, gamma, delta, epsilon, zeta, eta);",
    "```",
  ].join("\n");
  const mmdContent = "pie\n  \"A\" : 1\n  \"B\" : 3\n";

  let fileText = mdContent;
  const { EditorPart, nodeOf } = await loadPanel("../mods/herdr-ade/parts/editor.js?mermaid=1", {
    appHome: () => home,
    readTextFile: async () => fileText,
    exec: async () => ({ code: 1, stdout: "", stderr: "no mmdc" }),
  });

  // 1. Markdown file with embedded mermaid block.
  const cx = context();
  const mdPart = new EditorPart();
  mdPart.init({ path: "/repo/README.md", root: "/repo", space: "s1" }, cx);
  await waitFor(() => mdPart.kind === "markdown" && mdPart.mermaidEntries.size > 0
    && [...mdPart.mermaidEntries.values()].every((e) => e.status === "ready"));
  assert.equal(mdPart.kind, "markdown");
  const mdNodes = walk(nodeOf, mdPart.render(cx));
  const toggleBtn = mdNodes.find((x) => x.node.id === `mmd-toggle-${mdPart.id}-1`)?.node;
  assert.ok(toggleBtn, "mermaid card renders a Code/Diagram toggle button");
  const imgNode = mdNodes.find((x) => x.node.tag === "image" && x.node.calls.some(([m]) => m === "w"))?.node;
  assert.ok(imgNode, "mermaid card draws the cached SVG with explicit dimensions");

  // The diagram is never shrunk; a wide one scrolls sideways inside its card.
  const [entry] = [...mdPart.mermaidEntries.values()];
  assert.equal(entry.status, "ready");
  assert.equal(mdPart.mermaidDiagramSize({ width: 1400, height: 600 }).w, 1400, "diagram keeps its natural width");
  assert.equal(imgNode.calls.find(([m]) => m === "w")[1][0], entry.width, "card draws the diagram at natural size");
  const diagramArea = mdNodes.find((x) => x.node.id === `mmd-img-${mdPart.id}-1`)?.node;
  assert.ok(diagramArea, "diagram body is its own scroll area");
  assert.ok(diagramArea.calls.some(([m]) => m === "overflow_x_scroll"), "diagram body scrolls sideways");
  assert.ok(mdNodes.some((x) => x.node.tag === "scrollbar" && x.node.id === `horizontal:mmd-img-${mdPart.id}-1`),
    "diagram body pairs a horizontal scrollbar");

  // A fenced code block gets the same treatment.
  const codeArea = mdNodes.find((x) => x.node.id === `md-code-${mdPart.id}-3`)?.node;
  assert.ok(codeArea, "a fenced code block becomes its own scroll area");
  assert.ok(codeArea.calls.some(([m]) => m === "overflow_x_scroll"), "code block scrolls sideways");
  assert.ok(mdNodes.some((x) => x.node.tag === "scrollbar" && x.node.id === `horizontal:md-code-${mdPart.id}-3`),
    "code block pairs a horizontal scrollbar");
  assert.ok(mdNodes.some((x) => x.node.calls.some(([m, args]) => m === "min_w" && args[0] > 700)),
    "a long code line widens the block past the panel");

  // Verify the cached SVG file was written under data/herdr-ade-cache/mermaid/.
  const svgOnDisk = await readFile(join(home, entry.rel), "utf8");
  assert.ok(svgOnDisk.startsWith("<svg") && svgOnDisk.includes("Alpha"));

  // Clicking the toggle switches that card to Code view.
  toggleBtn.onClick({}, cx);
  const codeNodes = walk(nodeOf, mdPart.render(cx));
  const mmdCard = codeNodes.find((x) => x.node.id === `mmd-card-${mdPart.id}-1`)?.node;
  assert.ok(mmdCard);
  const hasDiagramImage = walk(nodeOf, { __node: mmdCard }).some((x) => x.node.tag === "image");
  assert.equal(hasDiagramImage, false, "Code view replaces diagram image with source block");

  // 2. Standalone .mmd file.
  fileText = mmdContent;
  const mmdPart = new EditorPart();
  mmdPart.init({ path: "/repo/chart.mmd", root: "/repo", space: "s1" }, cx);
  await waitFor(() => mmdPart.kind === "mermaid" && mmdPart.mermaidEntries.size > 0
    && [...mmdPart.mermaidEntries.values()].every((e) => e.status === "ready"));
  assert.equal(mmdPart.kind, "mermaid");
  const standaloneNodes = walk(nodeOf, mmdPart.render(cx));
  assert.ok(standaloneNodes.some((x) => x.node.id === `m-edit`), "toolbar shows Edit/Split/Preview");
  assert.ok(standaloneNodes.some((x) => x.node.id === `mmd-${mmdPart.id}`), "standalone mermaid canvas rendered");
  await mdPart.close();
  await mmdPart.close();
});

test("mermaid handles quoted arrows, %% in quotes, long sequence notes, back-edges, mmdc probe dedup, and cache pruning", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "ade-mmd-edge-"));
  t.after(() => rm(home, { recursive: true, force: true }));

  // 1. Flowchart quoted arrows & %% inside quotes stay intact.
  const quoted = renderMermaidSvg('flowchart TD\n  A["input -> output 100%%"] --> B["step 1 --- step 2"]', THEME);
  assert.equal(quoted.unsupported, undefined);
  assert.ok(quoted.svg.includes("input -&gt; output 100%%"), "quoted -> and %% preserved");
  assert.ok(quoted.svg.includes("step 1 --- step 2"), "quoted --- preserved");

  // 2. Sequence diagram expands width for long Note right of and rightmost self-loop label.
  const seq = renderMermaidSvg(`sequenceDiagram
    participant U as User
    participant SCM
    U->>SCM: Click
    Note right of SCM: invalidate({ refs: true }) wipes ALL caches safely
    SCM->>SCM: very long self loop description text`, THEME);
  assert.equal(seq.unsupported, undefined);
  const noteRect = /<rect x="([^"]+)" y="[^"]+" width="([^"]+)" height="[^"]+" rx="4"/.exec(seq.svg);
  assert.ok(noteRect, "note box rendered");
  assert.ok(Number(noteRect[1]) + Number(noteRect[2]) <= seq.width, "long Note right of fits inside SVG width");

  // 3. Back-edge label in TD flowchart expands SVG width cleanly.
  const back = renderMermaidSvg("flowchart TD\n  A[Start] --> B[End]\n  B -->|retry after exponential backoff| A", THEME);
  assert.equal(back.unsupported, undefined);
  assert.ok(back.width >= 260, "TD back-edge label expands canvas width");

  // 4. renderWithMmdc deduplicates concurrent probes and skips unrecognized/half-typed directives.
  let probeCount = 0;
  const { renderWithMmdc, resetMmdcProbe } = await loadPanel("../mods/herdr-ade/lib/mermaid.js?mmdc=1", {
    appHome: () => home,
    exec: async (cmd, args) => {
      if (cmd === "mmdc" && args[0] === "--version") {
        probeCount++;
        await new Promise((r) => setTimeout(r, 15));
        return { code: 1, stdout: "", stderr: "not found" };
      }
      return { code: 1, stdout: "", stderr: "" };
    },
  });
  resetMmdcProbe();
  assert.equal(await renderWithMmdc("flowch\n  A --> B", true), null, "half-typed directive does not probe mmdc");
  assert.equal(probeCount, 0);
  await Promise.all([
    renderWithMmdc("mindmap\n  root((A))", true),
    renderWithMmdc("gantt\n  title X", true),
  ]);
  assert.equal(probeCount, 1, "concurrent recognized diagrams share one mmdc --version probe");

  // 5. Pruning >40 Mermaid SVGs keeps newest active SVG and recreates evicted SVGs on re-render.
  const { EditorPart } = await loadPanel("../mods/herdr-ade/parts/editor.js?prune=1", {
    appHome: () => home,
    readTextFile: async () => "flowchart TD\n  A[Start] --> B[End]\n",
    exec: async () => ({ code: 1, stdout: "", stderr: "" }),
  });
  const cx = context();
  const ed = new EditorPart();
  ed.init({ path: "/repo/live.mmd", root: "/repo", space: "s1" }, cx);
  await waitFor(() => ed.kind === "mermaid" && ed.mermaidEntries.size > 0);
  const firstEntry = [...ed.mermaidEntries.values()][0];
  // Generate 45 distinct diagrams; the newest must exist on disk after pruning.
  let lastEntry = null;
  for (let i = 0; i < 45; i++) {
    lastEntry = await ed.renderOneMermaid(`flowchart TD\n  N${i} --> M${i}`, THEME);
  }
  await new Promise((r) => setTimeout(r, 25));
  const lastSvg = await readFile(join(home, lastEntry.rel), "utf8");
  assert.ok(lastSvg.includes("N44"), "newest diagram survives lexicographic pruning");
  // Simulate external deletion of firstEntry's file: re-rendering it recreates the file on disk.
  await rm(join(home, firstEntry.rel), { force: true });
  const rebuilt = await ed.renderOneMermaid("flowchart TD\n  A[Start] --> B[End]\n", THEME);
  const rebuiltSvg = await readFile(join(home, rebuilt.rel), "utf8");
  assert.ok(rebuiltSvg.includes("Start"), "deleted cached SVG is recreated instead of drawing a broken image");
  await ed.close();
});
