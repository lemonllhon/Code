import {
  lspBatchResultSchema,
  lspCapabilitiesSchema,
  lspResultSchema,
  resolveLspLineSymbolCharacter,
  type LspOperation,
  type ProjectNativeOperation,
} from "@lcode/shared";
import type { FileSystemPort, LspBatchItemOutcome, LspPort } from "@lcode/contracts";
import { projectPathApi } from "./project-routing-member.js";

const CURSOR_FREE_OPS = new Set<string>(["diagnostics", "documentSymbol", "workspaceSymbol"]);
const MAX_DISAMBIGUATION_BYTES = 4_000_000;

const lspUnavailable = () =>
  Object.assign(new Error("Target language service unavailable"), { code: "unavailable" });

const lspInvalidPosition = (message: string) =>
  Object.assign(new Error(message), { code: "invalid_position" });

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
 * - 优先发送 capabilities([{ negotiate: true }]) 协商扩展能力，遇旧版（6.4.4/6.4.5）空参校验拒绝时自动回退 capabilities([])；
 * - 对未宣告 supportsExplicitCharacter 的旧目标，在携带 symbolName 时先经同目标 readTextFileRange 单行严格消歧，
 *   消除 6.4.4/6.4.5 在行首第 0 列重复符号（如 foo.foo）时静默误选首个匹配的缺陷，无法可靠消歧时明确报 invalid_position。
 */
export function createRoutedLspTarget(params: {
  workspacePath: string;
  invoke: NativeInvoke;
  filesystem: FileSystemPort;
}): RoutedLspTarget {
  const { workspacePath, invoke, filesystem } = params;
  const pathApi = projectPathApi(workspacePath);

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

  const disambiguateLegacyItem = async (
    filePath: string,
    item: {
      operation: LspOperation;
      position: { line: number; character: number };
      explicitCharacter?: boolean;
      symbolName?: string;
    },
    lineCache: Map<number, string>,
    signal?: AbortSignal,
  ): Promise<{ line: number; character: number }> => {
    if (!item.symbolName || CURSOR_FREE_OPS.has(item.operation)) return item.position;
    // 若显式传入了 1-based > 1（0-based > 0）的列号，6.4.4 / 6.4.5 的 resolveCursorPosition 已与 6.4.6 完全一致。
    if (item.explicitCharacter === true && item.position.character > 0) return item.position;
    const absPath = resolveTargetPath(filePath);
    if (!absPath) return item.position;

    let lineText = lineCache.get(item.position.line);
    if (lineText === undefined) {
      let rangeRes: Awaited<ReturnType<FileSystemPort["readTextFileRange"]>>;
      try {
        rangeRes = await filesystem.readTextFileRange(
          {
            path: absPath,
            offsetLine: item.position.line,
            limitLines: 1,
            maxBytes: MAX_DISAMBIGUATION_BYTES,
          },
          { signal },
        );
      } catch (error) {
        signal?.throwIfAborted();
        if (error && typeof error === "object" && "code" in error) throw error;
        throw lspInvalidPosition(
          "Unable to verify symbol_name disambiguation on legacy target; pass explicit 1-based character.",
        );
      }
      signal?.throwIfAborted();
      if (
        !rangeRes ||
        typeof rangeRes.content !== "string" ||
        typeof rangeRes.lineCount !== "number"
      ) {
        throw lspInvalidPosition(
          "Unable to verify symbol_name disambiguation on legacy target; pass explicit 1-based character.",
        );
      }
      if (rangeRes.lineCount < 1 || rangeRes.startLine !== item.position.line + 1) {
        throw lspInvalidPosition(
          "Read the file and place the cursor on a symbol using UTF-16 coordinates.",
        );
      }
      lineText = rangeRes.content.replace(/\r?\n$/u, "");
      lineCache.set(item.position.line, lineText);
    }

    const outcome = resolveLspLineSymbolCharacter(
      lineText,
      item.position.character,
      item.symbolName,
      item.explicitCharacter,
    );
    if (!outcome.ok) throw lspInvalidPosition(outcome.message);
    return { line: item.position.line, character: outcome.character };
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
        const position = targetState.supportsExplicitCharacter
          ? req.position
          : await disambiguateLegacyItem(req.filePath, req, new Map(), opts?.signal);
        // 无版本的旧导航响应只能表达过滤，Rust/Java/C#/C/C++ 单查需要保留工作区不完整原因。
        const revisioned =
          req.includeSourceHash ||
          /\.(?:rs|java|cs|c|h|cc|cpp|cxx|hh|hpp|hxx|m|mm|cu|cuh)$/iu.test(req.filePath);
        const payload = {
          ...wireItem(req, position),
          filePath: req.filePath,
          ...(revisioned ? { includeSourceHash: true as const } : {}),
        };
        const value = await invoke("lsp", "query", [payload], opts?.signal);
        opts?.signal?.throwIfAborted();
        const parsed = lspResultSchema.safeParse(value);
        if (!parsed.success) throw lspUnavailable();
        return parsed.data;
      },
      async queryBatch({ filePath, includeSourceHash, items }, opts) {
        const lineCache = new Map<number, string>();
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
            const position = await disambiguateLegacyItem(filePath, item, lineCache, opts?.signal);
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
          const payload = {
            filePath,
            ...(includeSourceHash ? { includeSourceHash: true as const } : {}),
            items: wireItems,
          };
          const value = await invoke("lsp", "queryBatch", [payload], opts?.signal);
          opts?.signal?.throwIfAborted();
          const parsed = lspBatchResultSchema.safeParse(value);
          if (!parsed.success) throw lspUnavailable();
          if (wireItems.length === items.length) return parsed.data;
          if (parsed.data.length !== wireItems.length) throw lspUnavailable();
          for (let i = 0; i < parsed.data.length; i++) {
            outcomes[wireToOriginalIndex[i]!] = parsed.data[i]!;
          }
        }
        return outcomes as LspBatchItemOutcome[];
      },
    },
    async probeLsp(signal) {
      // 同一路由可跨轮复用，但目标设备的授权可在轮次间撤销。
      let rawCaps: unknown;
      try {
        rawCaps = await invoke("lsp", "capabilities", [{ negotiate: true }], signal);
      } catch (negotiateError) {
        void negotiateError;
        signal.throwIfAborted();
        rawCaps = await invoke("lsp", "capabilities", [], signal);
      }
      const result = lspCapabilitiesSchema.parse(rawCaps);
      targetState.supportsLspBatch = result.supportsBatch === true;
      targetState.supportsExplicitCharacter = result.supportsExplicitCharacter === true;
      return result.extensions.length > 0;
    },
  };

  return targetState;
}
