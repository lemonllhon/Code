import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import type { LspQuery } from "@lcode/contracts";
import type { LspResult } from "@lcode/shared";
import { isSameDocumentUri } from "./connection-status.js";
import type { LanguageConnection } from "./connection.js";
import { isRecord, LocationResults } from "./documents.js";
import {
  collectWorkspaceJavaFiles,
  extractJavaIdentifierAt,
  findCandidateIdentifierPositions,
  findMethodCallPositionsInLines,
  JAVA_NON_SYMBOL_KEYWORDS,
} from "./java-recovery-scan.js";
import type { InstalledLspServer } from "./server.js";

const MAX_JAVA_SCAN_FILES = 256;
const MAX_JAVA_FILE_BYTES = 512 * 1024;
const MAX_CANDIDATE_SITES = 36;
const MAX_CALLS_IN_METHOD = 28;
const CALLABLE_KINDS = new Set([6, 9, 12]);

export interface RecoverySessionView {
  readonly connection: LanguageConnection;
  readonly server: InstalledLspServer;
  readonly uri: string;
  readonly root: string;
  readonly opened: string[];
  readonly javaComplete?: () => boolean;
}

interface ParsedSymbolSpan {
  name: string;
  bareIdent: string;
  kind: number;
  range: { start: { line: number; character: number }; end: { line: number; character: number } };
  selectionRange: {
    start: { line: number; character: number };
    end: { line: number; character: number };
  };
}

function cleanSymbolDisplayName(value: unknown): string | undefined {
  if (typeof value !== "string" || /[/\u005c\p{Cc}]/u.test(value)) return undefined;
  const trimmed = value.trim().slice(0, 256).replace(/[\uD800-\uDBFF]$/u, "");
  return trimmed || undefined;
}

function posCompare(
  a: { line: number; character: number },
  b: { line: number; character: number },
): number {
  return a.line - b.line || a.character - b.character;
}

function containsPos(
  span: { start: { line: number; character: number }; end: { line: number; character: number } },
  pos: { line: number; character: number },
): boolean {
  return posCompare(pos, span.start) >= 0 && posCompare(pos, span.end) <= 0;
}

function parseSymbolTree(items: unknown, out: ParsedSymbolSpan[] = []): ParsedSymbolSpan[] {
  if (!Array.isArray(items)) return out;
  for (const raw of items) {
    if (!isRecord(raw) || !isRecord(raw.range) || !isRecord(raw.selectionRange)) continue;
    const rStart = raw.range.start;
    const rEnd = raw.range.end;
    const sStart = raw.selectionRange.start;
    const sEnd = raw.selectionRange.end;
    if (
      !isRecord(rStart) ||
      !isRecord(rEnd) ||
      !isRecord(sStart) ||
      !isRecord(sEnd) ||
      typeof rStart.line !== "number" ||
      typeof rStart.character !== "number" ||
      typeof rEnd.line !== "number" ||
      typeof rEnd.character !== "number" ||
      typeof sStart.line !== "number" ||
      typeof sStart.character !== "number" ||
      typeof sEnd.line !== "number" ||
      typeof sEnd.character !== "number"
    )
      continue;
    const display = cleanSymbolDisplayName(raw.name) ?? "";
    const bareIdent = display.split(/[(:<\s]/u)[0]?.trim() ?? "";
    const kind = typeof raw.kind === "number" ? raw.kind : 0;
    if (display) {
      out.push({
        name: display,
        bareIdent,
        kind,
        range: {
          start: { line: rStart.line, character: rStart.character },
          end: { line: rEnd.line, character: rEnd.character },
        },
        selectionRange: {
          start: { line: sStart.line, character: sStart.character },
          end: { line: sEnd.line, character: sEnd.character },
        },
      });
    }
    if (Array.isArray(raw.children)) parseSymbolTree(raw.children, out);
  }
  return out;
}

function findInnermostEnclosingCallable(
  symbols: readonly ParsedSymbolSpan[],
  pos: { line: number; character: number },
): ParsedSymbolSpan | undefined {
  let best: ParsedSymbolSpan | undefined;
  for (const sym of symbols) {
    if (!CALLABLE_KINDS.has(sym.kind)) continue;
    if (!containsPos(sym.range, pos) && sym.selectionRange.start.line !== pos.line) continue;
    if (
      !best ||
      posCompare(sym.range.start, best.range.start) >= 0 &&
        posCompare(sym.range.end, best.range.end) <= 0
    ) {
      best = sym;
    }
  }
  return best;
}

async function requestDefinitionsAt(
  connection: LanguageConnection,
  root: string,
  uri: string,
  position: { line: number; character: number },
  deadline: AbortSignal,
) {
  const raw = await connection
    .request("textDocument/definition", { textDocument: { uri }, position }, deadline)
    .catch((error) => {
      deadline.throwIfAborted();
      if (connection.failure) throw error;
      return null;
    });
  const check = new LocationResults(root, deadline);
  await check.navigation(raw, false);
  return check.finish("goToDefinition").locations ?? [];
}

/**
 * 根因：当 Maven 外部依赖 JAR 未缓存时，方法签名含未解析外部类型（如 SysUser）会使 JDT SearchEngine 的
 * MethodPattern 无法匹配 ProblemReferenceBinding，导致 findReferences / impact / incomingCalls / outgoingCalls 返回 0 条，
 * 尽管调用点上的 JDT textDocument/definition 已能通过单类 AST ProblemMethodBinding 准确跳回声明。
 * 修复依据：仅在 Java 工作区不完整且主查询漏报时，扫描工作区有界候选位点并逐一通过 JDT 自身的
 * textDocument/definition 做编译器级反向定义核验（绝不输出未核验的纯文本匹配）。
 */
export async function maybeRecoverIncompleteJavaSemanticResult(
  session: RecoverySessionView,
  request: LspQuery,
  sourceText: string,
  position: { line: number; character: number },
  primary: LspResult,
  deadline: AbortSignal,
): Promise<LspResult> {
  const { connection, server, uri, root } = session;
  const { operation } = request;
  const offset = request.offset ?? 0;
  if (!server.waitForJava) return primary;
  const incomplete = Boolean(
    connection.preparedWorkspaceIncomplete ||
      (session.javaComplete && !session.javaComplete()) ||
      connection.isJavaNonProjectUri?.(uri),
  );
  if (!incomplete) return primary;

  if (operation === "findReferences" || operation === "impact") {
    const refCount = (primary.locations ?? []).filter(
      (loc) => !loc.relation || loc.relation === "reference",
    ).length;
    if (refCount > 1) return primary;
  } else if (operation === "incomingCalls" || operation === "outgoingCalls") {
    if ((primary.locations?.length ?? 0) > 0) return primary;
  } else {
    return primary;
  }

  try {
    if (operation === "outgoingCalls") {
      const rawSymbols = await connection
        .request("textDocument/documentSymbol", { textDocument: { uri } }, deadline)
        .catch(() => null);
      const enclosing = findInnermostEnclosingCallable(parseSymbolTree(rawSymbols), position);
      if (!enclosing) return primary;
      const calls = findMethodCallPositionsInLines(
        sourceText,
        enclosing.range.start.line,
        enclosing.range.end.line,
        enclosing.selectionRange.start,
        MAX_CALLS_IN_METHOD,
      );
      if (calls.length === 0) return primary;
      const results = new LocationResults(root, deadline);
      const selfFile = await results.resolveFile(uri);
      for (const call of calls) {
        const defs = await requestDefinitionsAt(connection, root, uri, call.position, deadline);
        for (const def of defs) {
          if (
            selfFile &&
            def.file_path === selfFile.file_path &&
            def.range &&
            def.range.start.line > enclosing.selectionRange.start.line + 1 &&
            def.range.start.line <= enclosing.range.end.line + 1
          ) {
            continue;
          }
          results.add({ ...def, name: call.name, relation: "callee" });
        }
      }
      const recovered = results.finish("outgoingCalls", offset);
      return (recovered.locations?.length ?? 0) > 0 || offset > 0 ? recovered : primary;
    }

    let target = extractJavaIdentifierAt(sourceText, position);
    if (!target) {
      const rawSymbols = await connection
        .request("textDocument/documentSymbol", { textDocument: { uri } }, deadline)
        .catch(() => null);
      const onLine = parseSymbolTree(rawSymbols).find(
        (sym) =>
          sym.selectionRange.start.line === position.line &&
          sym.bareIdent.length >= 2 &&
          !JAVA_NON_SYMBOL_KEYWORDS.has(sym.bareIdent),
      );
      if (onLine) target = { name: onLine.bareIdent, position: onLine.selectionRange.start };
    }
    if (!target) return primary;

    const results = new LocationResults(root, deadline);
    for (const existing of primary.locations ?? []) results.add(existing);
    const selfFile = await results.resolveFile(uri);
    if (!selfFile) return primary;

    const decls = await requestDefinitionsAt(connection, root, uri, target.position, deadline);
    const declLineKeys = new Set<string>();
    for (const d of decls) {
      if (d.range) declLineKeys.add(`${d.file_path}:${d.range.start.line}`);
    }
    if (declLineKeys.size === 0) {
      declLineKeys.add(`${selfFile.file_path}:${target.position.line + 1}`);
    }
    const canonicalDecl = decls[0] ?? {
      file_path: selfFile.file_path,
      range: {
        start: { line: target.position.line + 1, character: target.position.character + 1 },
        end: {
          line: target.position.line + 1,
          character: target.position.character + target.name.length + 1,
        },
      },
    };
    if (operation === "findReferences" || operation === "impact") {
      results.add(
        operation === "impact" ? { ...canonicalDecl, relation: "reference" } : canonicalDecl,
      );
    }

    const files = await collectWorkspaceJavaFiles(
      root,
      request.filePath,
      MAX_JAVA_SCAN_FILES,
      deadline,
    );
    let checkedSites = 0;
    for (const candPath of files) {
      if (checkedSites >= MAX_CANDIDATE_SITES) break;
      deadline.throwIfAborted();
      const candUri = pathToFileURL(candPath).href;
      const alreadyOpen = session.opened.some((openUri) => isSameDocumentUri(openUri, candUri));
      let candText: string;
      if (isSameDocumentUri(candUri, uri)) {
        candText = sourceText;
      } else {
        try {
          const buf = await readFile(candPath);
          if (buf.byteLength > MAX_JAVA_FILE_BYTES) continue;
          candText = buf.toString("utf8");
        } catch {
          continue;
        }
      }
      if (!candText.includes(target.name)) continue;
      const candFile = await results.resolveFile(candUri);
      if (!candFile) continue;
      const rawPositions = findCandidateIdentifierPositions(candText, target.name, {
        skipPackageAndImport: operation === "incomingCalls",
        maxPerFile: 8,
      }).filter(
        (pos) =>
          !(
            canonicalDecl.range &&
            candFile.file_path === canonicalDecl.file_path &&
            pos.line + 1 === canonicalDecl.range.start.line &&
            Math.abs(pos.character + 1 - canonicalDecl.range.start.character) <= 2
          ),
      );
      if (rawPositions.length === 0) continue;

      if (!alreadyOpen) {
        connection.notify("textDocument/didOpen", {
          textDocument: { uri: candUri, languageId: "java", version: 1, text: candText },
        });
      }
      try {
        const verified: Array<{ line: number; character: number }> = [];
        for (const candPos of rawPositions) {
          if (checkedSites >= MAX_CANDIDATE_SITES) break;
          checkedSites++;
          const defs = await requestDefinitionsAt(connection, root, candUri, candPos, deadline);
          if (defs.some((d) => d.range && declLineKeys.has(`${d.file_path}:${d.range.start.line}`))) {
            verified.push(candPos);
          }
        }
        if (verified.length === 0) continue;
        if (operation === "incomingCalls") {
          const rawSymbols = await connection
            .request("textDocument/documentSymbol", { textDocument: { uri: candUri } }, deadline)
            .catch(() => null);
          const symbols = parseSymbolTree(rawSymbols);
          for (const hitPos of verified) {
            const caller = findInnermostEnclosingCallable(symbols, hitPos);
            const loc = caller
              ? await results.resolve(candUri, caller.selectionRange)
              : await results.resolve(candUri, {
                  start: hitPos,
                  end: { line: hitPos.line, character: hitPos.character + target.name.length },
                });
            if (loc) {
              results.add({
                ...loc,
                ...(caller?.name ? { name: caller.name } : {}),
                relation: "caller",
              });
            }
          }
        } else {
          for (const hitPos of verified) {
            const loc = await results.resolve(candUri, {
              start: hitPos,
              end: { line: hitPos.line, character: hitPos.character + target.name.length },
            });
            if (loc) {
              results.add(operation === "impact" ? { ...loc, relation: "reference" } : loc);
            }
          }
        }
      } finally {
        if (!alreadyOpen && !connection.failure) {
          connection.notify("textDocument/didClose", { textDocument: { uri: candUri } });
        }
      }
    }

    const recovered = results.finish(operation, offset);
    return (recovered.locations?.length ?? 0) > (primary.locations?.length ?? 0) || offset > 0
      ? recovered
      : primary;
  } catch (error) {
    deadline.throwIfAborted();
    if (connection.failure) throw error;
    return primary;
  }
}
