import { createHash } from "node:crypto";
import {
  lspBatchResultSchema,
  lspCapabilitiesSchema,
  lspResultSchema,
  resolveLspLineSymbolCharacter,
  type LspOperation,
  type LspResult,
  type ProjectNativeOperation,
} from "@lcode/shared";
import type { FileSystemPort, LspBatchItemOutcome, LspPort } from "@lcode/contracts";
import { projectPathApi } from "./project-routing-member.js";

const CURSOR_FREE_OPS = new Set<string>(["diagnostics", "documentSymbol", "workspaceSymbol"]);
const MAX_DISAMBIGUATION_BYTES = 4_000_000;

const lspError = (code: string, message: string) => Object.assign(new Error(message), { code });
const lspUnavailable = () => lspError("unavailable", "Target language service unavailable");
const lspInvalidPosition = (message: string) => lspError("invalid_position", message);
const lspSourceChanged = () => lspError("source_changed", "The source changed. Read it again.");

interface LegacySourceSnapshot {
  lines: string[];
  sourceHash: string;
}

function stripUnsolicitedSourceHash(result: LspResult, keepSourceHash: boolean): LspResult {
  if (keepSourceHash || result.sourceHash === undefined) return result;
  const { sourceHash: _ignored, ...rest } = result;
  return rest;
}

type NativeInvoke = (
  port: ProjectNativeOperation["port"],
  method: ProjectNativeOperation["method"],
  args: unknown[],
  signal?: AbortSignal,
) => Promise<unknown>;

export interface RoutedLspTarget {
  readonly lsp: LspPort;
  supportsLspBatch: boolean;
  supportsExplicitCharacter: boolean;
  probeLsp(signal: AbortSignal): Promise<boolean>;
}

/**
 * 构建跨项目/远端 LSP 路由目标：
 * - 仅在整条路由支持无坐标符号时请求该格式，探测兼容严格旧中继与目标；
 * - 对未宣告 supportsExplicitCharacter 的旧目标，在携带 symbolName 时先经同目标 readBinaryFile 严格消歧，
 *   消除 6.4.4/6.4.5 在行首第 0 列重复符号（如 foo.foo）时静默误选首个匹配的缺陷，无法可靠消歧时明确报 invalid_position。
 */
export function createRoutedLspTarget(params: {
  workspacePath: string;
  invoke: NativeInvoke;
  filesystem: FileSystemPort;
}): RoutedLspTarget {
  const { workspacePath, invoke, filesystem } = params;
  const pathApi = projectPathApi(workspacePath);
  let supportsPositionless = false;
  const acceptPositionless = { acceptPositionlessWorkspaceSymbol: true } as const;

  const resolveTargetPath = (filePath: string): string | undefined => {
    const abs = pathApi.isAbsolute(filePath)
      ? pathApi.normalize(filePath)
      : pathApi.resolve(workspacePath, filePath);
    const rel = pathApi.relative(workspacePath, abs);
    if (
      rel === "" ||
      (!pathApi.isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${pathApi.sep}`))
    ) {
      return abs;
    }
    return undefined;
  };

  /**
   * 单次有界二进制读取目标源文件并严格按 UTF-8（与 documents.ts 相同的 fatal + 去 BOM + /\\r\\n|\\r|\\n/ 切行）
   * 计算全文 sha256，供旧目标多条目共享同一原子快照，杜绝跨行撕裂读与 BOM/CR 列偏移。
   */
  const readLegacySnapshot = async (
    absPath: string,
    signal?: AbortSignal,
  ): Promise<LegacySourceSnapshot> => {
    let binaryRes: Awaited<ReturnType<FileSystemPort["readBinaryFile"]>>;
    try {
      binaryRes = await filesystem.readBinaryFile(
        { path: absPath, maxBytes: MAX_DISAMBIGUATION_BYTES },
        { signal },
      );
    } catch (error) {
      signal?.throwIfAborted();
      if (error && typeof error === "object" && "code" in error) {
        const code = String((error as { code?: unknown }).code ?? "");
        if (code === "too_large" || code === "document_too_large") {
          throw lspError("document_too_large", "Source exceeds the LSP document limit.");
        }
        if (
          code === "ENOENT" ||
          code === "EACCES" ||
          code === "EPERM" ||
          code === "EISDIR" ||
          code === "permission_denied"
        ) {
          throw lspError(
            "permission_denied",
            "LSP needs a readable source inside the selected workspace.",
          );
        }
        throw error;
      }
      throw lspInvalidPosition(
        "Unable to verify symbol_name on the legacy target; read the file and pass line and character without symbol_name.",
      );
    }
    signal?.throwIfAborted();
    if (!binaryRes || !(binaryRes.content instanceof Uint8Array)) {
      throw lspInvalidPosition(
        "Unable to verify symbol_name on the legacy target; read the file and pass line and character without symbol_name.",
      );
    }
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(binaryRes.content);
    } catch {
      throw lspError("invalid_document", "LSP requires UTF-8 source text.");
    }
    if (text.includes("\0")) {
      throw lspError("invalid_document", "LSP requires UTF-8 source text.");
    }
    return {
      lines: text.split(/\r\n|\r|\n/u),
      sourceHash: createHash("sha256").update(text).digest("hex"),
    };
  };

  const disambiguateLegacyItem = async (
    filePath: string,
    item: {
      operation: LspOperation;
      position: { line: number; character: number };
      explicitCharacter?: boolean;
      symbolName?: string;
    },
    getSnapshot: (absPath: string) => Promise<LegacySourceSnapshot>,
    signal?: AbortSignal,
  ): Promise<{ position: { line: number; character: number }; snapshotHash?: string }> => {
    if (!item.symbolName || CURSOR_FREE_OPS.has(item.operation)) {
      return { position: item.position };
    }
    // 显式列号也可能在预读后因文件变化而被旧端吸附到另一处，必须绑定同一摘要。
    const absPath = resolveTargetPath(filePath);
    if (!absPath)
      throw lspError("permission_denied", "LSP needs a source inside the selected workspace.");

    const snapshot = await getSnapshot(absPath);
    signal?.throwIfAborted();
    const lineText = snapshot.lines[item.position.line];
    if (lineText === undefined) {
      throw lspInvalidPosition(
        "Read the file and place the cursor on a symbol using UTF-16 coordinates.",
      );
    }

    const outcome = resolveLspLineSymbolCharacter(
      lineText,
      item.position.character,
      item.symbolName,
      item.explicitCharacter,
    );
    if (!outcome.ok) throw lspInvalidPosition(outcome.message);
    return {
      position: { line: item.position.line, character: outcome.character },
      snapshotHash: snapshot.sourceHash,
    };
  };

  const wireItem = (
    item: {
      operation: LspOperation;
      position: { line: number; character: number };
      explicitCharacter?: boolean;
      query?: string;
      symbolName?: string;
    },
    position = item.position,
  ) => ({
    operation: item.operation,
    position,
    ...(targetState.supportsExplicitCharacter && item.explicitCharacter !== undefined
      ? { explicitCharacter: item.explicitCharacter }
      : {}),
    ...(item.query ? { query: item.query } : {}),
    ...(item.symbolName ? { symbolName: item.symbolName } : {}),
  });

  const targetState: RoutedLspTarget = {
    supportsLspBatch: false,
    supportsExplicitCharacter: false,
    lsp: {
      async query(req, opts) {
        let snapshotPromise: Promise<LegacySourceSnapshot> | undefined;
        const getSnapshot = (absPath: string) =>
          (snapshotPromise ??= readLegacySnapshot(absPath, opts?.signal));
        const disambiguated = targetState.supportsExplicitCharacter
          ? { position: req.position, snapshotHash: undefined }
          : await disambiguateLegacyItem(req.filePath, req, getSnapshot, opts?.signal);
        const expectedSourceHash = disambiguated.snapshotHash;
        // 无版本的旧导航响应只能表达过滤，Rust/Java/C#/C/C++ 单查需要保留工作区不完整原因；
        // 旧目标本地消歧时也强制请求 sourceHash 以绑定同一源码快照。
        const revisionedByCallerOrLang =
          Boolean(req.includeSourceHash) ||
          /\.(?:rs|java|cs|c|h|cc|cpp|cxx|hh|hpp|hxx|m|mm|cu|cuh)$/iu.test(req.filePath);
        const needWireHash = revisionedByCallerOrLang || expectedSourceHash !== undefined;
        const payload = {
          ...wireItem(req, disambiguated.position),
          ...(supportsPositionless && req.operation === "workspaceSymbol"
            ? acceptPositionless
            : {}),
          filePath: req.filePath,
          ...(needWireHash ? { includeSourceHash: true as const } : {}),
        };
        const value = await invoke("lsp", "query", [payload], opts?.signal);
        opts?.signal?.throwIfAborted();
        const parsed = lspResultSchema.safeParse(value);
        if (!parsed.success) throw lspUnavailable();
        if (expectedSourceHash !== undefined && parsed.data.sourceHash !== expectedSourceHash) {
          throw lspSourceChanged();
        }
        return stripUnsolicitedSourceHash(parsed.data, revisionedByCallerOrLang);
      },
      async queryBatch({ filePath, includeSourceHash, items }, opts) {
        let snapshotPromise: Promise<LegacySourceSnapshot> | undefined;
        let expectedSourceHash: string | undefined;
        const getSnapshot = async (absPath: string) => {
          const snap = await (snapshotPromise ??= readLegacySnapshot(absPath, opts?.signal));
          expectedSourceHash = snap.sourceHash;
          return snap;
        };
        const outcomes = Array.from<LspBatchItemOutcome | undefined>({ length: items.length });
        const wireItems: Array<ReturnType<typeof wireItem>> = [];
        const wireToOriginalIndex: number[] = [];

        for (let index = 0; index < items.length; index++) {
          const item = items[index]!;
          if (targetState.supportsExplicitCharacter) {
            wireItems.push(wireItem(item));
            wireToOriginalIndex.push(index);
            continue;
          }
          try {
            const { position } = await disambiguateLegacyItem(
              filePath,
              item,
              getSnapshot,
              opts?.signal,
            );
            wireItems.push(wireItem(item, position));
            wireToOriginalIndex.push(index);
          } catch (error) {
            opts?.signal?.throwIfAborted();
            if (index === 0) throw error;
            if (
              error &&
              typeof error === "object" &&
              (error as { code?: unknown }).code === "invalid_position"
            ) {
              outcomes[index] = { ok: false, code: "invalid_position" };
              continue;
            }
            throw error;
          }
        }

        if (wireItems.length > 0) {
          const needWireHash = Boolean(includeSourceHash) || expectedSourceHash !== undefined;
          const payload = {
            filePath,
            ...(needWireHash ? { includeSourceHash: true as const } : {}),
            items: wireItems,
            ...(supportsPositionless &&
            wireItems.some((item) => item.operation === "workspaceSymbol")
              ? acceptPositionless
              : {}),
          };
          const value = await invoke("lsp", "queryBatch", [payload], opts?.signal);
          opts?.signal?.throwIfAborted();
          const parsed = lspBatchResultSchema.safeParse(value);
          if (!parsed.success) throw lspUnavailable();
          if (parsed.data.length !== wireItems.length) throw lspUnavailable();
          for (let i = 0; i < parsed.data.length; i++) {
            const itemOutcome = parsed.data[i]!;
            if (itemOutcome.ok) {
              if (
                expectedSourceHash !== undefined &&
                itemOutcome.result.sourceHash !== expectedSourceHash
              ) {
                throw lspSourceChanged();
              }
              outcomes[wireToOriginalIndex[i]!] = {
                ok: true,
                result: stripUnsolicitedSourceHash(itemOutcome.result, Boolean(includeSourceHash)),
              };
            } else {
              outcomes[wireToOriginalIndex[i]!] = itemOutcome;
            }
          }
        }
        return outcomes as LspBatchItemOutcome[];
      },
    },
    async probeLsp(signal) {
      // 同一路由可跨轮复用，但目标设备的授权可在轮次间撤销。
      // 严格中继可能只接受基础协商。仅回退只读探测，绝不重发实际查询。
      const negotiate = { negotiate: true };
      const extended = [{ ...negotiate, ...acceptPositionless }];
      for (const args of [extended, [negotiate], []]) {
        signal.throwIfAborted();
        let rawCaps: unknown;
        try {
          rawCaps = await invoke("lsp", "capabilities", args, signal);
        } catch (error) {
          signal.throwIfAborted();
          if (!args.length) throw error;
          continue;
        }
        signal.throwIfAborted();
        const result = lspCapabilitiesSchema.parse(rawCaps);
        supportsPositionless =
          args === extended && result.supportsPositionlessWorkspaceSymbol === true;
        targetState.supportsLspBatch = result.supportsBatch === true;
        targetState.supportsExplicitCharacter = result.supportsExplicitCharacter === true;
        return result.extensions.length > 0;
      }
      throw lspUnavailable();
    },
  };

  return targetState;
}
