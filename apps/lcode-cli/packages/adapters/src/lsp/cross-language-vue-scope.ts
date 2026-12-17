import { basename, dirname, extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type * as Ts from "typescript";
import type { LspQuery } from "@lcode/contracts";
import type { LspResult } from "@lcode/shared";
import { isRecord } from "./documents.js";
import { computeLineStarts, offsetToUtf16Position, type ImportRecord } from "./link-imports.js";
import { loadTypeScript } from "./rename-ts-host.js";
import { isPropertyOrMemberNameString } from "./rename-ts-members.js";
import { buildVueVerificationDocument } from "./rename-vue.js";

export const SCRIPT_LANGUAGE_IDS: Readonly<Record<string, string>> = {
  ".vue": "vue",
  ".ts": "typescript",
  ".mts": "typescript",
  ".cts": "typescript",
  ".tsx": "typescriptreact",
  ".js": "javascript",
  ".mjs": "javascript",
  ".cjs": "javascript",
  ".jsx": "javascriptreact",
};

export const VUE_SCAN_SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "out",
  "coverage",
  ".turbo",
  ".next",
  ".nuxt",
  "vendor",
  "target",
]);

const TS_JS_EXTS = new Set([".ts", ".mts", ".cts", ".tsx", ".js", ".mjs", ".cjs", ".jsx"]);
const CROSS_LANGUAGE_VUE_OPS = new Set<LspQuery["operation"]>([
  "findReferences",
  "impact",
  "incomingCalls",
  "previewRename",
]);

export function isCrossLanguageVueScriptOp(
  filePath: string,
  operation: LspQuery["operation"],
): boolean {
  return TS_JS_EXTS.has(extname(filePath).toLowerCase()) && CROSS_LANGUAGE_VUE_OPS.has(operation);
}

function bindingNamesContain(ts: typeof Ts, name: Ts.BindingName, target: string): boolean {
  if (ts.isIdentifier(name)) return name.text === target;
  for (const el of name.elements) {
    if (ts.isBindingElement(el) && bindingNamesContain(ts, el.name, target)) return true;
  }
  return false;
}

function blockDeclaresLocal(ts: typeof Ts, scope: Ts.Node, target: string): boolean {
  if (ts.isFunctionLike(scope)) {
    for (const param of scope.parameters) {
      if (bindingNamesContain(ts, param.name, target)) return true;
    }
  }
  if (ts.isCatchClause(scope) && scope.variableDeclaration) {
    if (bindingNamesContain(ts, scope.variableDeclaration.name, target)) return true;
  }
  if (
    (ts.isForStatement(scope) || ts.isForInStatement(scope) || ts.isForOfStatement(scope)) &&
    scope.initializer &&
    ts.isVariableDeclarationList(scope.initializer)
  ) {
    for (const decl of scope.initializer.declarations) {
      if (bindingNamesContain(ts, decl.name, target)) return true;
    }
  }
  if (ts.isBlock(scope)) {
    for (const stmt of scope.statements) {
      if (ts.isVariableStatement(stmt)) {
        for (const decl of stmt.declarationList.declarations) {
          if (bindingNamesContain(ts, decl.name, target)) return true;
        }
      } else if (ts.isFunctionDeclaration(stmt) && stmt.name?.text === target) {
        return true;
      } else if (ts.isClassDeclaration(stmt) && stmt.name?.text === target) {
        return true;
      }
    }
  }
  return false;
}

function isMemberOrExportPosition(ts: typeof Ts, ident: Ts.Identifier): boolean {
  const parent = ident.parent;
  if (!parent) return false;
  if (ts.isPropertyAccessExpression(parent) && parent.name === ident) return true;
  if (
    (ts.isPropertyAssignment(parent) ||
      ts.isMethodDeclaration(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isPropertySignature(parent) ||
      ts.isMethodSignature(parent) ||
      ts.isGetAccessorDeclaration(parent) ||
      ts.isSetAccessorDeclaration(parent) ||
      ts.isEnumMember(parent)) &&
    parent.name === ident
  )
    return true;
  if (ts.isBindingElement(parent) && parent.propertyName === ident) return true;
  if (ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent)) return true;
  return false;
}

function isModulePrivateTopLevel(ts: typeof Ts, sf: Ts.SourceFile, name: string): boolean {
  let hasModuleSyntax = false;
  let declaredLocally = false;
  for (const stmt of sf.statements) {
    const mods = ts.canHaveModifiers(stmt) ? ts.getModifiers(stmt) : undefined;
    const isExported = Boolean(mods?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword));
    if (
      isExported ||
      ts.isImportDeclaration(stmt) ||
      ts.isExportDeclaration(stmt) ||
      ts.isExportAssignment(stmt)
    ) {
      hasModuleSyntax = true;
    }
    if (ts.isExportAssignment(stmt)) {
      if (ts.isIdentifier(stmt.expression) && stmt.expression.text === name) return false;
    }
    if (ts.isExportDeclaration(stmt)) {
      if (stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
        for (const el of stmt.exportClause.elements) {
          if ((el.propertyName ?? el.name).text === name) return false;
        }
      }
    }
    if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (bindingNamesContain(ts, decl.name, name)) {
          if (isExported) return false;
          declaredLocally = true;
        }
      }
    } else if (
      (ts.isFunctionDeclaration(stmt) ||
        ts.isClassDeclaration(stmt) ||
        ts.isInterfaceDeclaration(stmt) ||
        ts.isTypeAliasDeclaration(stmt) ||
        ts.isEnumDeclaration(stmt)) &&
      stmt.name?.text === name
    ) {
      if (isExported) return false;
      declaredLocally = true;
    }
  }
  return hasModuleSyntax && declaredLocally;
}

export function inspectTargetScriptSymbol(
  filePath: string,
  sourceText: string,
  position: { line: number; character: number },
  typescriptPath?: string,
): { symbolName?: string; strictlyLocal: boolean; targetModuleKeys: string[] } {
  const baseNoExt = basename(filePath).replace(/\.[cm]?[jt]sx?$/iu, "");
  const targetModuleKeys = baseNoExt ? [baseNoExt] : [];
  if (baseNoExt === "index") {
    const parentName = basename(dirname(filePath));
    if (parentName && !targetModuleKeys.includes(parentName)) targetModuleKeys.push(parentName);
  }
  const ts = loadTypeScript(typescriptPath);
  if (!ts) return { strictlyLocal: false, targetModuleKeys };

  const lineStarts = computeLineStarts(sourceText);
  const lineStart = lineStarts[position.line];
  if (lineStart === undefined) return { strictlyLocal: false, targetModuleKeys };
  const offset = lineStart + position.character;

  const ext = extname(filePath).toLowerCase();
  const kind =
    ext === ".tsx"
      ? ts.ScriptKind.TSX
      : ext === ".jsx"
        ? ts.ScriptKind.JSX
        : ext === ".js" || ext === ".mjs" || ext === ".cjs"
          ? ts.ScriptKind.JS
          : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.Latest, true, kind);

  let hit: Ts.Identifier | Ts.StringLiteral | Ts.NoSubstitutionTemplateLiteral | undefined;
  const visit = (node: Ts.Node) => {
    if (hit || offset < node.getFullStart() || offset > node.getEnd()) return;
    if (ts.isIdentifier(node) && offset >= node.getStart(sf) && offset <= node.getEnd()) {
      hit = node;
      return;
    }
    if (
      (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) &&
      offset >= node.getStart(sf) &&
      offset <= node.getEnd() &&
      isPropertyOrMemberNameString(ts, node)
    ) {
      hit = node;
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  if (!hit) return { strictlyLocal: false, targetModuleKeys };

  if (ts.isIdentifier(hit) && !isMemberOrExportPosition(ts, hit)) {
    let cur: Ts.Node | undefined = hit.parent;
    while (cur && !ts.isSourceFile(cur)) {
      if (blockDeclaresLocal(ts, cur, hit.text)) {
        return { symbolName: hit.text, strictlyLocal: true, targetModuleKeys };
      }
      cur = cur.parent;
    }
    if (isModulePrivateTopLevel(ts, sf, hit.text)) {
      return { symbolName: hit.text, strictlyLocal: true, targetModuleKeys };
    }
  }
  return { symbolName: hit.text, strictlyLocal: false, targetModuleKeys };
}

export interface VueSymbolUsageScan {
  positions: Array<{ line: number; character: number; fromImport: boolean }>;
  importLineRanges: Array<{ startLine: number; endLine: number }>;
}

/**
 * 根因：仅比对 import 绑定名会漏掉 `import { obj }; obj.calcValue()`、类型导入成员访问、经 barrel 再导出及模板表达式调用。
 * 修复依据：使用与重命名校验一致的 Vue 虚拟脚本+模板映射扫描真实代码标识符与属性名节点，并回映到原 Vue UTF-16 坐标。
 */
export function scanVueSymbolUsages(
  sourceText: string,
  symbolName: string,
  lineStarts: readonly number[],
  typescriptPath?: string,
): VueSymbolUsageScan | null {
  const ts = loadTypeScript(typescriptPath);
  if (!ts) return null;
  const { doc } = buildVueVerificationDocument(sourceText);
  const sf = ts.createSourceFile(
    doc.jsx ? "vue-usage.tsx" : "vue-usage.ts",
    doc.virtualText,
    ts.ScriptTarget.Latest,
    true,
    doc.jsx ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const importLineRanges: Array<{ startLine: number; endLine: number }> = [];
  for (const stmt of sf.statements) {
    if (!ts.isImportDeclaration(stmt)) continue;
    const mapped = doc.mapVirtualToVue(stmt.getStart(sf), stmt.getEnd());
    if (!mapped) continue;
    importLineRanges.push({
      startLine: offsetToUtf16Position(lineStarts, mapped.start).line,
      endLine: offsetToUtf16Position(lineStarts, mapped.end).line,
    });
  }
  const positions: Array<{ line: number; character: number; fromImport: boolean }> = [];
  const seen = new Set<string>();
  const isInsideImport = (node: Ts.Node): boolean => {
    for (let cur: Ts.Node | undefined = node.parent; cur; cur = cur.parent) {
      if (ts.isImportDeclaration(cur) || ts.isExportDeclaration(cur)) return true;
    }
    return false;
  };
  const visit = (node: Ts.Node) => {
    if (positions.length >= 16) return;
    const isMatch =
      (ts.isIdentifier(node) && node.text === symbolName) ||
      ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) &&
        node.text === symbolName &&
        isPropertyOrMemberNameString(ts, node));
    if (isMatch) {
      const mapped = doc.mapVirtualToVue(node.getStart(sf), node.getEnd());
      if (mapped) {
        const vueOffset = ts.isIdentifier(node) ? mapped.start : mapped.start + 1;
        const pos = offsetToUtf16Position(lineStarts, vueOffset);
        const key = `${pos.line}:${pos.character}`;
        if (!seen.has(key)) {
          seen.add(key);
          positions.push({ ...pos, fromImport: isInsideImport(node) });
        }
      }
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return { positions, importLineRanges };
}

export function selectRelevantImports(
  records: readonly ImportRecord[],
  sourceText: string,
  symbolName: string | undefined,
  targetModuleKeys: readonly string[],
): ImportRecord[] {
  const matchedModuleStatements = new Set<number>();
  for (const rec of records) {
    if ((rec.kind === "module" || rec.kind === "dynamic") && targetModuleKeys.includes(rec.key)) {
      matchedModuleStatements.add(rec.statementId);
    }
  }
  const out: ImportRecord[] = [];
  const hasSymbolInText = !symbolName || sourceText.includes(symbolName);
  for (const rec of records) {
    if (symbolName && (rec.kind === "named" || rec.kind === "default") && rec.key === symbolName) {
      out.push(rec);
      continue;
    }
    if (
      hasSymbolInText &&
      matchedModuleStatements.has(rec.statementId) &&
      (rec.kind === "namespace" || rec.kind === "default" || rec.kind === "dynamic")
    ) {
      out.push(rec);
    }
  }
  return out;
}

export function normalizeUriKey(uri: string): string {
  try {
    const p = resolve(fileURLToPath(uri));
    return process.platform === "win32" ? p.toLowerCase() : p;
  } catch (uriError) {
    // 非 file URI 退回原始字符串比对。
    void uriError;
    return uri;
  }
}

export interface ExtractedDefinitionLocation {
  uriKey: string;
  startLine?: number;
}

export function extractDefinitionLocations(value: unknown): ExtractedDefinitionLocation[] {
  const list = Array.isArray(value) ? value : value ? [value] : [];
  const out: ExtractedDefinitionLocation[] = [];
  for (const item of list) {
    if (!isRecord(item)) continue;
    const raw =
      typeof item.targetUri === "string"
        ? item.targetUri
        : typeof item.uri === "string"
          ? item.uri
          : undefined;
    if (!raw) continue;
    const span = isRecord(item.targetSelectionRange)
      ? item.targetSelectionRange
      : isRecord(item.targetRange)
        ? item.targetRange
        : isRecord(item.range)
          ? item.range
          : undefined;
    const startLine =
      span && isRecord(span.start) && typeof span.start.line === "number"
        ? span.start.line
        : undefined;
    out.push({ uriKey: normalizeUriKey(raw), startLine });
  }
  return out;
}

export function stripBlockedRenamePreview(result: LspResult, reason?: string): LspResult {
  if (result.operation !== "previewRename" || !result.preview) return result;
  const note =
    reason ??
    "Rename preview is incomplete and cannot be applied automatically until full coverage is verified.";
  const baseText = result.preview.text.trim();
  const text = baseText.includes(note) ? baseText : baseText ? `${baseText}\n${note}` : note;
  return {
    ...result,
    status: "partial",
    preview: { files: result.preview.files, text },
  };
}
