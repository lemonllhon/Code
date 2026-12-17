import { randomUUID } from "node:crypto";
import type { LspDeliveryLease, LspQueryOptions } from "@lcode/contracts";
import {
  lspCapabilitiesSchema,
  lspDeliveryEnvelopeSchema,
  lspResultSchema,
  type LspResult,
} from "@lcode/shared";
import type { NativeInvoke } from "./project-routing-lsp.js";

const lspSourceChanged = () =>
  Object.assign(new Error("The source changed. Read it again."), { code: "source_changed" });
const lspUnavailable = () =>
  Object.assign(new Error("Target language service unavailable"), { code: "unavailable" });

export function stripUnsolicitedSourceHash(result: LspResult, keepSourceHash: boolean): LspResult {
  if (keepSourceHash || result.sourceHash === undefined) return result;
  const { sourceHash: _ignored, ...rest } = result;
  return rest;
}

/**
 * 根因：跨成员路由此前未将 `onMeta` 与 `retainDelivery` 透传到目标端，导致多文件扫描丢失 `serverId` 并退回无租约串行重读，出现并发修改竞态。
 * 修复依据：按能力协商在目标端保留真实 `LspDeliveryLease` 并透传 `meta`/`canonicalFilePath`，终态屏障将同源租约合并为单次目标端原子复核。
 */
export function createRoutedScanLeaseController(invoke: NativeInvoke) {
  const groupKey = Symbol("routed-lsp-scan-lease");
  const leaseIdByProxy = new WeakMap<LspDeliveryLease, string>();
  let supportsScanLease: boolean | undefined;
  let activeGeneration = 0;

  const reset = (generation: number) => {
    activeGeneration = generation;
    supportsScanLease = undefined;
  };

  const ensureScanLeaseCapability = async (signal?: AbortSignal): Promise<boolean> => {
    if (supportsScanLease !== undefined) return supportsScanLease;
    const generation = activeGeneration;
    try {
      const raw = await invoke(
        "lsp",
        "capabilities",
        [{ negotiate: true, acceptScanLease: true }],
        signal,
      );
      signal?.throwIfAborted();
      if (generation !== activeGeneration) return false;
      supportsScanLease = lspCapabilitiesSchema.parse(raw).supportsScanLease === true;
    } catch (probeError) {
      // 旧目标或严格中继不支持 acceptScanLease 协商参数时降级为普通查询，不破坏既有兼容路径。
      void probeError;
      signal?.throwIfAborted();
      if (generation !== activeGeneration) return false;
      supportsScanLease = false;
    }
    return supportsScanLease;
  };

  const releaseRemoteIds = (scanLeaseIds: string[]) => {
    if (!scanLeaseIds.length) return;
    void invoke("lsp", "releaseScanLease", [{ scanLeaseIds }]).catch((_releaseError) => {
      // 远端释放失败时目标端按租约 TTL 与 owner 关闭兜底回收，不阻断主流程。
    });
  };

  const createProxyLease = (
    scanLeaseId: string,
    canonicalFilePath: string | undefined,
    signal: AbortSignal | undefined,
  ): LspDeliveryLease => {
    let current = true;
    let released = false;

    const verifyIds = async (ids: string[]) => {
      if (!current || released) throw lspSourceChanged();
      try {
        await invoke("lsp", "verifyScanLease", [{ scanLeaseIds: ids }], signal);
      } catch (error) {
        current = false;
        throw error;
      }
    };

    const proxy: LspDeliveryLease = {
      canonicalFilePath,
      groupKey,
      async verifySource() {
        await verifyIds([scanLeaseId]);
      },
      async verifyGroup(leases) {
        const ids: string[] = [];
        for (const lease of leases) {
          const id = leaseIdByProxy.get(lease);
          if (!id || !lease.isCurrent()) {
            current = false;
            throw lspSourceChanged();
          }
          ids.push(id);
        }
        await verifyIds(ids);
      },
      isCurrent() {
        return current && !released;
      },
      release() {
        if (released) return;
        released = true;
        releaseRemoteIds([scanLeaseId]);
      },
    };
    leaseIdByProxy.set(proxy, scanLeaseId);
    return proxy;
  };

  return {
    reset,
    async prepareScanLeaseId(opts?: LspQueryOptions): Promise<string | undefined> {
      if (!opts?.retainDelivery && !opts?.onMeta) return undefined;
      if (!(await ensureScanLeaseCapability(opts.signal))) return undefined;
      return randomUUID();
    },
    unwrapQueryResponse(params: {
      value: unknown;
      scanLeaseId?: string;
      expectedSourceHash?: string;
      opts?: LspQueryOptions;
    }): LspResult {
      const { value, scanLeaseId, expectedSourceHash, opts } = params;
      if (!scanLeaseId) {
        const parsed = lspResultSchema.safeParse(value);
        if (!parsed.success) throw lspUnavailable();
        if (expectedSourceHash !== undefined && parsed.data.sourceHash !== expectedSourceHash) {
          throw lspSourceChanged();
        }
        return parsed.data;
      }

      const envelope = lspDeliveryEnvelopeSchema.safeParse(value);
      if (!envelope.success) {
        releaseRemoteIds([scanLeaseId]);
        throw lspUnavailable();
      }
      const { result, meta, canonicalFilePath, hasLease } = envelope.data;
      if (opts?.signal?.aborted) {
        if (hasLease) releaseRemoteIds([scanLeaseId]);
        opts.signal.throwIfAborted();
      }
      if (expectedSourceHash !== undefined && result.sourceHash !== expectedSourceHash) {
        if (hasLease) releaseRemoteIds([scanLeaseId]);
        throw lspSourceChanged();
      }
      if (meta) opts?.onMeta?.(meta);
      if (hasLease) {
        if (opts?.retainDelivery) {
          opts.retainDelivery(createProxyLease(scanLeaseId, canonicalFilePath, opts.signal));
        } else {
          releaseRemoteIds([scanLeaseId]);
        }
      }
      return result;
    },
  };
}
