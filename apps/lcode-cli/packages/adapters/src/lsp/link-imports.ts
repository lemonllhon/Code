import { createHash } from "node:crypto";
import { extname } from "node:path";
import type * as Ts from "typescript";
import { loadTypeScript } from "./rename-ts-host.js";
import { getVueAttr, parseVueSfc } from "./rename-vue-sfc.js";

export type ImportRecordKind =
  | "named"
  | "named_alias"
  | "default"
  | "namespace"
  | "module"
  | "dynamic";

export interface ImportRecord {
  key: string;
  kind: ImportRecordKind;
  importedName?: string;
  localName?: string;
  specifier?: string;
  typeOnly?: boolean;
  start: number;
  end: number;
  statementId: number;
}

export interface ScriptImportIndex {
  hash: string;
  lineStarts: number[];
  records: ImportRecord[];
}

export interface ScriptImportMatch {
  line: number;
  character: number;
  length: number;
  record: ImportRecord;
}

const MAX_IMPORT_INDEX_CACHE = 512;
const importIndexCache = new Map<string, ScriptImportIndex>();
const SCRIPT_EXT_SUFFIX_RE = /\.(?:vue|[cm]?[jt]sx?|json)$/iu;

export function computeLineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    if (ch === 13) {
      if (text.charCodeAt(i + 1) === 10) i++;
      starts.push(i + 1);
    } else if (ch === 10) {
      starts.push(i + 1);
    }
  }
  return starts;
}

export function offsetToUtf16Position(
  lineStarts: readonly number[],
  offset: number,
): { line: number; character: number } {
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (lineStarts[mid]! <= offset) lo = mid;
    else hi = mid - 1;
  }
  return { line: lo, character: Math.max(0, offset - lineStarts[lo]!) };
}

function scriptKindFor(ts: typeof Ts, filePath: string, lang?: string): Ts.ScriptKind {
  const lower = (lang ?? extname(filePath).slice(1)).toLowerCase();
  if (lower === "tsx") return ts.ScriptKind.TSX;
  if (lower === "jsx") return ts.ScriptKind.JSX;
  if (lower === "js" || lower === "mjs" || lower === "cjs") return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

function extractModuleBase(
  specifier: string,
  literalStart: number,
  body: string,
): { key: string; start: number; end: number } | null {
  const clean = specifier.split(/[?#]/u, 1)[0] ?? "";
  if (!clean) return null;
  const slash = clean.lastIndexOf("/");
  const segment = clean.slice(slash + 1);
  if (!segment) return null;
  const key = segment.replace(SCRIPT_EXT_SUFFIX_RE, "");
  if (!key) return null;
  const innerStart = literalStart + 1;
  const candidateStart = innerStart + slash + 1;
  if (body.slice(candidateStart, candidateStart + key.length) === key) {
    return { key, start: candidateStart, end: candidateStart + key.length };
  }
  return { key, start: innerStart, end: innerStart + specifier.length };
}

function collectScriptBlockImports(
  ts: typeof Ts,
  body: string,
  baseOffset: number,
  scriptKind: Ts.ScriptKind,
  records: ImportRecord[],
  nextStatementId: () => number,
): void {
  const sf = ts.createSourceFile("link-scan.ts", body, ts.ScriptTarget.Latest, false, scriptKind);

  const pushModuleKey = (
    specNode: Ts.StringLiteralLike,
    kind: "module" | "dynamic",
    statementId: number,
  ) => {
    const info = extractModuleBase(specNode.text, specNode.getStart(sf), body);
    if (!info) return;
    records.push({
      key: info.key,
      kind,
      specifier: specNode.text,
      start: baseOffset + info.start,
      end: baseOffset + info.end,
      statementId,
    });
  };

  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt) && ts.isStringLiteralLike(stmt.moduleSpecifier)) {
      const statementId = nextStatementId();
      const specifier = stmt.moduleSpecifier.text;
      const clause = stmt.importClause;
      if (clause) {
        const clauseTypeOnly = Boolean(clause.isTypeOnly);
        if (clause.name) {
          records.push({
            key: clause.name.text,
            kind: "default",
            importedName: "default",
            localName: clause.name.text,
            specifier,
            typeOnly: clauseTypeOnly,
            start: baseOffset + clause.name.getStart(sf),
            end: baseOffset + clause.name.getEnd(),
            statementId,
          });
        }
        const bindings = clause.namedBindings;
        if (bindings && ts.isNamespaceImport(bindings)) {
          records.push({
            key: bindings.name.text,
            kind: "namespace",
            importedName: "*",
            localName: bindings.name.text,
            specifier,
            typeOnly: clauseTypeOnly,
            start: baseOffset + bindings.name.getStart(sf),
            end: baseOffset + bindings.name.getEnd(),
            statementId,
          });
        } else if (bindings && ts.isNamedImports(bindings)) {
          for (const el of bindings.elements) {
            const imported = el.propertyName ?? el.name;
            const typeOnly = clauseTypeOnly || Boolean(el.isTypeOnly);
            const importedStart = ts.isStringLiteral(imported)
              ? imported.getStart(sf) + 1
              : imported.getStart(sf);
            const importedEnd = ts.isStringLiteral(imported)
              ? imported.getEnd() - 1
              : imported.getEnd();
            records.push({
              key: imported.text,
              kind: "named",
              importedName: imported.text,
              localName: el.name.text,
              specifier,
              typeOnly,
              start: baseOffset + importedStart,
              end: baseOffset + importedEnd,
              statementId,
            });
            if (el.propertyName && el.name.text !== imported.text) {
              records.push({
                key: el.name.text,
                kind: "named_alias",
                importedName: imported.text,
                localName: el.name.text,
                specifier,
                typeOnly,
                start: baseOffset + el.name.getStart(sf),
                end: baseOffset + el.name.getEnd(),
                statementId,
              });
            }
          }
        }
      }
      pushModuleKey(stmt.moduleSpecifier, "module", statementId);
    } else if (
      ts.isExportDeclaration(stmt) &&
      stmt.moduleSpecifier &&
      ts.isStringLiteralLike(stmt.moduleSpecifier)
    ) {
      const statementId = nextStatementId();
      const specifier = stmt.moduleSpecifier.text;
      const clause = stmt.exportClause;
      const clauseTypeOnly = Boolean(stmt.isTypeOnly);
      if (clause && ts.isNamespaceExport(clause)) {
        records.push({
          key: clause.name.text,
          kind: "namespace",
          importedName: "*",
          localName: clause.name.text,
          specifier,
          typeOnly: clauseTypeOnly,
          start: baseOffset + clause.name.getStart(sf),
          end: baseOffset + clause.name.getEnd(),
          statementId,
        });
      } else if (clause && ts.isNamedExports(clause)) {
        for (const el of clause.elements) {
          const imported = el.propertyName ?? el.name;
          const typeOnly = clauseTypeOnly || Boolean(el.isTypeOnly);
          const importedStart = ts.isStringLiteral(imported)
            ? imported.getStart(sf) + 1
            : imported.getStart(sf);
          const importedEnd = ts.isStringLiteral(imported)
            ? imported.getEnd() - 1
            : imported.getEnd();
          records.push({
            key: imported.text,
            kind: "named",
            importedName: imported.text,
            localName: el.name.text,
            specifier,
            typeOnly,
            start: baseOffset + importedStart,
            end: baseOffset + importedEnd,
            statementId,
          });
          if (el.propertyName && el.name.text !== imported.text) {
            records.push({
              key: el.name.text,
              kind: "named_alias",
              importedName: imported.text,
              localName: el.name.text,
              specifier,
              typeOnly,
              start: baseOffset + el.name.getStart(sf),
              end: baseOffset + el.name.getEnd(),
              statementId,
            });
          }
        }
      }
      pushModuleKey(stmt.moduleSpecifier, "module", statementId);
    }
  }

  const visitDynamic = (node: Ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length >= 1 &&
      ts.isStringLiteralLike(node.arguments[0]!)
    ) {
      pushModuleKey(node.arguments[0]!, "dynamic", nextStatementId());
    }
    ts.forEachChild(node, visitDynamic);
  };
  ts.forEachChild(sf, visitDynamic);
}

/**
 * 根因：此前 `link:vue`/`link:react` 按行正则匹配 `import { ... }`，无法识别跨行具名导入，且容易受注释与字符串干扰。
 * 修复依据：基于 SFC 块解析与 TypeScript `createSourceFile` AST 构建按 `(filePath, sha256)` 缓存的导入索引，
 * 同时用原始文档行起始表精确回映 UTF-16 坐标，彻底消除多行排版、CRLF、中文与 Emoji 偏移偏差。
 */
export function getScriptImportIndex(
  filePath: string,
  sourceText: string,
  typescriptPath?: string,
): ScriptImportIndex | null {
  const hash = createHash("sha256").update(sourceText).digest("hex");
  const cached = importIndexCache.get(filePath);
  if (cached && cached.hash === hash) {
    importIndexCache.delete(filePath);
    importIndexCache.set(filePath, cached);
    return cached;
  }

  const ts = loadTypeScript(typescriptPath);
  if (!ts) return null;

  const lineStarts = computeLineStarts(sourceText);
  const records: ImportRecord[] = [];
  let stmtCounter = 0;
  const nextStatementId = () => ++stmtCounter;

  if (/\.vue$/iu.test(filePath)) {
    const { blocks } = parseVueSfc(sourceText);
    for (const block of blocks) {
      if (block.tag !== "script") continue;
      const srcAttr = getVueAttr(block.attrs, "src");
      if (srcAttr?.value) {
        const clean = srcAttr.value.split(/[?#]/u, 1)[0] ?? "";
        const slash = clean.lastIndexOf("/");
        const key = clean.slice(slash + 1).replace(SCRIPT_EXT_SUFFIX_RE, "");
        if (key) {
          const offset = srcAttr.valueStart + slash + 1;
          records.push({
            key,
            kind: "module",
            specifier: srcAttr.value,
            start: offset,
            end: offset + key.length,
            statementId: nextStatementId(),
          });
        }
        continue;
      }
      const lang = getVueAttr(block.attrs, "lang")?.value;
      const body = sourceText.slice(block.bodyStart, block.bodyEnd);
      collectScriptBlockImports(
        ts,
        body,
        block.bodyStart,
        scriptKindFor(ts, filePath, lang),
        records,
        nextStatementId,
      );
    }
  } else {
    collectScriptBlockImports(
      ts,
      sourceText,
      0,
      scriptKindFor(ts, filePath),
      records,
      nextStatementId,
    );
  }

  const index: ScriptImportIndex = { hash, lineStarts, records };
  if (importIndexCache.size >= MAX_IMPORT_INDEX_CACHE) {
    const oldest = importIndexCache.keys().next().value;
    if (oldest !== undefined) importIndexCache.delete(oldest);
  }
  importIndexCache.set(filePath, index);
  return index;
}

export function scanScriptImports(
  filePath: string,
  sourceText: string,
  key: string,
  typescriptPath?: string,
): ScriptImportMatch[] | null {
  const index = getScriptImportIndex(filePath, sourceText, typescriptPath);
  if (!index) return null;

  const seenStatement = new Set<number>();
  const matches: ScriptImportMatch[] = [];
  for (const record of index.records) {
    if (record.key !== key) continue;
    // 同一条 import 语句中默认绑定与模块基名同名时（如 `import Card from "./Card.vue"`）仅产出绑定位置，避免重复条目。
    if (record.kind === "module" && seenStatement.has(record.statementId)) continue;
    seenStatement.add(record.statementId);
    const pos = offsetToUtf16Position(index.lineStarts, record.start);
    matches.push({
      line: pos.line,
      character: pos.character,
      length: Math.max(1, record.end - record.start),
      record,
    });
  }
  return matches;
}
