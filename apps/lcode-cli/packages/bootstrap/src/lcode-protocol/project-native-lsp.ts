import type { UserLspManager } from "@lcode/adapters/lsp";
import type { LspBatchQueryItem, LspDeliveryLease, LspQueryExecutionMeta } from "@lcode/contracts";
import {
  encodeProjectNativeValue,
  lspBatchQuerySchema,
  lspBatchResultSchema,
  lspCapabilitiesRequestSchema,
  lspCapabilitiesSchema,
  lspDeliveryEnvelopeSchema,
  lspQuerySchema,
  lspResultSchema,
  lspScanLeaseRequestSchema,
  type LCodeWorkspaceRef,
  type LspResult,
  type ProjectNativeResult,
} from "@lcode/shared";

const MAX_RETAINED_SCAN_LEASES = 512;
const SCAN_LEASE_TTL_MS = 5 * 60_000;

export class ProjectNativeLspScanLeaseStore {
  private readonly entries = new Map<
    string,
    { lease: LspDeliveryLease; timer: ReturnType<typeof setTimeout> }
  >();

  retain(id: string, lease: LspDeliveryLease): void {
    this.release([id]);
    while (this.entries.size >= MAX_RETAINED_SCAN_LEASES) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.release([oldest]);
    }
    const timer = setTimeout(() => this.release([id]), SCAN_LEASE_TTL_MS);
    timer.unref?.();
    this.entries.set(id, { lease, timer });
  }

  async verify(ids: readonly string[], signal: AbortSignal): Promise<void> {
    const leases: LspDeliveryLease[] = [];
    for (const id of ids) {
      const entry = this.entries.get(id);
      if (!entry) {
        throw Object.assign(new Error("The source changed. Read it again."), {
          code: "source_changed",
        });
      }
      leases.push(entry.lease);
    }
    const assertCurrent = () => {
      signal.throwIfAborted();
      for (const lease of leases) {
        if (!lease.isCurrent()) {
          throw Object.assign(new Error("The source changed. Read it again."), {
            code: "source_changed",
          });
        }
      }
    };
    assertCurrent();
    for (const lease of leases) {
      assertCurrent();
      await lease.verifySource();
    }
    if (leases.length > 1) {
      assertCurrent();
      await Promise.all(leases.map((lease) => lease.verifySource()));
    }
    assertCurrent();
  }

  release(ids: readonly string[]): void {
    for (const id of ids) {
      const entry = this.entries.get(id);
      if (!entry) continue;
      clearTimeout(entry.timer);
      this.entries.delete(id);
      entry.lease.release();
    }
  }

  releaseAll(): void {
    this.release([...this.entries.keys()]);
  }
}

const managerFallbackStores = new WeakMap<UserLspManager, ProjectNativeLspScanLeaseStore>();

function getLeaseStore(
  manager: UserLspManager,
  explicit?: ProjectNativeLspScanLeaseStore,
): ProjectNativeLspScanLeaseStore {
  if (explicit) return explicit;
  let store = managerFallbackStores.get(manager);
  if (!store) {
    store = new ProjectNativeLspScanLeaseStore();
    managerFallbackStores.set(manager, store);
  }
  return store;
}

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
 * - capabilities 宣告可用扩展名与 supportsBatch/supportsScanLease（供源端透明启用单次 didOpen 批量与目标端租约终审）
 * - query 保持与 v1 导航调用端的兼容降级，携带 scanLeaseId 时保留目标 LspDeliveryLease 并透传 meta/canonicalFilePath
 * - verifyScanLease / releaseScanLease 在目标端原子复核与释放扫描租约
 * - queryBatch 将同文件批查直接转交目标 LspManager.queryBatch
 */
export async function handleProjectNativeLspCall(params: {
  method: string;
  payload: unknown;
  workspace: LCodeWorkspaceRef;
  manager: UserLspManager | undefined;
  signal: AbortSignal;
  scanLeases?: ProjectNativeLspScanLeaseStore;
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
        ...(request?.acceptScanLease ? { supportsScanLease: true } : {}),
      }),
    );
  }
  if (!manager) {
    throw Object.assign(new Error("LSP unavailable on target"), { code: "unavailable" });
  }
  const leaseStore = getLeaseStore(manager, params.scanLeases);
  if (method === "verifyScanLease") {
    const { scanLeaseIds } = lspScanLeaseRequestSchema.parse(payload);
    await leaseStore.verify(scanLeaseIds, signal);
    return encodeProjectNativeValue({ ok: true });
  }
  if (method === "releaseScanLease") {
    const { scanLeaseIds } = lspScanLeaseRequestSchema.parse(payload);
    leaseStore.release(scanLeaseIds);
    return encodeProjectNativeValue({ ok: true });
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
  const { acceptPositionlessWorkspaceSymbol, scanLeaseId, ...query } = normalizeLegacyColumn(
    lspQuerySchema.parse(payload),
  );
  let capturedMeta: LspQueryExecutionMeta | undefined;
  let capturedLease: LspDeliveryLease | undefined;
  const result = await manager.query(
    {
      ...query,
      workspaceRoot: workspace.workspacePath,
      workspaceIdentity: workspace.workspaceIdentity,
      remoteSessionId: workspace.remoteSessionId,
    },
    {
      signal,
      ...(scanLeaseId
        ? {
            onMeta: (meta) => {
              capturedMeta = meta;
            },
            retainDelivery: (lease) => {
              capturedLease = lease;
            },
          }
        : {}),
    },
  );
  if (signal.aborted) {
    capturedLease?.release();
    signal.throwIfAborted();
  }
  let response: LspResult;
  try {
    response = lspResultSchema.parse(result);
  } catch (parseError) {
    capturedLease?.release();
    throw parseError;
  }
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
  if (scanLeaseId) {
    if (capturedLease) leaseStore.retain(scanLeaseId, capturedLease);
    return encodeProjectNativeValue(
      lspDeliveryEnvelopeSchema.parse({
        $lspDelivery: true,
        result: response,
        ...(capturedMeta ? { meta: capturedMeta } : {}),
        ...(capturedLease?.canonicalFilePath
          ? { canonicalFilePath: capturedLease.canonicalFilePath }
          : {}),
        hasLease: Boolean(capturedLease),
      }),
    );
  }
  return encodeProjectNativeValue(response);
}
