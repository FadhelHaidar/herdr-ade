// Pure-JS, zero-dependency, QuickJS-native Mermaid parser and GPUI resvg-safe
// SVG renderer (no <foreignObject>, explicit theme hex colors, strict XML
// escaping), plus optional local `mmdc` fallback for unsupported diagram types.
import { appHome, exec, checking } from "herdr";
import * as fs from "fs/promises";
import { IMAGE_CACHE, parseImageSize } from "./images.js";

const xmlEscape = (s) =>
  String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");

const splitLinesLabel = (raw) =>
  String(raw ?? "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/\\n/g, "\n")
    .replace(/<\/?(?:b|i|em|strong|code|span|div|p|small|sub|sup)\b[^>]*>/gi, "")
    .split("\n")
    .map((l) => l.trim());

const stripQuotes = (s) => {
  const t = String(s ?? "").trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) return t.slice(1, -1);
  return t;
};

const measureTextWidth = (lines, fontSize = 12.5) => {
  let max = 0;
  for (const line of lines) {
    let w = 0;
    for (let i = 0; i < line.length; i++) {
      const code = line.charCodeAt(i);
      w += code > 0x2e80 ? fontSize * 1.05 : fontSize * 0.58;
    }
    if (w > max) max = w;
  }
  return max;
};

function renderTextBlock(lines, cx, cy, { fill, size = 12.5, anchor = "middle", weight = "500", lineH = 16, font = "sans-serif" }) {
  const list = lines.length ? lines : [""];
  const topY = cy - ((list.length - 1) * lineH) / 2 + size * 0.35;
  const tspans = list
    .map((line, i) => `<tspan x="${cx}" y="${(topY + i * lineH).toFixed(1)}">${xmlEscape(line)}</tspan>`)
    .join("");
  return `<text text-anchor="${anchor}" font-family="${font}" font-size="${size}" font-weight="${weight}" fill="${fill}">${tspans}</text>`;
}

/**
 * Splits Markdown text into alternating `{ kind: "markdown", text }` and
 * `{ kind: "mermaid", source, startLine }` segments, honoring fence char/length
 * nesting per CommonMark.
 */
export function splitMarkdownMermaid(markdown) {
  const text = String(markdown ?? "");
  if (!text) return [{ kind: "markdown", text: "" }];
  const lines = text.split(/\r?\n/);
  const out = [];
  let mdBuf = [];
  let fence = null; // { ch, len, isMermaid, startLine, buf }

  const flushMd = () => {
    if (!mdBuf.length) return;
    const joined = mdBuf.join("\n");
    mdBuf = [];
    if (joined.trim()) out.push({ kind: "markdown", text: joined });
  };

  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx];
    if (!fence) {
      const open = /^ {0,3}(`{3,}|~{3,})[ \t]*(.*)$/.exec(line);
      if (open) {
        const ch = open[1][0], len = open[1].length, info = open[2].trim();
        const isMermaid = ch === "`"
          ? (!info.includes("`") && /^mermaid(?:\s|$)/i.test(info))
          : /^mermaid(?:\s|$)/i.test(info);
        if (isMermaid) {
          flushMd();
          fence = { ch, len, isMermaid: true, startLine: idx + 1, buf: [] };
          continue;
        }
        // Track non-mermaid fence so a nested ```mermaid inside ````markdown stays markdown.
        if (ch !== "`" || !info.includes("`")) {
          fence = { ch, len, isMermaid: false, startLine: idx + 1, buf: [line] };
          continue;
        }
      }
      mdBuf.push(line);
    } else {
      const close = new RegExp(`^ {0,3}${fence.ch}{${fence.len},}[ \\t]*$`).test(line);
      if (close) {
        if (fence.isMermaid) out.push({ kind: "mermaid", source: fence.buf.join("\n"), startLine: fence.startLine });
        else { fence.buf.push(line); mdBuf.push(...fence.buf); }
        fence = null;
      } else {
        fence.buf.push(line);
      }
    }
  }
  if (fence) {
    if (fence.isMermaid) out.push({ kind: "mermaid", source: fence.buf.join("\n"), startLine: fence.startLine });
    else mdBuf.push(...fence.buf);
  }
  flushMd();
  if (!out.some((s) => s.kind === "mermaid")) return [{ kind: "markdown", text }];
  return out;
}

/**
 * Like `splitMarkdownMermaid`, but every top-level fenced block that is not a
 * Mermaid diagram becomes its own `{ kind: "code", lang, source }` segment
 * instead of staying inside the Markdown text, so the preview can put a
 * horizontal scroll area around it. Fences keep the same char/length nesting
 * rules: a ```mermaid inside a ````markdown block is code, not a diagram.
 */
export function splitMarkdownBlocks(markdown) {
  return splitMarkdownMermaid(markdown)
    .flatMap((seg) => (seg.kind === "markdown" ? splitMarkdownCode(seg.text) : [seg]));
}

const REF_DEF_RE = /^ {0,3}\[[^\]]+\]:[ \t]*\S/;
const ATX_HEADING_RE = /^ {0,3}#{1,6}(?:[ \t]|$)/;
const HTML_OPEN_RE = /^ {0,3}<(details|table|div|pre|style|script|section|article|blockquote)\b[^>]*>/i;
const WIDE_CHAR_RE = /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE6F\uFF00-\uFF60\uFFE0-\uFFE6]/;
const MAX_PROSE_CHUNKS = 12;
const MIN_CHUNK_LINES = 32;
const MIN_CHUNK_CHARS = 1600;
const WIDE_CODE_COLS = 44;

export function maxCodeColumns(source) {
  let max = 0;
  for (const line of String(source ?? "").split("\n")) {
    let cols = 0;
    for (const ch of line) {
      if (ch === "\t") cols += 4 - (cols % 4);
      else cols += WIDE_CHAR_RE.test(ch) ? 2 : 1;
    }
    if (cols > max) max = cols;
  }
  return max;
}

export function refenceCode(source, lang = "") {
  const s = String(source ?? "");
  let maxTicks = 2;
  for (const m of s.matchAll(/`+/g)) maxTicks = Math.max(maxTicks, m[0].length);
  const fence = "`".repeat(maxTicks + 1);
  return `${fence}${lang}\n${s}\n${fence}`;
}

function splitAtomicProseBlocks(text) {
  const lines = String(text ?? "").split(/\r?\n/);
  const blocks = [];
  let buf = [];
  let openTag = null;

  const flush = () => {
    while (buf.length && !buf[0].trim()) buf.shift();
    while (buf.length && !buf[buf.length - 1].trim()) buf.pop();
    if (!buf.length) return;
    blocks.push(buf.join("\n"));
    buf = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (openTag) {
      buf.push(line);
      if (new RegExp(`</${openTag}\\s*>`, "i").test(line)) openTag = null;
      continue;
    }
    if (!line.trim()) {
      // Keep indented continuations (multi-paragraph list items, indented code)
      // attached to the block above.
      let next = i + 1;
      while (next < lines.length && !lines[next].trim()) next++;
      if (next < lines.length && /^(?:  |\t)/.test(lines[next])) {
        buf.push(line);
        continue;
      }
      flush();
      continue;
    }
    if (buf.length && ATX_HEADING_RE.test(line)) {
      flush();
    }
    const htmlMatch = HTML_OPEN_RE.exec(line);
    if (htmlMatch) {
      const tag = htmlMatch[1].toLowerCase();
      if (!new RegExp(`</${tag}\\s*>`, "i").test(line)) openTag = tag;
    }
    buf.push(line);
  }
  flush();
  return blocks;
}

function coalesceProseBlocks(rawBlocks, targetLines, targetChars, refDefs) {
  if (!rawBlocks.length) return [];
  const chunks = [];
  let cur = [];
  let curLines = 0;
  let curChars = 0;

  const flush = () => {
    if (!cur.length) return;
    let body = cur.join("\n\n");
    cur = [];
    curLines = 0;
    curChars = 0;
    if (refDefs && body.includes("[") && !REF_DEF_RE.test(body)) {
      body = `${body}\n\n${refDefs}`;
    }
    chunks.push({ kind: "markdown", text: body });
  };

  const headingLines = Math.max(10, Math.floor(targetLines / 2));
  const headingChars = Math.floor(targetChars / 2);
  for (const block of rawBlocks) {
    const lines = block.split("\n").length;
    const chars = block.length;
    const isHeading = ATX_HEADING_RE.test(block);
    if (cur.length && (
      (isHeading && (curLines >= headingLines || curChars >= headingChars))
      || curLines + lines > targetLines
      || curChars + chars > targetChars
    )) {
      flush();
    }
    cur.push(block);
    curLines += lines;
    curChars += chars;
  }
  flush();
  return chunks;
}

/**
 * Splits Markdown into coarse top-level chunks (bounded to ~12 prose chunks so
 * GPUI paints far fewer TextView entities per scroll frame) plus Mermaid cards
 * and wide fenced code blocks. Narrow fenced code blocks stay inline inside
 * prose so they don't add nested scroll containers and extra TextView splits.
 */
export function splitMarkdownScrollBlocks(markdown) {
  const base = splitMarkdownBlocks(markdown);
  const defs = [];
  let totalProseLines = 0;
  let totalProseChars = 0;
  for (const seg of base) {
    if (seg.kind === "markdown") {
      totalProseChars += seg.text.length;
      const lines = seg.text.split(/\r?\n/);
      totalProseLines += lines.length;
      for (const line of lines) {
        if (REF_DEF_RE.test(line)) defs.push(line);
      }
    } else if (seg.kind === "code" && maxCodeColumns(seg.source) <= WIDE_CODE_COLS) {
      totalProseChars += seg.source.length + 12;
      totalProseLines += seg.source.split("\n").length + 2;
    }
  }
  const refDefs = defs.join("\n");
  const targetLines = Math.max(MIN_CHUNK_LINES, Math.ceil(totalProseLines / MAX_PROSE_CHUNKS));
  const targetChars = Math.max(MIN_CHUNK_CHARS, Math.ceil(totalProseChars / MAX_PROSE_CHUNKS));
  const out = [];
  let pendingRaw = [];

  const flushProse = () => {
    if (!pendingRaw.length) return;
    out.push(...coalesceProseBlocks(pendingRaw, targetLines, targetChars, refDefs));
    pendingRaw = [];
  };

  for (const seg of base) {
    if (seg.kind === "markdown") {
      pendingRaw.push(...splitAtomicProseBlocks(seg.text));
      continue;
    }
    if (seg.kind === "code" && maxCodeColumns(seg.source) <= WIDE_CODE_COLS) {
      pendingRaw.push(refenceCode(seg.source, seg.lang ?? ""));
      continue;
    }
    flushProse();
    out.push(seg);
  }
  flushProse();
  return out.length ? out : [{ kind: "markdown", text: String(markdown ?? "") }];
}

function splitMarkdownCode(text) {
  const lines = text.split(/\r?\n/);
  const out = [];
  let mdBuf = [];
  let fence = null; // { ch, len, lang, buf }

  const flushMd = () => {
    if (!mdBuf.length) return;
    const joined = mdBuf.join("\n");
    mdBuf = [];
    if (joined.trim()) out.push({ kind: "markdown", text: joined });
  };

  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx];
    if (!fence) {
      const open = /^ {0,3}(`{3,}|~{3,})[ \t]*(.*)$/.exec(line);
      if (open) {
        const ch = open[1][0], len = open[1].length, info = open[2].trim();
        // A backtick fence whose info string holds a backtick is inline code, not a fence.
        if (ch !== "`" || !info.includes("`")) {
          flushMd();
          fence = { ch, len, lang: (info.split(/\s+/)[0] ?? "").toLowerCase(), buf: [] };
          continue;
        }
      }
      mdBuf.push(line);
    } else {
      const close = new RegExp(`^ {0,3}${fence.ch}{${fence.len},}[ \\t]*$`).test(line);
      if (close) {
        out.push({ kind: "code", lang: fence.lang, source: fence.buf.join("\n") });
        fence = null;
      } else {
        fence.buf.push(line);
      }
    }
  }
  if (fence) out.push({ kind: "code", lang: fence.lang, source: fence.buf.join("\n") });
  flushMd();
  return out.length ? out : [{ kind: "markdown", text }];
}

function stripLeadingComments(source) {
  let s = String(source ?? "").replace(/^\uFEFF/, "");
  for (;;) {
    s = s.replace(/^[ \t\r\n]+/, "");
    if (s.startsWith("%%{")) {
      const end = s.indexOf("}%%");
      if (end !== -1) { s = s.slice(end + 3); continue; }
    }
    if (s.startsWith("%%")) {
      const nl = s.indexOf("\n");
      s = nl === -1 ? "" : s.slice(nl + 1);
      continue;
    }
    break;
  }
  return s;
}

function stripLineComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === "\\" && i + 1 < line.length) { i++; continue; }
      if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === "%" && line[i + 1] === "%") return line.slice(0, i);
  }
  return line;
}

function cleanLines(source) {
  const stripped = String(source ?? "").replace(/%%\{[\s\S]*?\}%%/g, "");
  return stripped
    .split(/\r?\n/)
    .map((l) => stripLineComment(l).trim())
    .filter(Boolean);
}

/** Identifies the Mermaid diagram type from its leading directive. */
export function detectDiagramType(source) {
  const head = stripLeadingComments(source);
  if (!head) return "unknown";
  const first = head.split(/[\s{;]/)[0];
  if (/^(?:flowchart|graph)$/i.test(first)) return "flowchart";
  if (/^sequenceDiagram$/i.test(first)) return "sequenceDiagram";
  if (/^stateDiagram(?:-v2)?$/i.test(first)) return "stateDiagram";
  if (/^pie$/i.test(first)) return "pie";
  if (/^classDiagram(?:-v2)?$/i.test(first)) return "classDiagram";
  if (/^erDiagram$/i.test(first)) return "erDiagram";
  return first || "unknown";
}

function palette(th = {}) {
  return {
    bg: th.background ?? "#16181d",
    card: th.raised ?? "#20242c",
    border: th.border ?? "#383e4a",
    fg: th.foreground ?? "#e6edf3",
    muted: th.muted ?? "#9aa4b2",
    dim: th.dim ?? "#6e7681",
    accent: th.accent ?? "#5b8def",
    colors: [th.ansi4 ?? "#5b8def", th.ansi2 ?? "#3fae6a", th.ansi3 ?? "#e3814f", th.ansi5 ?? "#8b7cf6", th.ansi6 ?? "#22a99a", th.ansi1 ?? "#d9649a"],
  };
}

// ── 1. Layered Graph Engine (Flowchart, State, Class, ER) ────────────────────

function splitStatements(line) {
  const out = [];
  let cur = "", q = null, dRound = 0, dSq = 0, dCurly = 0;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) {
      cur += ch;
      if (ch === q && line[i - 1] !== "\\") q = null;
      continue;
    }
    if (ch === '"' || ch === "'") { q = ch; cur += ch; continue; }
    if (ch === "(") dRound++;
    else if (ch === ")" && dRound > 0) dRound--;
    else if (ch === "[") dSq++;
    else if (ch === "]" && dSq > 0) dSq--;
    else if (ch === "{") dCurly++;
    else if (ch === "}" && dCurly > 0) dCurly--;
    if (ch === ";" && !dRound && !dSq && !dCurly) {
      if (cur.trim()) out.push(cur.trim());
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

function parseNodeToken(raw) {
  const s = raw.trim();
  if (!s) return null;
  const m = /^([A-Za-z0-9_.-]+)\s*(.*)$/.exec(s);
  if (!m) return null;
  const id = m[1], rest = m[2].trim();
  if (!rest) return { id, label: null, shape: null };
  const patterns = [
    [/^\(\[([\s\S]*)\]\)$/, "stadium"],
    [/^\(\(([\s\S]*)\)\)$/, "circle"],
    [/^\[\(([\s\S]*)\)\]$/, "db"],
    [/^\[\[([\s\S]*)\]\]$/, "sub"],
    [/^\{\{([\s\S]*)\}\}$/, "hex"],
    [/^\[([\s\S]*)\]$/, "rect"],
    [/^\(([\s\S]*)\)$/, "rounded"],
    [/^\{([\s\S]*)\}$/, "diamond"],
    [/^>([\s\S]*)\]$/, "rounded"],
  ];
  for (const [re, shape] of patterns) {
    const hit = re.exec(rest);
    if (hit) return { id, label: stripQuotes(hit[1]), shape };
  }
  return { id, label: null, shape: null };
}

function parseFlowchart(source) {
  const lines = cleanLines(source);
  if (!lines.length) return null;
  const head = /^(?:flowchart|graph)(?:\s+(TD|TB|LR|RL|BT))?/i.exec(lines[0]);
  if (!head) return null;
  let dir = (head[1] ?? "TD").toUpperCase();
  if (dir === "TB") dir = "TD";

  const nodes = new Map();
  const edges = [];
  const subgraphs = [];
  const sgStack = [];

  const ensureNode = (raw) => {
    const parsed = parseNodeToken(raw);
    if (!parsed) return null;
    let node = nodes.get(parsed.id);
    if (!node) {
      node = { id: parsed.id, label: parsed.label ?? parsed.id, shape: parsed.shape ?? "rect" };
      nodes.set(parsed.id, node);
    } else {
      if (parsed.label !== null) node.label = parsed.label;
      if (parsed.shape !== null) node.shape = parsed.shape;
    }
    for (const sg of sgStack) sg.members.add(parsed.id);
    return node.id;
  };

  // Match Mermaid arrow operators at depth 0 outside quotes/brackets so quoted labels like
  // A["input -> output"] --> B["step --- next"] are never split inside node text.
  const LINK_PREFIX_RE = /^(<-->|<==>|-\.->|-.-[->]?|==>|<--|-->|---|===|->)(?:\|([^|]*)\|)?/;
  const splitFlowLinks = (stmt) => {
    const parts = [];
    let start = 0, depth = 0, quote = null;
    for (let i = 0; i < stmt.length; i++) {
      const c = stmt[i];
      if (quote) {
        if (c === "\\" && i + 1 < stmt.length) { i++; continue; }
        if (c === quote) quote = null;
        continue;
      }
      if (c === '"' || c === "'") { quote = c; continue; }
      if (c === "[" || c === "(" || c === "{") { depth++; continue; }
      if (c === "]" || c === ")" || c === "}") { depth = Math.max(0, depth - 1); continue; }
      if (depth === 0 && (c === "-" || c === "=" || c === "<")) {
        const m = LINK_PREFIX_RE.exec(stmt.slice(i));
        if (m) {
          parts.push({ node: stmt.slice(start, i), op: m[1], label: m[2] ? stripQuotes(m[2]) : "" });
          i += m[0].length - 1;
          start = i + 1;
        }
      }
    }
    if (!parts.length) return null;
    parts.push({ node: stmt.slice(start), op: null, label: "" });
    return parts;
  };
  const TEXT_LINK_RE = /^(.*?)\s+(?:--\s+(.+?)\s+-->|-\.\s+(.+?)\s+\.->|==\s+(.+?)\s+==>)\s+(.*)$/;

  for (const rawLine of lines.slice(1)) {
    for (const stmt of splitStatements(rawLine)) {
      if (/^(?:classDef|class|style|linkStyle|click)\b/i.test(stmt)) continue;
      const dMatch = /^direction\s+(TD|TB|LR|RL|BT)$/i.exec(stmt);
      if (dMatch) {
        if (!sgStack.length) dir = dMatch[1].toUpperCase() === "TB" ? "TD" : dMatch[1].toUpperCase();
        continue;
      }
      if (/^subgraph\b/i.test(stmt)) {
        const rest = stmt.slice(8).trim();
        const bracket = /^([A-Za-z0-9_.-]+)\s*\[(.+)\]$/.exec(rest);
        const title = bracket ? stripQuotes(bracket[2]) : stripQuotes(rest);
        const sg = { id: bracket ? bracket[1] : `sg_${subgraphs.length}`, title, members: new Set() };
        subgraphs.push(sg);
        sgStack.push(sg);
        continue;
      }
      if (/^end$/i.test(stmt)) {
        sgStack.pop();
        continue;
      }
      // Handle `-- label -->` / `-. label .->` / `== label ==>` form first (only when left side has balanced quotes/brackets).
      const tl = TEXT_LINK_RE.exec(stmt);
      if (tl) {
        let q = null, d = 0;
        for (const ch of tl[1]) {
          if (q) { if (ch === q) q = null; }
          else if (ch === '"' || ch === "'") q = ch;
          else if (ch === "[" || ch === "(" || ch === "{") d++;
          else if (ch === "]" || ch === ")" || ch === "}") d = Math.max(0, d - 1);
        }
        if (!q && d === 0) {
          const left = tl[1], label = stripQuotes(tl[2] ?? tl[3] ?? tl[4]), right = tl[5];
          const style = tl[3] ? "dashed" : tl[4] ? "thick" : "solid";
          const froms = left.split("&").map((x) => ensureNode(x)).filter(Boolean);
          const tos = right.split("&").map((x) => ensureNode(x)).filter(Boolean);
          for (const f of froms) for (const t of tos) edges.push({ from: f, to: t, label, style, arrowEnd: true, arrowStart: false });
          continue;
        }
      }
      // Split chained links `A -->|x| B --> C` outside quotes & brackets.
      const parts = splitFlowLinks(stmt);
      if (!parts) {
        for (const tok of stmt.split("&")) ensureNode(tok);
        continue;
      }
      for (let i = 0; i < parts.length - 1; i++) {
        const op = parts[i].op;
        const style = op.includes(".") ? "dashed" : op.includes("=") ? "thick" : "solid";
        const arrowEnd = op.endsWith(">");
        const arrowStart = op.startsWith("<");
        const froms = parts[i].node.split("&").map((x) => ensureNode(x)).filter(Boolean);
        const tos = parts[i + 1].node.split("&").map((x) => ensureNode(x)).filter(Boolean);
        for (const f of froms) {
          for (const t of tos) edges.push({ from: f, to: t, label: parts[i].label, style, arrowEnd, arrowStart });
        }
      }
    }
  }
  if (!nodes.size) return null;
  return { dir, nodes, edges, subgraphs };
}

function parseStateDiagram(source) {
  const lines = cleanLines(source);
  if (!lines.length || !/^stateDiagram/i.test(lines[0])) return null;
  let dir = "TD", starSeq = 0;
  const nodes = new Map();
  const edges = [];
  const subgraphs = [];
  const sgStack = [];

  const ensureState = (raw, role) => {
    const s = raw.trim();
    if (s === "[*]") {
      const id = `__star_${role}_${++starSeq}`;
      nodes.set(id, { id, label: "", shape: role === "start" ? "start" : "end" });
      for (const sg of sgStack) sg.members.add(id);
      return id;
    }
    const id = s.replace(/\s+/g, "_");
    if (!nodes.has(id)) nodes.set(id, { id, label: s, shape: "rounded" });
    for (const sg of sgStack) sg.members.add(id);
    return id;
  };

  for (const rawLine of lines.slice(1)) {
    const dMatch = /^direction\s+(TD|TB|LR|RL|BT)$/i.exec(rawLine);
    if (dMatch) { dir = dMatch[1].toUpperCase() === "TB" ? "TD" : dMatch[1].toUpperCase(); continue; }
    if (/^note\b/i.test(rawLine) || /^end note$/i.test(rawLine)) continue;
    const compOpen = /^state\s+(?:"([^"]+)"\s+as\s+)?([A-Za-z0-9_.-]+)\s*\{$/i.exec(rawLine);
    if (compOpen) {
      const sg = { id: compOpen[2], title: compOpen[1] ?? compOpen[2], members: new Set() };
      subgraphs.push(sg);
      sgStack.push(sg);
      continue;
    }
    if (rawLine === "}") { sgStack.pop(); continue; }
    const alias = /^state\s+"([^"]+)"\s+as\s+([A-Za-z0-9_.-]+)$/i.exec(rawLine);
    if (alias) {
      const n = nodes.get(alias[2]) ?? { id: alias[2], label: alias[1], shape: "rounded" };
      n.label = alias[1];
      nodes.set(alias[2], n);
      for (const sg of sgStack) sg.members.add(alias[2]);
      continue;
    }
    const tr = /^(.+?)\s*-->\s*([^:]+?)(?:\s*:\s*(.+))?$/.exec(rawLine);
    if (tr) {
      const from = ensureState(tr[1], "start");
      const to = ensureState(tr[2], "end");
      edges.push({ from, to, label: tr[3]?.trim() ?? "", style: "solid", arrowEnd: true, arrowStart: false });
      continue;
    }
    const desc = /^([A-Za-z0-9_.-]+)\s*:\s*(.+)$/.exec(rawLine);
    if (desc) {
      const n = nodes.get(desc[1]) ?? { id: desc[1], label: desc[1], shape: "rounded" };
      n.label = `${desc[1]}\n${desc[2].trim()}`;
      nodes.set(desc[1], n);
      for (const sg of sgStack) sg.members.add(desc[1]);
    }
  }
  if (!nodes.size) return null;
  return { dir, nodes, edges, subgraphs };
}

function parseClassDiagram(source) {
  const lines = cleanLines(source);
  if (!lines.length || !/^classDiagram/i.test(lines[0])) return null;
  let dir = "TD";
  const classes = new Map();
  const edges = [];

  const ensureClass = (name, display = null) => {
    const id = name.replace(/[~<>]/g, "_").trim();
    if (!id) return null;
    let cls = classes.get(id);
    if (!cls) {
      cls = { id, name: display || name.trim(), stereotype: "", fields: [], methods: [] };
      classes.set(id, cls);
    } else if (display) {
      cls.name = display;
    }
    return cls;
  };

  let curClass = null;
  const REL_RE = /^([A-Za-z0-9_<>~.-]+)(?:\s+"([^"]*)")?\s+(<\|--|\*--|o--|<--|<\.\.|<\|\.\.|--\|>|--\*|--o|-->|\.\.>|\.\.\|>|--|\.\.)\s+(?:"([^"]*)"\s+)?([A-Za-z0-9_<>~.-]+)(?:\s*:\s*(.+))?$/;

  for (const line of lines.slice(1)) {
    const dMatch = /^direction\s+(TD|TB|LR|RL|BT)$/i.exec(line);
    if (dMatch) { dir = dMatch[1].toUpperCase() === "TB" ? "TD" : dMatch[1].toUpperCase(); continue; }
    if (curClass) {
      if (line === "}") { curClass = null; continue; }
      const st = /^<<(.+)>>$/.exec(line);
      if (st) { curClass.stereotype = `«${st[1].trim()}»`; continue; }
      if (line.includes("(")) curClass.methods.push(line);
      else curClass.fields.push(line);
      continue;
    }
    const open = /^class\s+([A-Za-z0-9_<>~.-]+)(?:\s*\["([^"]+)"\])?\s*\{?$/.exec(line);
    if (open) {
      const cls = ensureClass(open[1], open[2] ?? null);
      if (line.endsWith("{")) curClass = cls;
      continue;
    }
    const rel = REL_RE.exec(line);
    if (rel) {
      const a = ensureClass(rel[1]), b = ensureClass(rel[5]);
      const op = rel[3], lbl = [rel[2], rel[6]?.trim(), rel[4]].filter(Boolean).join(" ");
      const style = op.includes("..") ? "dashed" : "solid";
      edges.push({ from: a.id, to: b.id, label: lbl, style, arrowEnd: /[>*o]$/.test(op), arrowStart: /^[<*o]/.test(op) });
      continue;
    }
    const mem = /^([A-Za-z0-9_<>~.-]+)\s*:\s*(.+)$/.exec(line);
    if (mem) {
      const cls = ensureClass(mem[1]);
      const member = mem[2].trim();
      const st = /^<<(.+)>>$/.exec(member);
      if (st) cls.stereotype = `«${st[1].trim()}»`;
      else if (member.includes("(")) cls.methods.push(member);
      else cls.fields.push(member);
    }
  }
  if (!classes.size) return null;
  const nodes = new Map();
  for (const cls of classes.values()) {
    nodes.set(cls.id, { id: cls.id, label: cls.name, shape: "class", cls });
  }
  return { dir, nodes, edges, subgraphs: [] };
}

function parseErDiagram(source) {
  const lines = cleanLines(source);
  if (!lines.length || !/^erDiagram/i.test(lines[0])) return null;
  let dir = "TD";
  const entities = new Map();
  const edges = [];

  const ensureEntity = (name) => {
    const id = name.trim();
    if (!entities.has(id)) entities.set(id, { id, attrs: [] });
    return entities.get(id);
  };

  let cur = null;
  const cardText = (tok) => {
    if (tok.includes("{") || tok.includes("}")) return tok.includes("o") ? "0..*" : "1..*";
    return tok.includes("o") ? "0..1" : "1";
  };
  const REL_RE = /^([A-Za-z0-9_-]+)\s+([|o}]{1,2})(--|\.\.)([|o{]{1,2})\s+([A-Za-z0-9_-]+)(?:\s*:\s*(.+))?$/;

  for (const line of lines.slice(1)) {
    const dMatch = /^direction\s+(TD|TB|LR|RL|BT)$/i.exec(line);
    if (dMatch) { dir = dMatch[1].toUpperCase() === "TB" ? "TD" : dMatch[1].toUpperCase(); continue; }
    if (cur) {
      if (line === "}") { cur = null; continue; }
      cur.attrs.push(line.replace(/\s+"[^"]*"\s*$/, "").trim());
      continue;
    }
    const open = /^([A-Za-z0-9_-]+)\s*\{$/.exec(line);
    if (open) { cur = ensureEntity(open[1]); continue; }
    const rel = REL_RE.exec(line);
    if (rel) {
      const a = ensureEntity(rel[1]), b = ensureEntity(rel[5]);
      const label = stripQuotes(rel[6] ?? "");
      const fullLabel = `${cardText(rel[2])} ${label} ${cardText(rel[4])}`.trim();
      edges.push({ from: a.id, to: b.id, label: fullLabel, style: rel[3] === ".." ? "dashed" : "solid", arrowEnd: true, arrowStart: false });
      continue;
    }
    const bare = /^([A-Za-z0-9_-]+)$/.exec(line);
    if (bare) ensureEntity(bare[1]);
  }
  if (!entities.size) return null;
  const nodes = new Map();
  for (const ent of entities.values()) {
    nodes.set(ent.id, { id: ent.id, label: ent.id, shape: "er", ent });
  }
  return { dir, nodes, edges, subgraphs: [] };
}

function measureGraphNode(node) {
  if (node.shape === "start" || node.shape === "end") {
    return { w: 22, h: 22, lines: [] };
  }
  if (node.shape === "class") {
    const cls = node.cls;
    const headLines = cls.stereotype ? [cls.stereotype, cls.name] : [cls.name];
    const allLines = [...headLines, ...cls.fields, ...cls.methods];
    const w = Math.max(120, Math.ceil(measureTextWidth(allLines, 12)) + 28);
    const headH = headLines.length * 17 + 12;
    const fieldH = cls.fields.length ? cls.fields.length * 16 + 10 : 0;
    const methodH = cls.methods.length ? cls.methods.length * 16 + 10 : 0;
    return { w, h: headH + fieldH + methodH, headH, fieldH, methodH, headLines };
  }
  if (node.shape === "er") {
    const ent = node.ent;
    const allLines = [ent.id, ...ent.attrs];
    const w = Math.max(120, Math.ceil(measureTextWidth(allLines, 12)) + 28);
    const headH = 28;
    const bodyH = ent.attrs.length ? ent.attrs.length * 17 + 10 : 0;
    return { w, h: headH + bodyH, headH, bodyH };
  }
  const lines = splitLinesLabel(node.label);
  const tw = measureTextWidth(lines, 12.5);
  const th = lines.length * 16;
  if (node.shape === "diamond") {
    return { w: Math.max(76, Math.ceil(tw * 1.45) + 34), h: Math.max(54, Math.ceil(th * 1.6) + 28), lines };
  }
  if (node.shape === "circle") {
    const d = Math.max(48, Math.ceil(Math.max(tw, th)) + 26);
    return { w: d, h: d, lines };
  }
  const padX = node.shape === "stadium" || node.shape === "sub" ? 36 : 28;
  const padY = node.shape === "db" ? 26 : 18;
  return { w: Math.max(68, Math.ceil(tw) + padX), h: Math.max(36, Math.ceil(th) + padY), lines };
}

function renderLayeredGraph(graph, th, diagramType) {
  const pal = palette(th);
  const { dir, nodes, edges, subgraphs } = graph;
  const horiz = dir === "LR" || dir === "RL";
  const reverse = dir === "BT" || dir === "RL";

  // 1. Cycle-safe topological layering.
  const ids = [...nodes.keys()];
  const out = new Map(ids.map((id) => [id, []]));
  const inDeg = new Map(ids.map((id) => [id, 0]));
  for (const e of edges) {
    if (e.from === e.to) continue;
    out.get(e.from)?.push(e.to);
    inDeg.set(e.to, (inDeg.get(e.to) ?? 0) + 1);
  }
  const visiting = new Set(), visited = new Set(), dagOut = new Map(ids.map((id) => [id, []]));
  const dfs = (u) => {
    visiting.add(u);
    for (const v of out.get(u) ?? []) {
      if (visiting.has(v)) continue;
      dagOut.get(u).push(v);
      if (!visited.has(v)) dfs(v);
    }
    visiting.delete(u);
    visited.add(u);
  };
  for (const id of ids) if ((inDeg.get(id) ?? 0) === 0 && !visited.has(id)) dfs(id);
  for (const id of ids) if (!visited.has(id)) dfs(id);

  const rank = new Map(ids.map((id) => [id, 0]));
  for (let pass = 0; pass < ids.length; pass++) {
    let changed = false;
    for (const u of ids) {
      for (const v of dagOut.get(u) ?? []) {
        if ((rank.get(v) ?? 0) <= (rank.get(u) ?? 0)) {
          rank.set(v, (rank.get(u) ?? 0) + 1);
          changed = true;
        }
      }
    }
    if (!changed) break;
  }

  // Group by layer and order within layers.
  const layers = [];
  for (const id of ids) {
    const r = rank.get(id) ?? 0;
    while (layers.length <= r) layers.push([]);
    layers[r].push(id);
  }
  const metrics = new Map();
  for (const [id, node] of nodes) metrics.set(id, measureGraphNode(node));

  const layerGap = horiz ? 64 : 52;
  const itemGap = horiz ? 26 : 32;
  const pad = 28;
  const hasSubgraphs = subgraphs.some((s) => s.members.size > 0);
  // Reserve headroom above LR graphs when back-edges arch over top nodes/subgraphs.
  const horizBackEdges = horiz
    ? edges.filter((e) => e.from !== e.to && (rank.get(e.from) ?? 0) >= (rank.get(e.to) ?? 0))
    : [];
  const backHeadroom = horizBackEdges.length
    ? 24 + Math.min(3, horizBackEdges.length - 1) * 16 + (horizBackEdges.some((e) => e.label) ? 18 : 6)
    : 0;
  const topOffset = (hasSubgraphs ? 44 : pad) + backHeadroom;

  const layerBreadths = layers.map((layer) =>
    layer.reduce((acc, id, idx) => {
      const m = metrics.get(id);
      return acc + (horiz ? m.h : m.w) + (idx ? itemGap : 0);
    }, 0),
  );
  const maxBreadth = Math.max(120, ...layerBreadths);

  const pos = new Map();
  let mainCoord = horiz ? pad : topOffset;
  const orderedLayers = reverse ? [...layers].reverse() : layers;
  for (const layer of orderedLayers) {
    let maxDepth = 0;
    const totalB = layer.reduce((acc, id, idx) => {
      const m = metrics.get(id);
      maxDepth = Math.max(maxDepth, horiz ? m.w : m.h);
      return acc + (horiz ? m.h : m.w) + (idx ? itemGap : 0);
    }, 0);
    let crossCoord = (horiz ? topOffset : pad) + (maxBreadth - totalB) / 2;
    for (const id of layer) {
      const m = metrics.get(id);
      const x = horiz ? mainCoord + (maxDepth - m.w) / 2 : crossCoord;
      const y = horiz ? crossCoord : mainCoord + (maxDepth - m.h) / 2;
      pos.set(id, { x, y, w: m.w, h: m.h, cx: x + m.w / 2, cy: y + m.h / 2 });
      crossCoord += (horiz ? m.h : m.w) + itemGap;
    }
    mainCoord += maxDepth + layerGap;
  }

  let width = horiz ? mainCoord - layerGap + pad : maxBreadth + pad * 2;
  let height = horiz ? maxBreadth + topOffset + pad : mainCoord - layerGap + pad;

  const defs = `<defs>
    <marker id="mmd-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerUnits="userSpaceOnUse" markerWidth="8" markerHeight="8" orient="auto">
      <path d="M 1 1 L 9 5 L 1 9 z" fill="${pal.muted}"/>
    </marker>
    <marker id="mmd-arrow-start" viewBox="0 0 10 10" refX="2" refY="5" markerUnits="userSpaceOnUse" markerWidth="8" markerHeight="8" orient="auto">
      <path d="M 9 1 L 1 5 L 9 9 z" fill="${pal.muted}"/>
    </marker>
  </defs>`;

  const parts = [];
  // Draw subgraphs behind edges and nodes.
  for (const sg of subgraphs) {
    const boxes = [...sg.members].map((id) => pos.get(id)).filter(Boolean);
    if (!boxes.length) continue;
    const minX = Math.min(...boxes.map((b) => b.x)) - 14;
    const minY = Math.min(...boxes.map((b) => b.y)) - 28;
    const maxX = Math.max(...boxes.map((b) => b.x + b.w)) + 14;
    const maxY = Math.max(...boxes.map((b) => b.y + b.h)) + 14;
    width = Math.max(width, maxX + pad);
    height = Math.max(height, maxY + pad);
    parts.push(`<rect x="${minX}" y="${minY}" width="${maxX - minX}" height="${maxY - minY}" rx="8" fill="${pal.card}" fill-opacity="0.45" stroke="${pal.border}" stroke-width="1.2"/>`);
    if (sg.title) {
      parts.push(`<text x="${minX + 10}" y="${minY + 17}" font-family="sans-serif" font-size="11.5" font-weight="600" fill="${pal.muted}">${xmlEscape(sg.title)}</text>`);
    }
  }

  // Draw edges.
  let backEdgeIdx = 0;
  for (const e of edges) {
    const a = pos.get(e.from), b = pos.get(e.to);
    if (!a || !b) continue;
    const strokeW = e.style === "thick" ? "2.4" : "1.5";
    const dash = e.style === "dashed" ? ' stroke-dasharray="5,4"' : "";
    const markerEnd = e.arrowEnd ? ' marker-end="url(#mmd-arrow)"' : "";
    const markerStart = e.arrowStart ? ' marker-start="url(#mmd-arrow-start)"' : "";
    let d, lx, ly;
    if (e.from === e.to) {
      const sx = a.x + a.w, sy = a.cy - 6, ex = a.x + a.w, ey = a.cy + 6;
      const ox = a.x + a.w + 34;
      d = `M ${sx} ${sy} C ${ox} ${sy - 20}, ${ox} ${ey + 20}, ${ex} ${ey}`;
      lx = ox + 6; ly = a.cy;
      width = Math.max(width, ox + 40);
    } else {
      const ra = rank.get(e.from) ?? 0, rb = rank.get(e.to) ?? 0;
      const isBack = ra >= rb;
      if (!isBack) {
        if (horiz) {
          const sx = reverse ? a.x : a.x + a.w, sy = a.cy;
          const ex = reverse ? b.x + b.w : b.x, ey = b.cy;
          const mx = (sx + ex) / 2;
          d = `M ${sx} ${sy} C ${mx} ${sy}, ${mx} ${ey}, ${ex} ${ey}`;
          lx = mx; ly = (sy + ey) / 2;
        } else {
          const sx = a.cx, sy = reverse ? a.y : a.y + a.h;
          const ex = b.cx, ey = reverse ? b.y + b.h : b.y;
          const my = (sy + ey) / 2;
          d = `M ${sx} ${sy} C ${sx} ${my}, ${ex} ${my}, ${ex} ${ey}`;
          lx = (sx + ex) / 2; ly = my;
        }
      } else {
        const lane = 24 + (backEdgeIdx++ % 4) * 16;
        if (horiz) {
          const sx = a.cx, sy = a.y, ex = b.cx, ey = b.y;
          const topY = Math.max(16, Math.min(sy, ey) - lane);
          d = `M ${sx} ${sy} C ${sx} ${topY}, ${ex} ${topY}, ${ex} ${ey}`;
          lx = (sx + ex) / 2; ly = topY;
        } else {
          const sx = a.x + a.w, sy = a.cy, ex = b.x + b.w, ey = b.cy;
          const rightX = Math.max(sx, ex) + lane;
          width = Math.max(width, rightX + 36);
          d = `M ${sx} ${sy} C ${rightX} ${sy}, ${rightX} ${ey}, ${ex} ${ey}`;
          lx = rightX; ly = (sy + ey) / 2;
        }
      }
    }
    parts.push(`<path d="${d}" fill="none" stroke="${pal.muted}" stroke-width="${strokeW}"${dash}${markerEnd}${markerStart}/>`);
    if (e.label) {
      const lines = splitLinesLabel(e.label);
      const lw = Math.ceil(measureTextWidth(lines, 11)) + 12;
      const lh = lines.length * 14 + 6;
      const labelLeft = Math.max(8, lx - lw / 2);
      const labelTop = Math.max(6, ly - lh / 2);
      width = Math.max(width, labelLeft + lw + pad);
      height = Math.max(height, labelTop + lh + pad);
      parts.push(`<rect x="${labelLeft.toFixed(1)}" y="${labelTop.toFixed(1)}" width="${lw}" height="${lh}" rx="4" fill="${pal.bg}" stroke="${pal.border}" stroke-width="0.8"/>`);
      parts.push(renderTextBlock(lines, labelLeft + lw / 2, labelTop + lh / 2, { fill: pal.fg, size: 11, lineH: 14 }));
    }
  }

  // Draw nodes on top.
  for (const [id, node] of nodes) {
    const b = pos.get(id), m = metrics.get(id);
    if (!b) continue;
    if (node.shape === "start") {
      parts.push(`<circle cx="${b.cx}" cy="${b.cy}" r="9" fill="${pal.fg}"/>`);
      continue;
    }
    if (node.shape === "end") {
      parts.push(`<circle cx="${b.cx}" cy="${b.cy}" r="10" fill="none" stroke="${pal.fg}" stroke-width="1.8"/>`);
      parts.push(`<circle cx="${b.cx}" cy="${b.cy}" r="6" fill="${pal.fg}"/>`);
      continue;
    }
    if (node.shape === "class") {
      const { cls } = node;
      parts.push(`<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="5" fill="${pal.card}" stroke="${pal.border}" stroke-width="1.3"/>`);
      let y = b.y + 16;
      if (cls.stereotype) {
        parts.push(`<text x="${b.cx}" y="${y}" text-anchor="middle" font-family="sans-serif" font-size="10.5" fill="${pal.muted}">${xmlEscape(cls.stereotype)}</text>`);
        y += 16;
      }
      parts.push(`<text x="${b.cx}" y="${y}" text-anchor="middle" font-family="sans-serif" font-size="12.5" font-weight="700" fill="${pal.fg}">${xmlEscape(cls.name)}</text>`);
      let sepY = b.y + m.headH;
      if (cls.fields.length) {
        parts.push(`<line x1="${b.x}" y1="${sepY}" x2="${b.x + b.w}" y2="${sepY}" stroke="${pal.border}" stroke-width="1"/>`);
        cls.fields.forEach((f, i) => {
          parts.push(`<text x="${b.x + 10}" y="${sepY + 15 + i * 16}" font-family="sans-serif" font-size="11.5" fill="${pal.muted}">${xmlEscape(f)}</text>`);
        });
        sepY += m.fieldH;
      }
      if (cls.methods.length) {
        parts.push(`<line x1="${b.x}" y1="${sepY}" x2="${b.x + b.w}" y2="${sepY}" stroke="${pal.border}" stroke-width="1"/>`);
        cls.methods.forEach((fn, i) => {
          parts.push(`<text x="${b.x + 10}" y="${sepY + 15 + i * 16}" font-family="sans-serif" font-size="11.5" fill="${pal.fg}">${xmlEscape(fn)}</text>`);
        });
      }
      continue;
    }
    if (node.shape === "er") {
      const { ent } = node;
      parts.push(`<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="5" fill="${pal.card}" stroke="${pal.border}" stroke-width="1.3"/>`);
      parts.push(`<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${m.headH}" rx="5" fill="${pal.border}" fill-opacity="0.35"/>`);
      parts.push(`<text x="${b.cx}" y="${b.y + 18}" text-anchor="middle" font-family="sans-serif" font-size="12.5" font-weight="700" fill="${pal.fg}">${xmlEscape(ent.id)}</text>`);
      if (ent.attrs.length) {
        const sepY = b.y + m.headH;
        parts.push(`<line x1="${b.x}" y1="${sepY}" x2="${b.x + b.w}" y2="${sepY}" stroke="${pal.border}" stroke-width="1"/>`);
        ent.attrs.forEach((a, i) => {
          parts.push(`<text x="${b.x + 10}" y="${sepY + 16 + i * 17}" font-family="sans-serif" font-size="11.5" fill="${pal.muted}">${xmlEscape(a)}</text>`);
        });
      }
      continue;
    }
    if (node.shape === "diamond") {
      const pts = `${b.cx},${b.y} ${b.x + b.w},${b.cy} ${b.cx},${b.y + b.h} ${b.x},${b.cy}`;
      parts.push(`<polygon points="${pts}" fill="${pal.card}" stroke="${pal.accent}" stroke-width="1.4"/>`);
    } else if (node.shape === "hex") {
      const dx = 12;
      const pts = `${b.x + dx},${b.y} ${b.x + b.w - dx},${b.y} ${b.x + b.w},${b.cy} ${b.x + b.w - dx},${b.y + b.h} ${b.x + dx},${b.y + b.h} ${b.x},${b.cy}`;
      parts.push(`<polygon points="${pts}" fill="${pal.card}" stroke="${pal.border}" stroke-width="1.4"/>`);
    } else if (node.shape === "circle") {
      parts.push(`<circle cx="${b.cx}" cy="${b.cy}" r="${(b.w / 2).toFixed(1)}" fill="${pal.card}" stroke="${pal.accent}" stroke-width="1.4"/>`);
    } else if (node.shape === "db") {
      const ry = 7, bodyH = b.h - ry * 2;
      parts.push(`<path d="M ${b.x} ${b.y + ry} L ${b.x} ${b.y + ry + bodyH} A ${b.w / 2} ${ry} 0 0 0 ${b.x + b.w} ${b.y + ry + bodyH} L ${b.x + b.w} ${b.y + ry} Z" fill="${pal.card}" stroke="${pal.border}" stroke-width="1.4"/>`);
      parts.push(`<ellipse cx="${b.cx}" cy="${b.y + ry}" rx="${b.w / 2}" ry="${ry}" fill="${pal.card}" stroke="${pal.border}" stroke-width="1.4"/>`);
    } else if (node.shape === "sub") {
      parts.push(`<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="4" fill="${pal.card}" stroke="${pal.border}" stroke-width="1.4"/>`);
      parts.push(`<line x1="${b.x + 7}" y1="${b.y}" x2="${b.x + 7}" y2="${b.y + b.h}" stroke="${pal.border}" stroke-width="1.2"/>`);
      parts.push(`<line x1="${b.x + b.w - 7}" y1="${b.y}" x2="${b.x + b.w - 7}" y2="${b.y + b.h}" stroke="${pal.border}" stroke-width="1.2"/>`);
    } else {
      const rx = node.shape === "stadium" ? Math.round(b.h / 2) : node.shape === "rounded" ? 10 : 5;
      parts.push(`<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="${rx}" fill="${pal.card}" stroke="${pal.border}" stroke-width="1.4"/>`);
    }
    parts.push(renderTextBlock(m.lines, b.cx, b.cy, { fill: pal.fg, size: 12.5 }));
  }

  const W = Math.ceil(width), H = Math.ceil(height);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${defs}<rect x="0" y="0" width="${W}" height="${H}" rx="8" fill="${pal.bg}"/>${parts.join("")}</svg>`;
  return { svg, width: W, height: H, type: diagramType };
}

// ── 2. Sequence Diagram Engine ───────────────────────────────────────────────

function renderSequenceDiagram(source, th) {
  const lines = cleanLines(source);
  if (!lines.length || !/^sequenceDiagram/i.test(lines[0])) return null;
  const pal = palette(th);
  const participants = [];
  const pIndex = new Map();
  const events = [];
  const blockStack = [];
  const blocks = [];

  const ensureP = (id, label = null, actor = false) => {
    const clean = id.trim();
    if (!clean) return null;
    if (!pIndex.has(clean)) {
      pIndex.set(clean, participants.length);
      participants.push({ id: clean, label: label ?? clean, actor });
    } else if (label) {
      participants[pIndex.get(clean)].label = label;
      if (actor) participants[pIndex.get(clean)].actor = true;
    }
    return pIndex.get(clean);
  };

  const MSG_RE = /^([A-Za-z0-9_.-]+)\s*(-->>|->>|-->|->|--x|-x|--\)|-\))([+-]?)\s*([A-Za-z0-9_.-]+)\s*:\s*(.*)$/;

  for (const line of lines.slice(1)) {
    if (/^(?:autonumber|title\b)/i.test(line)) continue;
    const pDecl = /^(participant|actor)\s+([A-Za-z0-9_.-]+)(?:\s+as\s+(.+))?$/i.exec(line);
    if (pDecl) {
      ensureP(pDecl[2], pDecl[3]?.trim() ?? pDecl[2], pDecl[1].toLowerCase() === "actor");
      continue;
    }
    const blkOpen = /^(loop|alt|opt|par|critical|break)\s*(.*)$/i.exec(line);
    if (blkOpen) {
      const blk = { kind: blkOpen[1], label: blkOpen[2].trim(), startRow: events.length, endRow: events.length, sections: [] };
      blocks.push(blk);
      blockStack.push(blk);
      events.push({ kind: "blockHeader", blk });
      continue;
    }
    const blkElse = /^(else|and)\s*(.*)$/i.exec(line);
    if (blkElse && blockStack.length) {
      const cur = blockStack[blockStack.length - 1];
      cur.sections.push({ row: events.length, label: blkElse[2].trim() });
      events.push({ kind: "blockSep" });
      continue;
    }
    if (/^end$/i.test(line)) {
      const blk = blockStack.pop();
      if (blk) blk.endRow = Math.max(blk.startRow + 1, events.length);
      continue;
    }
    const note = /^Note\s+(left of|right of|over)\s+([^:]+):\s*(.*)$/i.exec(line);
    if (note) {
      const targets = note[2].split(",").map((x) => ensureP(x)).filter((i) => i !== null);
      if (targets.length) events.push({ kind: "note", pos: note[1].toLowerCase(), targets, text: note[3].trim() });
      continue;
    }
    const msg = MSG_RE.exec(line);
    if (msg) {
      const from = ensureP(msg[1]), to = ensureP(msg[4]);
      events.push({ kind: "msg", from, to, op: msg[2], text: msg[5].trim() });
    }
  }
  if (!participants.length) return null;

  // Measure participant column spacing so neighbor message labels fit cleanly.
  const boxW = participants.map((p) => Math.max(96, Math.ceil(measureTextWidth(splitLinesLabel(p.label), 12.5)) + 28));
  const gapMin = new Array(Math.max(0, participants.length - 1)).fill(40);
  for (const ev of events) {
    if (ev.kind !== "msg" || ev.from === ev.to) continue;
    const lo = Math.min(ev.from, ev.to), hi = Math.max(ev.from, ev.to);
    const labelW = measureTextWidth(splitLinesLabel(ev.text), 11.5) + 32;
    const spanBoxes = (boxW[lo] + boxW[hi]) / 2 + boxW.slice(lo + 1, hi).reduce((a, b) => a + b, 0);
    const needed = Math.max(0, labelW - spanBoxes);
    const gaps = hi - lo;
    const perGap = needed / gaps;
    for (let g = lo; g < hi; g++) gapMin[g] = Math.max(gapMin[g], perGap);
  }

  const pad = 28, topY = 24, headH = 38;
  const colX = [];
  let cursorX = pad + boxW[0] / 2;
  for (let i = 0; i < participants.length; i++) {
    colX.push(cursorX);
    if (i < participants.length - 1) cursorX += boxW[i] / 2 + gapMin[i] + boxW[i + 1] / 2;
  }
  // Account for Note left/right/over boxes and self-loop labels so nothing clips or shifts over lifelines.
  let minLeft = pad;
  let maxRight = cursorX + boxW[boxW.length - 1] / 2;
  for (const ev of events) {
    if (ev.kind === "note") {
      const nw = Math.max(88, Math.ceil(measureTextWidth(splitLinesLabel(ev.text), 11.5)) + 20);
      if (ev.pos === "left of") minLeft = Math.min(minLeft, colX[ev.targets[0]] - nw - 12);
      else if (ev.pos === "right of") maxRight = Math.max(maxRight, colX[ev.targets[0]] + 12 + nw);
      else {
        const minC = Math.min(...ev.targets.map((i) => colX[i]));
        const maxC = Math.max(...ev.targets.map((i) => colX[i]));
        const nx = (minC + maxC - nw) / 2;
        minLeft = Math.min(minLeft, nx);
        maxRight = Math.max(maxRight, nx + nw);
      }
    } else if (ev.kind === "msg" && ev.from === ev.to) {
      const labelW = Math.ceil(measureTextWidth(splitLinesLabel(ev.text), 11.5));
      maxRight = Math.max(maxRight, colX[ev.from] + 46 + labelW);
    }
  }
  if (minLeft < pad) {
    const shift = pad - minLeft;
    for (let i = 0; i < colX.length; i++) colX[i] += shift;
    maxRight += shift;
  }
  const width = maxRight + pad;

  const rowY = [];
  let curY = topY + headH + 22;
  for (const ev of events) {
    rowY.push(curY);
    if (ev.kind === "blockHeader" || ev.kind === "blockSep") curY += 26;
    else if (ev.kind === "note") curY += Math.max(36, splitLinesLabel(ev.text).length * 15 + 20);
    else if (ev.kind === "msg") curY += ev.from === ev.to ? 52 : Math.max(38, splitLinesLabel(ev.text).length * 14 + 24);
  }
  const bottomBoxY = curY + 12;
  const height = bottomBoxY + headH + 24;

  const defs = `<defs>
    <marker id="seq-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerUnits="userSpaceOnUse" markerWidth="8" markerHeight="8" orient="auto">
      <path d="M 1 1 L 9 5 L 1 9 z" fill="${pal.fg}"/>
    </marker>
    <marker id="seq-open" viewBox="0 0 10 10" refX="8" refY="5" markerUnits="userSpaceOnUse" markerWidth="8" markerHeight="8" orient="auto">
      <path d="M 1 1 L 8 5 L 1 9" fill="none" stroke="${pal.fg}" stroke-width="1.5"/>
    </marker>
  </defs>`;

  const parts = [];
  // Lifelines.
  for (let i = 0; i < participants.length; i++) {
    parts.push(`<line x1="${colX[i]}" y1="${topY + headH}" x2="${colX[i]}" y2="${bottomBoxY}" stroke="${pal.border}" stroke-width="1.2" stroke-dasharray="4,4"/>`);
  }

  // Blocks (alt / loop / opt / par).
  for (const blk of blocks) {
    const y0 = (rowY[blk.startRow] ?? curY) - 12;
    const y1 = (blk.endRow < rowY.length ? rowY[blk.endRow] : curY) - 4;
    const bx = Math.max(12, colX[0] - boxW[0] / 2 - 12);
    const bw = Math.min(width - bx - 12, colX[colX.length - 1] + boxW[boxW.length - 1] / 2 + 12 - bx);
    parts.push(`<rect x="${bx}" y="${y0}" width="${bw}" height="${Math.max(24, y1 - y0)}" rx="4" fill="${pal.card}" fill-opacity="0.22" stroke="${pal.border}" stroke-width="1.2"/>`);
    const tagW = Math.max(44, blk.kind.length * 7.5 + 16);
    parts.push(`<path d="M ${bx} ${y0} L ${bx + tagW} ${y0} L ${bx + tagW} ${y0 + 18} L ${bx + tagW - 8} ${y0 + 24} L ${bx} ${y0 + 24} Z" fill="${pal.card}" stroke="${pal.border}" stroke-width="1"/>`);
    parts.push(`<text x="${bx + 8}" y="${y0 + 16}" font-family="sans-serif" font-size="11" font-weight="700" fill="${pal.accent}">${xmlEscape(blk.kind)}</text>`);
    if (blk.label) {
      parts.push(`<text x="${bx + tagW + 10}" y="${y0 + 16}" font-family="sans-serif" font-size="11" fill="${pal.muted}">[${xmlEscape(blk.label)}]</text>`);
    }
    for (const sec of blk.sections) {
      const sy = (rowY[sec.row] ?? curY) - 6;
      parts.push(`<line x1="${bx}" y1="${sy}" x2="${bx + bw}" y2="${sy}" stroke="${pal.border}" stroke-width="1" stroke-dasharray="4,3"/>`);
      if (sec.label) parts.push(`<text x="${bx + 10}" y="${sy + 14}" font-family="sans-serif" font-size="11" fill="${pal.muted}">[${xmlEscape(sec.label)}]</text>`);
    }
  }

  // Messages and notes.
  events.forEach((ev, idx) => {
    const y = rowY[idx];
    if (ev.kind === "note") {
      const lines = splitLinesLabel(ev.text);
      const nw = Math.max(88, Math.ceil(measureTextWidth(lines, 11.5)) + 20);
      const nh = lines.length * 15 + 12;
      let nx;
      if (ev.pos === "left of") nx = colX[ev.targets[0]] - nw - 12;
      else if (ev.pos === "right of") nx = colX[ev.targets[0]] + 12;
      else {
        const minC = Math.min(...ev.targets.map((i) => colX[i]));
        const maxC = Math.max(...ev.targets.map((i) => colX[i]));
        nx = (minC + maxC - nw) / 2;
      }
      nx = Math.max(8, Math.min(width - nw - 8, nx));
      parts.push(`<rect x="${nx}" y="${y}" width="${nw}" height="${nh}" rx="4" fill="${pal.card}" stroke="${pal.colors[2]}" stroke-width="1.1"/>`);
      parts.push(renderTextBlock(lines, nx + nw / 2, y + nh / 2, { fill: pal.fg, size: 11.5, lineH: 15 }));
      return;
    }
    if (ev.kind !== "msg") return;
    const x1 = colX[ev.from], x2 = colX[ev.to];
    const dashed = ev.op.startsWith("--") ? ' stroke-dasharray="5,4"' : "";
    const marker = ev.op.endsWith(">>") ? ' marker-end="url(#seq-arrow)"' : ev.op.endsWith(">") ? ' marker-end="url(#seq-open)"' : "";
    const lines = splitLinesLabel(ev.text);
    if (ev.from === ev.to) {
      const my = y + 14;
      parts.push(`<path d="M ${x1} ${my} L ${x1 + 38} ${my} L ${x1 + 38} ${my + 22} L ${x1} ${my + 22}" fill="none" stroke="${pal.fg}" stroke-width="1.3"${dashed}${marker}/>`);
      parts.push(renderTextBlock(lines, x1 + 46, my + 11, { fill: pal.fg, size: 11.5, anchor: "start", lineH: 14 }));
    } else {
      const my = y + 18;
      parts.push(`<line x1="${x1}" y1="${my}" x2="${x2}" y2="${my}" stroke="${pal.fg}" stroke-width="1.3"${dashed}${marker}/>`);
      if (ev.op.endsWith("x")) {
        parts.push(`<line x1="${x2 - 4}" y1="${my - 4}" x2="${x2 + 4}" y2="${my + 4}" stroke="${pal.colors[5]}" stroke-width="1.6"/>`);
        parts.push(`<line x1="${x2 - 4}" y1="${my + 4}" x2="${x2 + 4}" y2="${my - 4}" stroke="${pal.colors[5]}" stroke-width="1.6"/>`);
      }
      parts.push(renderTextBlock(lines, (x1 + x2) / 2, my - 10, { fill: pal.fg, size: 11.5, lineH: 14 }));
    }
  });

  // Top & bottom participant headers.
  const drawBox = (p, i, by) => {
    const x = colX[i] - boxW[i] / 2;
    parts.push(`<rect x="${x}" y="${by}" width="${boxW[i]}" height="${headH}" rx="6" fill="${pal.card}" stroke="${pal.border}" stroke-width="1.3"/>`);
    parts.push(renderTextBlock(splitLinesLabel(p.label), colX[i], by + headH / 2, { fill: pal.fg, size: 12.5, weight: "600" }));
  };
  participants.forEach((p, i) => { drawBox(p, i, topY); drawBox(p, i, bottomBoxY); });

  const W = Math.ceil(width), H = Math.ceil(height);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${defs}<rect x="0" y="0" width="${W}" height="${H}" rx="8" fill="${pal.bg}"/>${parts.join("")}</svg>`;
  return { svg, width: W, height: H, type: "sequenceDiagram" };
}

// ── 3. Pie Chart Engine ──────────────────────────────────────────────────────

function renderPie(source, th) {
  const lines = cleanLines(source);
  if (!lines.length || !/^pie\b/i.test(lines[0])) return null;
  const pal = palette(th);
  const showData = /\bshowData\b/i.test(lines[0]);
  let title = "";
  const slices = [];

  for (const line of lines.slice(1)) {
    const tMatch = /^title\s+(.+)$/i.exec(line);
    if (tMatch) { title = tMatch[1].trim(); continue; }
    const sMatch = /^"([^"]+)"\s*:\s*([0-9]+(?:\.[0-9]+)?)$/.exec(line);
    if (sMatch) {
      const value = Number(sMatch[2]);
      if (value > 0) slices.push({ label: sMatch[1], value });
    }
  }
  const total = slices.reduce((a, b) => a + b.value, 0);
  if (!slices.length || total <= 0) return null;

  const r = 90, cx = 128, cy = title ? 142 : 118;
  const legendX = cx + r + 36;
  const legendEntries = slices.map((s) => {
    const pct = ((s.value / total) * 100).toFixed(1);
    return showData ? `${s.label} (${s.value} · ${pct}%)` : `${s.label} (${pct}%)`;
  });
  const legendW = Math.max(150, Math.ceil(measureTextWidth(legendEntries, 12)) + 30);
  const W = Math.ceil(legendX + legendW + 24);
  const H = Math.ceil(Math.max(cy + r + 28, (title ? 58 : 34) + slices.length * 24 + 24));

  const parts = [];
  if (title) parts.push(`<text x="${W / 2}" y="30" text-anchor="middle" font-family="sans-serif" font-size="14" font-weight="700" fill="${pal.fg}">${xmlEscape(title)}</text>`);

  let angle = -Math.PI / 2;
  slices.forEach((s, i) => {
    const color = pal.colors[i % pal.colors.length];
    const frac = s.value / total;
    if (frac >= 0.9999) {
      parts.push(`<circle cx="${cx}" cy="${cy}" r="${r}" fill="${color}" stroke="${pal.bg}" stroke-width="1.5"/>`);
    } else {
      const a2 = angle + frac * Math.PI * 2;
      const x1 = cx + r * Math.cos(angle), y1 = cy + r * Math.sin(angle);
      const x2 = cx + r * Math.cos(a2), y2 = cy + r * Math.sin(a2);
      const large = frac > 0.5 ? 1 : 0;
      parts.push(`<path d="M ${cx} ${cy} L ${x1.toFixed(2)} ${y1.toFixed(2)} A ${r} ${r} 0 ${large} 1 ${x2.toFixed(2)} ${y2.toFixed(2)} Z" fill="${color}" stroke="${pal.bg}" stroke-width="1.5"/>`);
      angle = a2;
    }
    const ly = (title ? 58 : 34) + i * 24;
    parts.push(`<rect x="${legendX}" y="${ly}" width="12" height="12" rx="3" fill="${color}"/>`);
    parts.push(`<text x="${legendX + 20}" y="${ly + 10.5}" font-family="sans-serif" font-size="12" fill="${pal.fg}">${xmlEscape(legendEntries[i])}</text>`);
  });

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><rect x="0" y="0" width="${W}" height="${H}" rx="8" fill="${pal.bg}"/>${parts.join("")}</svg>`;
  return { svg, width: W, height: H, type: "pie" };
}

/**
 * Renders a supported Mermaid diagram natively to a self-contained GPUI-safe SVG.
 * Returns `{ svg, width, height, type }` or `{ unsupported: true, type, error? }`.
 */
export function renderMermaidSvg(source, th = {}) {
  const type = detectDiagramType(source);
  try {
    let res = null;
    if (type === "flowchart") {
      const g = parseFlowchart(source);
      if (g) res = renderLayeredGraph(g, th, "flowchart");
    } else if (type === "stateDiagram") {
      const g = parseStateDiagram(source);
      if (g) res = renderLayeredGraph(g, th, "stateDiagram");
    } else if (type === "classDiagram") {
      const g = parseClassDiagram(source);
      if (g) res = renderLayeredGraph(g, th, "classDiagram");
    } else if (type === "erDiagram") {
      const g = parseErDiagram(source);
      if (g) res = renderLayeredGraph(g, th, "erDiagram");
    } else if (type === "sequenceDiagram") {
      res = renderSequenceDiagram(source, th);
    } else if (type === "pie") {
      res = renderPie(source, th);
    }
    if (res) return res;
    return { unsupported: true, type };
  } catch (e) {
    return { unsupported: true, type, error: String(e?.message ?? e) };
  }
}

const MMDC_RECOGNIZED_TYPES = new Set([
  "gantt", "mindmap", "timeline", "gitgraph", "journey", "xychart-beta", "xychart",
  "quadrantchart", "sankey-beta", "block-beta", "packet-beta", "kanban",
  "architecture-beta", "requirementdiagram", "zenuml",
  "c4context", "c4container", "c4component", "c4dynamic", "c4deployment",
]);

let mmdcProbed = null; // null | boolean
let mmdcProbeTask = null;
let mmdcSeq = 0;

export function resetMmdcProbe() {
  mmdcProbed = null;
  mmdcProbeTask = null;
}

/**
 * Optional UI-machine-only `mmdc` fallback for recognized Mermaid diagram types
 * not handled by the native renderer. Probes `mmdc` once per session (deduplicated
 * across concurrent blocks); never passes `{ on }`.
 */
export async function renderWithMmdc(source, dark = true) {
  if (checking() || mmdcProbed === false) return null;
  const type = detectDiagramType(source).toLowerCase();
  if (!MMDC_RECOGNIZED_TYPES.has(type)) return null;
  if (mmdcProbed === null) {
    if (!mmdcProbeTask) {
      mmdcProbeTask = exec("mmdc", ["--version"], { timeout: 5000 })
        .then((probe) => { mmdcProbed = probe?.code === 0; return mmdcProbed; })
        .catch(() => { mmdcProbed = false; return false; })
        .finally(() => { mmdcProbeTask = null; });
    }
    if (!(await mmdcProbeTask)) return null;
  }
  const home = String(appHome() ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
  const dir = `${home}/${IMAGE_CACHE}/mermaid`;
  const id = `mmdc-${Date.now().toString(36)}-${++mmdcSeq}`;
  const inPath = `${dir}/${id}.mmd`;
  const cfgPath = `${dir}/${id}.json`;
  const outPath = `${dir}/${id}.svg`;
  try {
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(inPath, String(source ?? ""));
    await fs.writeFile(cfgPath, JSON.stringify({ securityLevel: "strict", htmlLabels: false, flowchart: { htmlLabels: false } }));
    const r = await exec("mmdc", ["-i", inPath, "-o", outPath, "-c", cfgPath, "-t", dark ? "dark" : "default"], { timeout: 15_000 }).catch(() => null);
    if (!r || r.code !== 0) return null;
    const svg = await fs.readFile(outPath, "utf8").catch(() => null);
    if (!svg || !/<svg\b/i.test(svg)) return null;
    const bytes = Array.from(svg.slice(0, 4096), (ch) => ch.charCodeAt(0) & 0xff);
    const dims = parseImageSize(bytes, "svg") ?? { w: 640, h: 360 };
    return { svg, width: dims.w, height: dims.h };
  } catch {
    return null;
  } finally {
    await Promise.all([inPath, cfgPath, outPath].map((p) => fs.unlink(p).catch(() => {})));
  }
}
