import { opendir } from "node:fs/promises";
import { dirname, extname, join, resolve } from "node:path";

const IGNORED_SCAN_DIRS = new Set([
  ".git",
  "node_modules",
  "target",
  "build",
  ".gradle",
  ".settings",
  ".idea",
  ".lcode",
  "bin",
  "out",
  "dist",
]);

export const JAVA_NON_SYMBOL_KEYWORDS = new Set([
  "abstract",
  "assert",
  "boolean",
  "break",
  "byte",
  "case",
  "catch",
  "char",
  "class",
  "const",
  "continue",
  "default",
  "do",
  "double",
  "else",
  "enum",
  "exports",
  "extends",
  "false",
  "final",
  "finally",
  "float",
  "for",
  "goto",
  "if",
  "implements",
  "import",
  "instanceof",
  "int",
  "interface",
  "long",
  "module",
  "native",
  "new",
  "null",
  "open",
  "opens",
  "package",
  "permits",
  "private",
  "protected",
  "provides",
  "public",
  "record",
  "requires",
  "return",
  "sealed",
  "short",
  "static",
  "strictfp",
  "super",
  "switch",
  "synchronized",
  "this",
  "throw",
  "throws",
  "to",
  "transient",
  "transitive",
  "true",
  "try",
  "uses",
  "var",
  "void",
  "volatile",
  "when",
  "while",
  "with",
  "yield",
]);

function isJavaIdentStart(code: number): boolean {
  return (
    code === 36 ||
    code === 95 ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code >= 128
  );
}

function isJavaIdentPart(code: number): boolean {
  return isJavaIdentStart(code) || (code >= 48 && code <= 57);
}

/**
 * 将块注释、行注释、字符串与字符字面量等长替换为空格，严格保留 \r 与 \n，
 * 确保候选标识符扫描不误命中注释/字符串且 UTF-16 行列坐标 1:1 完全一致。
 */
export function maskJavaCodeUnits(text: string): string {
  const out = new Uint16Array(text.length);
  let state: "code" | "line_comment" | "block_comment" | "string" | "char" = "code";
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    const n = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
    const isNl = c === 10 || c === 13;
    if (state === "code") {
      if (c === 47 && n === 47) {
        out[i] = 32;
        out[++i] = 32;
        state = "line_comment";
      } else if (c === 47 && n === 42) {
        out[i] = 32;
        out[++i] = 32;
        state = "block_comment";
      } else if (c === 34) {
        out[i] = 32;
        state = "string";
      } else if (c === 39) {
        out[i] = 32;
        state = "char";
      } else {
        out[i] = c;
      }
    } else if (state === "line_comment") {
      if (isNl) {
        out[i] = c;
        state = "code";
      } else out[i] = 32;
    } else if (state === "block_comment") {
      if (c === 42 && n === 47) {
        out[i] = 32;
        out[++i] = 32;
        state = "code";
      } else out[i] = isNl ? c : 32;
    } else if (c === 92 && i + 1 < text.length) {
      out[i] = 32;
      const nextCode = text.charCodeAt(++i);
      out[i] = nextCode === 10 || nextCode === 13 ? nextCode : 32;
    } else if ((state === "string" && c === 34) || (state === "char" && c === 39)) {
      out[i] = 32;
      state = "code";
    } else if (isNl) {
      out[i] = c;
      state = "code";
    } else {
      out[i] = 32;
    }
  }
  const chunks: string[] = [];
  for (let offset = 0; offset < out.length; offset += 8192) {
    chunks.push(String.fromCharCode(...out.subarray(offset, offset + 8192)));
  }
  return chunks.join("");
}

export function extractJavaIdentifierAt(
  text: string,
  position: { line: number; character: number },
): { name: string; position: { line: number; character: number } } | undefined {
  const lines = maskJavaCodeUnits(text).split(/\r\n|\r|\n/u);
  const lineText = lines[position.line];
  if (!lineText) return undefined;
  const pattern = /[$A-Z_a-z][$0-9A-Z_a-z]*/gu;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(lineText)) !== null) {
    const start = match.index;
    const end = start + match[0].length;
    if (position.character >= start && position.character <= end) {
      if (match[0].length < 2 || JAVA_NON_SYMBOL_KEYWORDS.has(match[0])) return undefined;
      return { name: match[0], position: { line: position.line, character: start } };
    }
  }
  return undefined;
}

export function findCandidateIdentifierPositions(
  text: string,
  ident: string,
  options: { skipPackageAndImport: boolean; maxPerFile: number },
): Array<{ line: number; character: number }> {
  const lines = maskJavaCodeUnits(text).split(/\r\n|\r|\n/u);
  const hits: Array<{ line: number; character: number }> = [];
  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const lineText = lines[lineIdx]!;
    if (!lineText.includes(ident)) continue;
    if (options.skipPackageAndImport) {
      const trimmed = lineText.trimStart();
      if (trimmed.startsWith("package ") || trimmed.startsWith("import ")) continue;
    }
    let from = 0;
    while (from <= lineText.length - ident.length) {
      const at = lineText.indexOf(ident, from);
      if (at === -1) break;
      const beforeOk = at === 0 || !isJavaIdentPart(lineText.charCodeAt(at - 1));
      const afterIdx = at + ident.length;
      const afterOk = afterIdx >= lineText.length || !isJavaIdentPart(lineText.charCodeAt(afterIdx));
      if (beforeOk && afterOk) {
        hits.push({ line: lineIdx, character: at });
        if (hits.length >= options.maxPerFile) return hits;
      }
      from = at + ident.length;
    }
  }
  return hits;
}

export function findMethodCallPositionsInLines(
  text: string,
  startLine: number,
  endLine: number,
  excludePos: { line: number; character: number },
  maxCalls: number,
): Array<{ name: string; position: { line: number; character: number } }> {
  const lines = maskJavaCodeUnits(text).split(/\r\n|\r|\n/u);
  const calls: Array<{ name: string; position: { line: number; character: number } }> = [];
  const last = Math.min(lines.length - 1, endLine);
  const pattern = /([$A-Z_a-z][$0-9A-Z_a-z]*)\s*\(/gu;
  for (let lineIdx = Math.max(0, startLine); lineIdx <= last; lineIdx++) {
    const lineText = lines[lineIdx]!;
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(lineText)) !== null) {
      const name = match[1]!;
      const character = match.index;
      if (name.length < 2 || JAVA_NON_SYMBOL_KEYWORDS.has(name)) continue;
      if (lineIdx === excludePos.line && character === excludePos.character) continue;
      calls.push({ name, position: { line: lineIdx, character } });
      if (calls.length >= maxCalls) return calls;
    }
  }
  return calls;
}

function sharedPrefixDepth(dirA: string, dirB: string): number {
  const partsA = resolve(dirA).toLowerCase().split(/[/\\]+/u);
  const partsB = resolve(dirB).toLowerCase().split(/[/\\]+/u);
  const limit = Math.min(partsA.length, partsB.length);
  let shared = 0;
  while (shared < limit && partsA[shared] === partsB[shared]) shared++;
  return shared;
}

export async function collectWorkspaceJavaFiles(
  root: string,
  anchorFilePath: string,
  maxFiles: number,
  signal: AbortSignal,
): Promise<string[]> {
  const discovered: string[] = [];
  const queue = [resolve(root)];
  const maxDiscovered = Math.max(maxFiles * 4, 1024);
  while (queue.length > 0 && discovered.length < maxDiscovered) {
    signal.throwIfAborted();
    const current = queue.shift()!;
    let dir;
    try {
      dir = await opendir(current);
    } catch {
      continue;
    }
    for await (const entry of dir) {
      signal.throwIfAborted();
      if (entry.name.startsWith(".") || IGNORED_SCAN_DIRS.has(entry.name.toLowerCase())) continue;
      const fullPath = join(current, entry.name);
      if (entry.isDirectory()) {
        queue.push(fullPath);
      } else if (entry.isFile() && extname(entry.name).toLowerCase() === ".java") {
        discovered.push(fullPath);
        if (discovered.length >= maxDiscovered) break;
      }
    }
  }
  const anchorDir = dirname(resolve(anchorFilePath));
  discovered.sort(
    (a, b) =>
      sharedPrefixDepth(dirname(b), anchorDir) - sharedPrefixDepth(dirname(a), anchorDir) ||
      a.localeCompare(b),
  );
  return discovered.slice(0, maxFiles);
}
