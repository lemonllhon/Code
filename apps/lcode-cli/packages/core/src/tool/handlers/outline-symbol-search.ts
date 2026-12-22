import {
  CoreErrorType,
  OUTLINE_TOOL_NAME,
  createCoreError,
  type OutlineInput,
  type OutlineOutput,
  type OutlineSymbolItem,
} from "@lcode/contracts";
import { projectPathApi } from "../project-routing.js";
import type { ToolExecutionContext } from "../types.js";
import { rethrowSearchTargetError } from "./file-target-recovery.js";
import { extractOutlineFromText } from "./outline-extractor.js";
import { readPreparedOutline } from "./outline-preparation.js";
import { attachToolExecutionTelemetry } from "./tool-perf.js";

const DEFAULT_FALLBACK_GLOB =
  "**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs,rs,py,pyi,go,java,kt,c,h,cc,cpp,hpp,cs,md,mdx}";
const MAX_FALLBACK_FILES = 200;

function toDisplayPath(filePath: string, workingDirectory: string): string {
  const { relative, isAbsolute, sep } = projectPathApi(workingDirectory);
  const rel = relative(workingDirectory, filePath);
  if (rel && !rel.startsWith("..") && !isAbsolute(rel)) {
    return rel.split(sep).join("/");
  }
  return filePath;
}

function symbolKindMatches(actual: string, wantedLower: string): boolean {
  const actualLow = actual.toLowerCase();
  if (actualLow === wantedLower) return true;
  if (wantedLower === "fn" || wantedLower === "func" || wantedLower === "function") {
    return actualLow === "function" || actualLow === "async_function" || actualLow === "const_fn";
  }
  if (wantedLower === "heading" || wantedLower === "header") {
    return actualLow.startsWith("h") && actualLow.length === 2;
  }
  return actualLow.includes(wantedLower);
}

function scoreSymbolMatch(symName: string, queryExact: string, queryLower: string): number | null {
  const sepIdx = Math.max(symName.lastIndexOf("::"), symName.lastIndexOf("."));
  const unqualified =
    sepIdx >= 0 ? symName.slice(symName[sepIdx] === ":" ? sepIdx + 2 : sepIdx + 1) : symName;
  if (symName === queryExact || unqualified === queryExact) return 0;
  const symLow = symName.toLowerCase();
  const unqLow = unqualified.toLowerCase();
  if (symLow === queryLower || unqLow === queryLower) return 1;
  if (unqLow.startsWith(queryLower) || symLow.startsWith(queryLower)) return 2;
  if (unqLow.includes(`_${queryLower}`) || symName.includes(queryExact)) return 3;
  if (symLow.includes(queryLower)) return 4;
  return null;
}

export async function executeOutlineSymbolSearch(
  targetPath: string,
  parsed: OutlineInput,
  maxSymbols: number,
  context: ToolExecutionContext,
): Promise<OutlineOutput> {
  const queryTrimmed = parsed.query?.trim() || undefined;
  const kindTrimmed = parsed.kind?.trim() || undefined;

  if (context.executionPort?.searchSymbols) {
    try {
      const native = await context.executionPort.searchSymbols(
        {
          path: targetPath,
          query: queryTrimmed,
          kind: kindTrimmed,
          glob: parsed.glob,
          allowOutsideWorkspace: true,
          maxSymbols,
        },
        { signal: context.abortSignal },
      );
      if (native) {
        if (native.errorCode) {
          if (native.errorCode === "cancelled") {
            throw createCoreError(CoreErrorType.ToolCancelled, "Outline was cancelled", {
              context: { toolCallId: context.toolCallId, toolName: OUTLINE_TOOL_NAME },
              recoverable: true,
            });
          }
          throw createCoreError(
            CoreErrorType.ToolExecutionFailed,
            native.errorCode === "not_found"
              ? `Outline search target does not exist: ${targetPath}`
              : (native.errorMessage ?? `Outline symbol search failed (${native.errorCode})`),
            {
              context: { toolCallId: context.toolCallId, toolName: OUTLINE_TOOL_NAME },
              recoverable: true,
            },
          );
        }
        const symbols: OutlineSymbolItem[] = native.symbols.map((sym) => ({
          filePath: toDisplayPath(sym.filePath, context.workingDirectory),
          kind: sym.kind,
          name: sym.name,
          signature: sym.signature,
          startLine: sym.startLine,
          endLine: sym.endLine,
        }));
        return attachToolExecutionTelemetry(
          {
            filePath: targetPath,
            language: "workspace",
            totalLines: 0,
            scannedFiles: native.scannedFiles,
            ...(queryTrimmed ? { query: queryTrimmed } : {}),
            symbolCount: symbols.length,
            truncated: native.truncated,
            symbols,
          },
          { backend: "execd-vfs" },
        );
      }
    } catch (err) {
      if (err && typeof err === "object" && "type" in err) throw err;
      // Remote proxy or unsupported ExecutionPort -> seamlessly fall back to FileSystemPort.
    }
  }

  const fsPort = context.fileSystemPort;
  if (!fsPort) {
    throw createCoreError(
      CoreErrorType.ConfigurationError,
      "FileSystemPort is not configured for Outline tool",
      {
        context: { toolCallId: context.toolCallId, toolName: OUTLINE_TOOL_NAME },
        recoverable: false,
      },
    );
  }

  const statInfo = await fsPort
    .stat({ path: targetPath })
    .catch((err: unknown) => rethrowSearchTargetError(err, OUTLINE_TOOL_NAME, targetPath));

  let candidateFiles: string[] = [];
  let searchTruncated = false;
  if (statInfo.kind === "file") {
    candidateFiles = [targetPath];
  } else {
    const found = await fsPort.searchFiles(
      {
        path: targetPath,
        pattern: parsed.glob ?? DEFAULT_FALLBACK_GLOB,
        maxResults: MAX_FALLBACK_FILES,
      },
      { signal: context.abortSignal },
    );
    candidateFiles = found.files;
    searchTruncated = found.truncated;
  }

  const queryLower = queryTrimmed?.toLowerCase();
  const kindLower = kindTrimmed?.toLowerCase();
  const ranked: Array<{ score: number; item: OutlineSymbolItem }> = [];
  let scannedFiles = 0;

  for (const candidate of candidateFiles) {
    context.abortSignal?.throwIfAborted();
    try {
      const readRes = await fsPort.readTextFile({ path: candidate, maxBytes: 2 * 1024 * 1024 });
      const extracted =
        readPreparedOutline(context.readFileState, candidate, readRes.content, 2_000) ??
        extractOutlineFromText(readRes.content, candidate, 2_000);
      scannedFiles += 1;
      const disp = toDisplayPath(candidate, context.workingDirectory);
      for (const sym of extracted.symbols) {
        if (kindLower && !symbolKindMatches(sym.kind, kindLower)) continue;
        let score = 0;
        if (queryTrimmed && queryLower) {
          const s = scoreSymbolMatch(sym.name, queryTrimmed, queryLower);
          if (s === null) continue;
          score = s;
        }
        ranked.push({
          score,
          item: {
            filePath: disp,
            kind: sym.kind,
            name: sym.name,
            signature: sym.signature,
            startLine: sym.startLine,
            endLine: sym.endLine,
          },
        });
      }
    } catch {
      // Skip unreadable/binary candidates during directory scan.
    }
  }

  if (queryTrimmed) {
    ranked.sort(
      (a, b) =>
        a.score - b.score ||
        (a.item.filePath ?? "").localeCompare(b.item.filePath ?? "") ||
        a.item.startLine - b.item.startLine,
    );
  }

  const truncated = searchTruncated || ranked.length > maxSymbols;
  const symbols = ranked.slice(0, maxSymbols).map((r) => r.item);
  return attachToolExecutionTelemetry(
    {
      filePath: targetPath,
      language: statInfo.kind === "file" ? "file" : "workspace",
      totalLines: 0,
      scannedFiles,
      ...(queryTrimmed ? { query: queryTrimmed } : {}),
      symbolCount: symbols.length,
      truncated,
      symbols,
    },
    { backend: "ts-fallback" },
  );
}
