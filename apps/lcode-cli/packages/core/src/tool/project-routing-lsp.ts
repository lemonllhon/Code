import { requireAgentQueries } from "./agent-query-capabilities.js";
import { createHash } from "node:crypto";
import {
  lspBatchResultSchema,
  lspCapabilitiesSchema,
  resolveLspLineSymbolCharacter,
  type LspResult,
  type ProjectNativeOperation,
} from "@lcode/shared";
import type {
  FileSystemPort,
  LspBatchItemOutcome,
  LspBatchQueryItem,
  LspPort,
} from "@lcode/contracts";
import {
  createRoutedScanLeaseController,
  stripUnsolicitedSourceHash,
} from "./project-routing-lsp-lease.js";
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

interface LegacyCursor {
  position: LspBatchQueryItem["position"];
  snapshotHash?: string;
}

export type NativeInvoke = (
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
 * - 对未协商确认列标志的路由，在携带 symbolName 时先经同目标 readBinaryFile 严格消歧，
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
    item: LspBatchQueryItem,
    getSnapshot: (absPath: string) => Promise<LegacySourceSnapshot>,
    signal?: AbortSignal,
  ): Promise<LegacyCursor> => {
    if (!item.symbolName || CURSOR_FREE_OPS.has(item.operation)) {
      return { position: item.position };
    }
    // 即使列号显式给出，预读后改盘也可能让该坐标指向别处，必须绑定同一摘要。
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
      // 与目标端一致：缺标志的零列无法证明调用方明确选中了首列。
      item.explicitCharacter ?? item.position.character > 0,
    );
    if (!outcome.ok) throw lspInvalidPosition(outcome.message);
    return {
      position: { line: item.position.line, character: outcome.character },
      snapshotHash: snapshot.sourceHash,
    };
  };

  const wireItem = (item: LspBatchQueryItem, legacy?: LegacyCursor, forwardOffset = false) => ({
    operation: item.operation,
    position: legacy?.position ?? item.position,
    ...(!legacy && item.explicitCharacter !== undefined
      ? { explicitCharacter: item.explicitCharacter }
      : {}),
    ...(item.query ? { query: item.query } : {}),
    // 本地已按快照消歧，保留符号名会让新目标把无标志的首列当成未传列，再次拒绝 foo.foo。
    ...(item.symbolName && legacy?.snapshotHash === undefined
      ? { symbolName: item.symbolName }
      : {}),
    ...(forwardOffset && item.offset ? { offset: item.offset } : {}),
  });

  let probeGeneration = 0;
  let supportsOffset: boolean | undefined;
  const scanLeaseController = createRoutedScanLeaseController(invoke);
  const ensureOffsetCapability = async (signal?: AbortSignal): Promise<boolean> => {
    if (!targetState.supportsExplicitCharacter) return false;
    if (supportsOffset !== undefined) return supportsOffset;
    const generation = probeGeneration;
    try {
      const raw = await invoke(
        "lsp",
        "capabilities",
        [{ negotiate: true, acceptOffset: true }],
        signal,
      );
      signal?.throwIfAborted();
      if (generation !== probeGeneration) return false;
      supportsOffset = lspCapabilitiesSchema.parse(raw).supportsOffset === true;
    } catch {
      signal?.throwIfAborted();
      if (generation !== probeGeneration) return false;
      supportsOffset = false;
    }
    return supportsOffset;
  };

  const applyLocalOffsetFallback = (res: LspResult, offset?: number): LspResult => {
    if (!offset || offset <= 0) return res;
    // 旧端可能省略 reasons，分页不能将未覆盖的结果提升为完整证据。
    const rows = res.diagnostics ?? res.locations;
    if (!rows) return res;
    const status = res.status === "partial" ? "partial" : rows.length > offset ? "ok" : "empty";
    return res.diagnostics
      ? { ...res, status, diagnostics: res.diagnostics.slice(offset) }
      : { ...res, status, locations: res.locations!.slice(offset) };
  };

  const targetState: RoutedLspTarget = {
    supportsLspBatch: false,
    supportsExplicitCharacter: false,
    lsp: {
      async query(req, opts) {
        await requireAgentQueries(invoke, req.operation, opts?.signal, req.query);
        let snapshotPromise: Promise<LegacySourceSnapshot> | undefined;
        const getSnapshot = (absPath: string) =>
          (snapshotPromise ??= readLegacySnapshot(absPath, opts?.signal));
        const acceptSymbols = supportsPositionless && req.operation === "workspaceSymbol";
        const legacy = targetState.supportsExplicitCharacter
          ? undefined
          : await disambiguateLegacyItem(req.filePath, req, getSnapshot, opts?.signal);
        const expectedSourceHash = legacy?.snapshotHash;
        // 无版本的旧导航响应只能表达过滤，Rust/Java/C#/C/C++ 单查需要保留工作区不完整原因；
        // 旧目标本地消歧时也强制请求 sourceHash 以绑定同一源码快照。
        const revisionedByCallerOrLang =
          Boolean(req.includeSourceHash) ||
          /\.(?:rs|java|cs|c|h|cc|cpp|cxx|hh|hpp|hxx|m|mm|cu|cuh)$/iu.test(req.filePath);
        const needWireHash = revisionedByCallerOrLang || expectedSourceHash !== undefined;
        const forwardOffset = req.offset ? await ensureOffsetCapability(opts?.signal) : false;
        const scanLeaseId = await scanLeaseController.prepareScanLeaseId(opts);
        const payload = {
          ...wireItem(req, legacy, forwardOffset),
          ...(acceptSymbols ? acceptPositionless : {}),
          filePath: req.filePath,
          ...(needWireHash ? { includeSourceHash: true as const } : {}),
          ...(scanLeaseId ? { scanLeaseId } : {}),
        };
        const value = await invoke("lsp", "query", [payload], opts?.signal);
        opts?.signal?.throwIfAborted();
        const result = scanLeaseController.unwrapQueryResponse({
          value,
          scanLeaseId,
          expectedSourceHash,
          opts,
        });
        const stripped = stripUnsolicitedSourceHash(result, revisionedByCallerOrLang);
        return forwardOffset ? stripped : applyLocalOffsetFallback(stripped, req.offset);
      },
      async queryBatch({ filePath, includeSourceHash, items }, opts) {
        let snapshotPromise: Promise<LegacySourceSnapshot> | undefined;
        let expectedSourceHash: string | undefined;
        const getSnapshot = async (absPath: string) => {
          const snap = await (snapshotPromise ??= readLegacySnapshot(absPath, opts?.signal));
          expectedSourceHash = snap.sourceHash;
          return snap;
        };
        // 预读期间同一路由可能再次探测，整批必须使用同一份协商结果。
        const { supportsExplicitCharacter } = targetState;
        const acceptSymbols =
          supportsPositionless && items.some((item) => item.operation === "workspaceSymbol");
        const outcomes = Array.from<LspBatchItemOutcome | undefined>({ length: items.length });
        const wireItems: Array<ReturnType<typeof wireItem>> = [];
        const wireToOriginalIndex: number[] = [];

        const anyOffset = items.some((item) => Boolean(item.offset));
        const forwardOffset = anyOffset ? await ensureOffsetCapability(opts?.signal) : false;
        for (let index = 0; index < items.length; index++) {
          const item = items[index]!;
          if (supportsExplicitCharacter) {
            wireItems.push(wireItem(item, undefined, forwardOffset));
            wireToOriginalIndex.push(index);
            continue;
          }
          try {
            const legacy = await disambiguateLegacyItem(filePath, item, getSnapshot, opts?.signal);
            wireItems.push(wireItem(item, legacy, forwardOffset));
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
            ...(acceptSymbols ? acceptPositionless : {}),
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
              const origIdx = wireToOriginalIndex[i]!;
              const stripped = stripUnsolicitedSourceHash(
                itemOutcome.result,
                Boolean(includeSourceHash),
              );
              outcomes[origIdx] = {
                ok: true,
                result: forwardOffset
                  ? stripped
                  : applyLocalOffsetFallback(stripped, items[origIdx]?.offset),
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
      signal.throwIfAborted();
      // 重连或撤权后不能沿用前次协商，迟到响应也不能重新启用旧端能力。
      const generation = ++probeGeneration;
      scanLeaseController.reset(generation);
      targetState.supportsLspBatch = false;
      targetState.supportsExplicitCharacter = false;
      supportsPositionless = false;
      supportsOffset = undefined;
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
          if (generation !== probeGeneration) return false;
          if (!args.length) throw error;
          continue;
        }
        signal.throwIfAborted();
        if (generation !== probeGeneration) return false;
        const result = lspCapabilitiesSchema.parse(rawCaps);
        if (!result.extensions.length) return false;
        supportsPositionless =
          args === extended && result.supportsPositionlessWorkspaceSymbol === true;
        supportsOffset = undefined;
        targetState.supportsLspBatch = result.supportsBatch === true;
        // 6.4.6 无参也宣告列标志，但 6.4.4 中继会拒绝该字段。只有带参协商通过才能证明整条路由支持。
        targetState.supportsExplicitCharacter =
          args.length > 0 && result.supportsExplicitCharacter === true;
        return true;
      }
      throw lspUnavailable();
    },
  };

  return targetState;
}
