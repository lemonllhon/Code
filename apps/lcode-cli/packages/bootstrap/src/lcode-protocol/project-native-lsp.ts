import type { UserLspManager } from "@lcode/adapters/lsp";
import type { LspBatchQueryItem } from "@lcode/contracts";
import {
  encodeProjectNativeValue,
  lspBatchQuerySchema,
  lspBatchResultSchema,
  lspCapabilitiesRequestSchema,
  lspCapabilitiesSchema,
  lspQuerySchema,
  lspResultSchema,
  type LCodeWorkspaceRef,
  type LspResult,
  type ProjectNativeResult,
} from "@lcode/shared";

function normalizeLegacyColumn<T extends LspBatchQueryItem>(item: T) {
  // 6.4.6 无参探测后会省略列标志，未传列和显式首列都编码为 0。
  // 仅在无法区分时按未传列消歧，避免 foo.foo 误选首项，同时保留唯一匹配。
  return item.symbolName && item.position.character === 0 && item.explicitCharacter === undefined
    ? { ...item, explicitCharacter: false }
    : item;
}

// 6.4.4 对所有位置强制要求 range。只投影本次调用能消费的条目，不能编造跳转坐标；
// 该对象是 schema 解析出的副本，不能修改管理器原有结果或缓存探测者身份。
function projectWorkspaceSymbols(result: LspResult, acceptsPositionless?: boolean) {
  if (acceptsPositionless || result.operation !== "workspaceSymbol" || !result.locations) return;
  const located = result.locations.filter((location) => location.range !== undefined);
  const removed = result.locations.length - located.length;
  if (!removed) return;
  result.locations = located;
  result.status = "partial";
  result.truncated = true;
  result.omitted += removed;
  result.reasons = [...new Set([...(result.reasons ?? []), "scope_filtered" as const])];
}

/**
 * 处理跨项目原生路由的 LSP 端口请求：
 * - capabilities 宣告可用扩展名与 supportsBatch（供源端透明启用单次 didOpen 批量路由）
 * - query 保持与 v1 导航调用端的兼容降级
 * - queryBatch 将同文件批查直接转交目标 LspManager.queryBatch
 */
export async function handleProjectNativeLspCall(params: {
  method: string;
  payload: unknown;
  workspace: LCodeWorkspaceRef;
  manager: UserLspManager | undefined;
  signal: AbortSignal;
}): Promise<ProjectNativeResult> {
  const { method, payload, workspace, manager, signal } = params;
  if (method === "capabilities") {
    // 同一 owner 的首个探测可能发生在启用前，不能把当时的空结果当作永久授权快照。
    await manager?.refresh?.();
    signal.throwIfAborted();
    // 根因：6.4.4 / 6.4.5 客户端对 capabilities 响应执行 z.strictObject 严格校验，无条件附加新键会导致旧客户端探测失败并隐藏 LSP。
    // 修复依据：默认无参 capabilities([]) 仅返回严格 v1 三字段；仅当新客户端传入 { negotiate: true } 协商标记时返回扩展能力。
    const request = payload === undefined ? undefined : lspCapabilitiesRequestSchema.parse(payload);
    return encodeProjectNativeValue(
      lspCapabilitiesSchema.parse({
        version: 1,
        extensions: manager?.extensionsFor(workspace.workspacePath) ?? [],
        supportsBatch: Boolean(manager?.queryBatch),
        ...(request?.negotiate ? { supportsExplicitCharacter: true } : {}),
        ...(request?.acceptPositionlessWorkspaceSymbol
          ? { supportsPositionlessWorkspaceSymbol: true }
          : {}),
        ...(request?.acceptTailwind ? { supportsTailwind: true } : {}),
        ...(request?.acceptAgentQueries ? { supportsAgentQueries: true } : {}),
        ...(request?.acceptOffset ? { supportsOffset: true } : {}),
      }),
    );
  }
  if (!manager) {
    throw Object.assign(new Error("LSP unavailable on target"), { code: "unavailable" });
  }
  if (method === "queryBatch") {
    if (!manager.queryBatch) {
      throw Object.assign(new Error("LSP batch unavailable on target"), {
        code: "unsupported_operation",
      });
    }
    const { acceptPositionlessWorkspaceSymbol, ...batchQuery } = lspBatchQuerySchema.parse(payload);
    const outcomes = await manager.queryBatch(
      {
        ...batchQuery,
        items: batchQuery.items.map(normalizeLegacyColumn),
        workspaceRoot: workspace.workspacePath,
        workspaceIdentity: workspace.workspaceIdentity,
        remoteSessionId: workspace.remoteSessionId,
      },
      { signal },
    );
    signal.throwIfAborted();
    const response = lspBatchResultSchema.parse(outcomes);
    for (const item of response) {
      if (item.ok) projectWorkspaceSymbols(item.result, acceptPositionlessWorkspaceSymbol);
    }
    return encodeProjectNativeValue(response);
  }
  const { acceptPositionlessWorkspaceSymbol, ...query } = normalizeLegacyColumn(
    lspQuerySchema.parse(payload),
  );
  const result = await manager.query(
    {
      ...query,
      workspaceRoot: workspace.workspacePath,
      workspaceIdentity: workspace.workspaceIdentity,
      remoteSessionId: workspace.remoteSessionId,
    },
    { signal },
  );
  signal.throwIfAborted();
  const response = lspResultSchema.parse(result);
  projectWorkspaceSymbols(response, acceptPositionlessWorkspaceSymbol);
  // v1 的四个导航操作严格校验字段和原因枚举，只有新调用方才请求文档摘要。
  if (
    !query.includeSourceHash &&
    ["hover", "findReferences", "goToDefinition", "goToImplementation"].includes(query.operation)
  ) {
    delete response.sourceHash;
    if (response.reasons) {
      response.reasons = [
        ...new Set(
          response.reasons.map((reason) => {
            if (reason === "request_limit") return "location_limit";
            if (reason === "rust_workspace_incomplete" || reason === "workspace_incomplete")
              return "scope_filtered";
            return reason;
          }),
        ),
      ];
    }
  }
  return encodeProjectNativeValue(response);
}
