import type { ManagedServiceReceipt, RuntimeEnvironmentRecord } from "@lcode/shared";
import { hasServiceExitProof } from "../domain/services.js";
import {
  markUnknown,
  saveServiceFact as save,
  sameGeneration,
  type ServiceStageContext,
  type ServiceStageResult,
} from "./serviceStageOwner.js";

/**
 * spec §12.1 2026-10-30：无主代际的核验停止。先按同代向 owner 路由 query，
 * 原 owner 存活则不核验不终止（返回 unknown 交回 forwardResult 路由）；终止在
 * 环境锁外执行，锁内仅按同代结算 stopped，不伪造部分终止。
 */
export async function settleOrphanedStop(
  context: ServiceStageContext,
  record: RuntimeEnvironmentRecord,
  receipt: ManagedServiceReceipt,
): Promise<ServiceStageResult> {
  const terminate = context.processes?.terminateOrphanedTree;
  if (!terminate) return markUnknown(receipt);
  const response = await context.ownerChannel
    ?.request("query", {
      ...record.scope,
      environmentId: record.environmentId,
      serviceId: receipt.serviceId,
      expectedRevision: record.currentRevision,
      expectedGeneration: receipt.generation,
      requestId: `orphan-stop-${receipt.generation}`,
    })
    .catch(() => undefined);
  const confirmed = response?.receipt;
  if (
    confirmed &&
    confirmed.environmentId === receipt.environmentId &&
    confirmed.serviceId === receipt.serviceId &&
    confirmed.generation === receipt.generation &&
    response?.status !== "blocked"
  )
    return markUnknown(receipt);
  const outcome = await terminate({
    environmentId: receipt.environmentId,
    serviceId: receipt.serviceId,
    generation: receipt.generation,
    receipt: { pid: receipt.pid, startedAt: receipt.startedAt, tree: receipt.tree },
  });
  return await context.store.lock(record.environmentId, async (): Promise<ServiceStageResult> => {
    const current = await context.store.readServiceReceipt(record.environmentId, receipt.serviceId);
    if (!sameGeneration(current, receipt))
      return { status: "needsRestart", receipt: current ?? undefined };
    if (hasServiceExitProof(current)) return { status: "stopped", receipt: current };
    if (!outcome.settled) {
      const unknown = markUnknown(current);
      return {
        status: "stopFailed",
        receipt: unknown.receipt!,
        reason: outcome.reason ?? "process-unknown: orphaned service tree could not be terminated",
      };
    }
    const settled = await save(context, {
      ...current,
      state: "stopped",
      urls: [],
      healthCheckedAt: undefined,
      stoppedAt: context.stamp(),
      exitCode: undefined,
      error: undefined,
    });
    return { status: "stopped", receipt: settled };
  });
}
