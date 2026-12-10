import { extname } from "node:path";
import type { OutlineSymbolItem } from "@lcode/contracts";

export interface ExtractedOutline {
  language: string;
  totalLines: number;
  symbols: OutlineSymbolItem[];
}

const EXT_TO_LANGUAGE: Readonly<Record<string, string>> = {
  ".ts": "typescript",
  ".tsx": "tsx",
  ".mts": "typescript",
  ".cts": "typescript",
  ".js": "javascript",
  ".jsx": "jsx",
  ".mjs": "javascript",
  ".cjs": "javascript",
  ".rs": "rust",
  ".py": "python",
  ".go": "go",
  ".java": "java",
  ".kt": "kotlin",
  ".kts": "kotlin",
  ".cs": "csharp",
  ".c": "c",
  ".h": "cpp",
  ".cc": "cpp",
  ".cpp": "cpp",
  ".cxx": "cpp",
  ".hh": "cpp",
  ".hpp": "cpp",
  ".hxx": "cpp",
  ".inl": "cpp",
  ".ipp": "cpp",
  ".mm": "cpp",
  ".m": "c",
  ".md": "markdown",
  ".mdx": "markdown",
  ".json": "json",
  ".yaml": "yaml",
  ".yml": "yaml",
};

function detectOutlineLanguage(filePath: string): string {
  return EXT_TO_LANGUAGE[extname(filePath).toLowerCase()] ?? "text";
}

export function extractOutlineFromText(
  content: string,
  filePath: string,
  maxSymbols: number,
): ExtractedOutline {
  const normalized = content.replace(/\r\n/gu, "\n");
  const lines = normalized.length === 0 ? [] : normalized.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  const totalLines = lines.length;
  const language = detectOutlineLanguage(filePath);

  if (language === "markdown") {
    return {
      language,
      totalLines,
      symbols: extractMarkdownHeadings(lines, maxSymbols),
    };
  }
  if (language === "python") {
    return {
      language,
      totalLines,
      symbols: extractPythonSymbols(lines, maxSymbols),
    };
  }
  if (language === "c" || language === "cpp") {
    return {
      language,
      totalLines,
      symbols: extractCFamilySymbols(lines, maxSymbols),
    };
  }
  return {
    language,
    totalLines,
    symbols: extractBraceLanguageSymbols(lines, language, maxSymbols),
  };
}

function extractMarkdownHeadings(lines: readonly string[], cap: number): OutlineSymbolItem[] {
  const raw: Array<{ level: number; item: OutlineSymbolItem }> = [];
  let inFence = false;
  for (let i = 0; i < lines.length && raw.length < cap; i += 1) {
    const line = lines[i]!;
    if (line.trimStart().startsWith("```")) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const m = /^(#{1,6})\s+(.+?)\s*$/u.exec(line);
    if (!m) continue;
    const level = m[1]!.length;
    const title = m[2]!;
    raw.push({
      level,
      item: {
        kind: `h${level}`,
        name: title,
        signature: line.trim(),
        startLine: i + 1,
        endLine: lines.length,
      },
    });
  }
  for (let i = 0; i < raw.length; i += 1) {
    for (let j = i + 1; j < raw.length; j += 1) {
      if (raw[j]!.level <= raw[i]!.level) {
        raw[i]!.item.endLine = Math.max(raw[i]!.item.startLine, raw[j]!.item.startLine - 1);
        break;
      }
    }
  }
  return raw.map((r) => r.item);
}

function extractPythonSymbols(lines: readonly string[], cap: number): OutlineSymbolItem[] {
  const raw: Array<{ indent: number; item: OutlineSymbolItem }> = [];
  for (let i = 0; i < lines.length && raw.length < cap; i += 1) {
    const line = lines[i]!;
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const indent = line.length - line.trimStart().length;
    const m = /^(?:async\s+)?(def|class)\s+([A-Za-z_][A-Za-z0-9_]*)/u.exec(trimmed);
    if (!m) continue;
    const kind = m[1] === "class" ? "class" : indent > 0 ? "method" : "function";
    raw.push({
      indent,
      item: {
        kind,
        name: m[2]!,
        signature: trimmed.slice(0, 140),
        startLine: i + 1,
        endLine: i + 1,
      },
    });
  }

  for (const entry of raw) {
    let end = lines.length;
    for (let idx = entry.item.startLine; idx < lines.length; idx += 1) {
      const t = lines[idx]!.trim();
      if (!t || t.startsWith("#")) continue;
      const curIndent = lines[idx]!.length - lines[idx]!.trimStart().length;
      if (curIndent <= entry.indent) {
        end = idx;
        break;
      }
    }
    while (end > entry.item.startLine && lines[end - 1]!.trim() === "") {
      end -= 1;
    }
    entry.item.endLine = Math.max(entry.item.startLine, end);
  }
  return raw.map((r) => r.item);
}

const BRACE_PATTERNS: ReadonlyArray<{ kind: string; re: RegExp }> = [
  {
    kind: "class",
    re: /^(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][A-Za-z0-9_$]*)/u,
  },
  {
    kind: "interface",
    re: /^(?:export\s+)?interface\s+([A-Za-z_$][A-Za-z0-9_$]*)/u,
  },
  {
    kind: "type",
    re: /^(?:export\s+)?type\s+([A-Za-z_$][A-Za-z0-9_$]*)\b/u,
  },
  {
    kind: "enum",
    re: /^(?:export\s+)?(?:const\s+)?(?:pub(?:\([^)]*\))?\s+)?enum\s+([A-Za-z_$][A-Za-z0-9_$]*)/u,
  },
  {
    kind: "struct",
    re: /^(?:pub(?:\([^)]*\))?\s+)?(?:type\s+([A-Za-z_][A-Za-z0-9_]*)\s+struct\b|struct\s+([A-Za-z_][A-Za-z0-9_]*))/u,
  },
  {
    kind: "trait",
    re: /^(?:pub(?:\([^)]*\))?\s+)?(?:unsafe\s+)?trait\s+([A-Za-z_][A-Za-z0-9_]*)/u,
  },
  {
    kind: "impl",
    re: /^impl(?:<[^>]*>)?\s+([A-Za-z0-9_:<> ]+?)(?:\s*\{|$)/u,
  },
  {
    kind: "function",
    re: /^(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:pub(?:\([^)]*\))?\s+)?(?:unsafe\s+)?(?:function|fn|func)\s+(?:\([^)]*\)\s*)?([A-Za-z_$][A-Za-z0-9_$]*)/u,
  },
  {
    kind: "const",
    re: /^(?:export\s+)?(?:pub(?:\([^)]*\))?\s+)?(?:const|let|static)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][A-Za-z0-9_$]*)\s*=>/u,
  },
  {
    kind: "const",
    re: /^export\s+(?:const|let)\s+([A-Za-z_$][A-Za-z0-9_$]*)\b/u,
  },
  {
    kind: "method",
    re: /^(?:public\s+|private\s+|protected\s+|static\s+|readonly\s+|override\s+|async\s+)*(?:get\s+|set\s+)?([A-Za-z_$][A-Za-z0-9_$]*)\s*(?:<[^>]+>)?\s*\([^;]*\)\s*(?::\s*[^{;]+)?\{/u,
  },
];

const CONTROL_KEYWORDS = new Set([
  "if",
  "for",
  "while",
  "switch",
  "catch",
  "return",
  "match",
  "loop",
  "sizeof",
  "alignof",
  "decltype",
  "static_assert",
]);

function extractCFamilySymbols(lines: readonly string[], cap: number): OutlineSymbolItem[] {
  const out: OutlineSymbolItem[] = [];
  let callableEndLine = 0;

  for (let i = 0; i < lines.length && out.length < cap; i += 1) {
    if (i + 1 <= callableEndLine) continue;
    const trimmed = lines[i]!.trim();
    if (
      !trimmed ||
      trimmed.startsWith("//") ||
      trimmed.startsWith("/*") ||
      trimmed.startsWith("*") ||
      trimmed.startsWith("#") ||
      trimmed.startsWith("using ") ||
      trimmed.startsWith("typedef ") ||
      trimmed.startsWith("friend ")
    ) {
      continue;
    }

    const nsMatch = /^(?:inline\s+)?namespace(?:\s+([A-Za-z_][A-Za-z0-9_:]*))?\s*\{/u.exec(trimmed);
    if (nsMatch) {
      out.push({
        kind: "namespace",
        name: nsMatch[1] ?? "(anonymous)",
        signature: trimmed.replace(/\s*\{\s*$/u, "").slice(0, 140),
        startLine: i + 1,
        endLine: findBalancedEndLine(lines, i),
      });
      continue;
    }

    const typeMatch =
      /^(?:template\s*<[^>]+>\s*)?(?:class|struct|enum(?:\s+class)?)\s+(?:[A-Z0-9_]+\s+)*([A-Za-z_][A-Za-z0-9_]*)\b[^;]*\{/u.exec(
        trimmed,
      );
    if (typeMatch) {
      out.push({
        kind: trimmed.startsWith("enum") ? "enum" : trimmed.startsWith("struct") ? "struct" : "class",
        name: typeMatch[1]!,
        signature: trimmed.replace(/\s*\{\s*$/u, "").slice(0, 140),
        startLine: i + 1,
        endLine: findBalancedEndLine(lines, i),
      });
      continue;
    }

    if (!trimmed.includes("(")) continue;
    let joined = "";
    let headerEnd = i;
    for (let j = i; j < Math.min(lines.length, i + 10); j += 1) {
      const piece = lines[j]!.replace(/\/\/.*$/u, "").trim();
      if (piece) joined = joined ? `${joined} ${piece}` : piece;
      headerEnd = j;
      if (piece.includes("{") || piece.includes(";")) break;
    }
    if (!joined.includes("{") || joined.indexOf(";") !== -1 && joined.indexOf(";") < joined.indexOf("{")) {
      continue;
    }
    const beforeParen = joined.slice(0, joined.indexOf("(")).trim();
    const fnMatch = /(?:([A-Za-z_][A-Za-z0-9_:]*::~?[A-Za-z_][A-Za-z0-9_]*)|([A-Za-z_][A-Za-z0-9_]*))$/u.exec(
      beforeParen,
    );
    if (!fnMatch) continue;
    const fnName = (fnMatch[1] ?? fnMatch[2] ?? "").trim();
    const bare = fnName.split("::").pop() ?? fnName;
    if (!fnName || CONTROL_KEYWORDS.has(bare)) continue;
    if (!fnName.includes("::") && beforeParen === fnName) continue;

    const endLine = findBalancedEndLine(lines, headerEnd);
    out.push({
      kind: fnName.includes("::") ? "method" : "function",
      name: fnName,
      signature: joined.slice(0, joined.indexOf("{")).trim().slice(0, 140),
      startLine: i + 1,
      endLine,
    });
    callableEndLine = endLine;
    i = headerEnd;
  }
  return out;
}

function extractBraceLanguageSymbols(
  lines: readonly string[],
  _language: string,
  cap: number,
): OutlineSymbolItem[] {
  const out: OutlineSymbolItem[] = [];
  for (let i = 0; i < lines.length && out.length < cap; i += 1) {
    const raw = lines[i]!;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith("//") || trimmed.startsWith("/*") || trimmed.startsWith("*"))
      continue;
    const indent = raw.length - raw.trimStart().length;
    if (indent > 4) continue;

    for (const pat of BRACE_PATTERNS) {
      if (pat.kind === "method" && indent === 0) continue;
      const m = pat.re.exec(trimmed);
      if (!m) continue;
      const name = (m[1] ?? m[2] ?? "").trim();
      if (!name || CONTROL_KEYWORDS.has(name)) break;
      out.push({
        kind: pat.kind,
        name,
        signature: trimmed.replace(/\s*\{\s*$/u, "").slice(0, 140),
        startLine: i + 1,
        endLine: findBalancedEndLine(lines, i),
      });
      break;
    }
  }
  return out;
}

function findBalancedEndLine(lines: readonly string[], startIdx: number): number {
  let depth = 0;
  let sawOpen = false;
  for (let i = startIdx; i < lines.length; i += 1) {
    const line = lines[i]!;
    for (let k = 0; k < line.length; k += 1) {
      const ch = line[k];
      if (ch === "/" && line[k + 1] === "/") break;
      if (ch === "{") {
        depth += 1;
        sawOpen = true;
      } else if (ch === "}" && sawOpen) {
        depth -= 1;
        if (depth <= 0) return i + 1;
      }
    }
    if (!sawOpen && line.trimEnd().endsWith(";")) {
      return i + 1;
    }
  }
  return startIdx + 1;
}
