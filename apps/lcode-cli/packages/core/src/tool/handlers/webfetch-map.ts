import type { WebFetchInput } from "@lcode/contracts";
import { truncateUtf8AndCloseCodeFences } from "../distiller/index.js";
import { MAX_WEBFETCH_MODEL_BYTES } from "./webfetch-constants.js";

export const MAX_WEBFETCH_MAP_BYTES = 8_800;

interface MarkdownHeadingSection {
  level: number;
  title: string;
  startLine: number;
  endLine: number;
}

function splitNormalizedLines(content: string): string[] {
  if (!content) return [];
  return content.replace(/\r\n/gu, "\n").split("\n");
}

function parseMarkdownSections(lines: readonly string[]): {
  sections: MarkdownHeadingSection[];
  codeBlocks: Array<{ lang: string; startLine: number; endLine: number }>;
  tableCount: number;
} {
  const sections: MarkdownHeadingSection[] = [];
  const codeBlocks: Array<{ lang: string; startLine: number; endLine: number }> = [];
  let inFence = false;
  let fenceLang = "";
  let fenceStart = 1;
  let tableCount = 0;
  let inTable = false;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const trimmed = line.trim();
    if (trimmed.startsWith("```")) {
      if (!inFence) {
        inFence = true;
        fenceLang = trimmed.slice(3).trim().split(/\s+/u)[0] || "plain";
        fenceStart = i + 1;
      } else {
        inFence = false;
        codeBlocks.push({ lang: fenceLang, startLine: fenceStart, endLine: i + 1 });
      }
      continue;
    }
    if (inFence) continue;

    if (trimmed.startsWith("|") && trimmed.endsWith("|") && trimmed.length >= 3) {
      if (!inTable) {
        inTable = true;
        tableCount += 1;
      }
    } else {
      inTable = false;
    }

    const headingMatch = /^(#{1,6})\s+(.+?)\s*$/u.exec(line);
    if (headingMatch) {
      sections.push({
        level: headingMatch[1]!.length,
        title: headingMatch[2]!.trim(),
        startLine: i + 1,
        endLine: lines.length,
      });
    }
  }

  for (let i = 0; i < sections.length; i += 1) {
    for (let j = i + 1; j < sections.length; j += 1) {
      if (sections[j]!.level <= sections[i]!.level) {
        sections[i]!.endLine = Math.max(sections[i]!.startLine, sections[j]!.startLine - 1);
        break;
      }
    }
  }

  return { sections, codeBlocks, tableCount };
}

export function resolveEffectiveWebFetchMode(input: WebFetchInput): "prompt" | "map" | "section" {
  if (input.mode) return input.mode;
  if (
    input.section !== undefined ||
    input.query !== undefined ||
    input.start_line !== undefined ||
    input.end_line !== undefined
  ) {
    return "section";
  }
  if (input.prompt && input.prompt.trim().length > 0) {
    return "prompt";
  }
  return "map";
}

export function buildWebFetchStructuralMap(
  content: string,
  finalUrl: string,
): { result: string; truncated: boolean } {
  const lines = splitNormalizedLines(content);
  const totalBytes = Buffer.byteLength(content, "utf8");
  if (totalBytes <= 4_000 && lines.length <= 120) {
    const numbered = lines.map((l, idx) => `L${idx + 1}: ${l}`).join("\n");
    return {
      result: `[WebFetch Direct Page (${lines.length} lines, ${totalBytes}B) — ${finalUrl}]\n${numbered}`,
      truncated: false,
    };
  }

  const { sections, codeBlocks, tableCount } = parseMarkdownSections(lines);
  const out: string[] = [
    `[WebFetch Structural Map — ${finalUrl}]`,
    `Stats: ${lines.length} lines | ${totalBytes} bytes | ${sections.length} headings | ${codeBlocks.length} code blocks | ${tableCount} tables`,
  ];

  if (sections.length > 0) {
    out.push("", "Sections (line ranges):");
    for (const sec of sections.slice(0, 80)) {
      const indent = "  ".repeat(Math.max(0, sec.level - 1));
      out.push(
        `  L${sec.startLine}-L${sec.endLine}  ${indent}[H${sec.level}] ${sec.title}`,
      );
    }
    if (sections.length > 80) {
      out.push(`  ... (${sections.length - 80} additional headings omitted)`);
    }
  }

  if (codeBlocks.length > 0) {
    const summary = codeBlocks
      .slice(0, 20)
      .map((cb) => `${cb.lang}(L${cb.startLine}-L${cb.endLine})`)
      .join(", ");
    out.push("", `Code blocks: ${summary}${codeBlocks.length > 20 ? " ..." : ""}`);
  }

  const previewLines = lines.slice(0, Math.min(30, lines.length));
  out.push(
    "",
    "Lead Preview (L1..):",
    ...previewLines.map((l, idx) => `  L${idx + 1}: ${l}`),
    "",
    'Next step: call WebFetch with the same `url` and `mode: "section"` plus `start_line`/`end_line`, `section`, or `query` (hits local 15-min cache in 0ms without re-fetching).',
  );

  const joined = out.join("\n");
  const capped = truncateUtf8AndCloseCodeFences(joined, MAX_WEBFETCH_MAP_BYTES);
  return { result: capped.text, truncated: true };
}

export function extractWebFetchSection(
  content: string,
  input: WebFetchInput,
  finalUrl: string,
): { result: string; truncated: boolean } {
  const lines = splitNormalizedLines(content);
  if (lines.length === 0) {
    return { result: `[Empty page content — ${finalUrl}]`, truncated: false };
  }

  const sliceLines = (start1: number, end1: number, label: string) => {
    const s = Math.max(1, Math.min(lines.length, start1));
    const e = Math.max(s, Math.min(lines.length, end1));
    const body = lines
      .slice(s - 1, e)
      .map((line, offset) => `L${s + offset}: ${line}`)
      .join("\n");
    const full = `[WebFetch Section (${label}: L${s}-L${e} of ${lines.length}) — ${finalUrl}]\n${body}`;
    const capped = truncateUtf8AndCloseCodeFences(full, MAX_WEBFETCH_MODEL_BYTES);
    return { result: capped.text, truncated: capped.truncated || e < end1 };
  };

  if (input.start_line !== undefined || input.end_line !== undefined) {
    const s = input.start_line ?? 1;
    const e = input.end_line ?? Math.min(lines.length, s + 199);
    return sliceLines(s, e, "range");
  }

  if (input.section && input.section.trim().length > 0) {
    const needle = input.section.trim().toLowerCase();
    const { sections } = parseMarkdownSections(lines);
    const hit =
      sections.find((sec) => sec.title.toLowerCase() === needle) ??
      sections.find((sec) => sec.title.toLowerCase().includes(needle));
    if (hit) {
      return sliceLines(hit.startLine, hit.endLine, `section "${hit.title}"`);
    }
    return {
      result: `No heading matching "${input.section}" found in ${finalUrl}. Available headings:\n${sections
        .slice(0, 30)
        .map((s) => `  L${s.startLine}-L${s.endLine}: ${s.title}`)
        .join("\n")}`,
      truncated: false,
    };
  }

  if (input.query && input.query.trim().length > 0) {
    const needle = input.query.trim().toLowerCase();
    const hitRanges: Array<[number, number]> = [];
    for (let i = 0; i < lines.length; i += 1) {
      if (lines[i]!.toLowerCase().includes(needle)) {
        const s = Math.max(1, i + 1 - 5);
        const e = Math.min(lines.length, i + 1 + 8);
        const prev = hitRanges[hitRanges.length - 1];
        if (prev && s <= prev[1] + 1) {
          prev[1] = Math.max(prev[1], e);
        } else {
          hitRanges.push([s, e]);
        }
        if (hitRanges.length >= 20) break;
      }
    }
    if (hitRanges.length === 0) {
      return {
        result: `No matches for query "${input.query}" in ${finalUrl} (${lines.length} lines).`,
        truncated: false,
      };
    }
    const blocks = hitRanges.map(([s, e]) =>
      lines
        .slice(s - 1, e)
        .map((l, idx) => `L${s + idx}: ${l}`)
        .join("\n"),
    );
    const full = `[WebFetch Query "${input.query}" (${hitRanges.length} matching blocks) — ${finalUrl}]\n${blocks.join("\n---\n")}`;
    const capped = truncateUtf8AndCloseCodeFences(full, MAX_WEBFETCH_MODEL_BYTES);
    return { result: capped.text, truncated: capped.truncated };
  }

  return buildWebFetchStructuralMap(content, finalUrl);
}
