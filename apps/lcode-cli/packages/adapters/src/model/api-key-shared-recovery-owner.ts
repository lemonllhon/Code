import { randomUUID } from "node:crypto";
import type { RoutingRecovery, RoutingRecoveryEntry, RoutingRecoveryPermit } from "@lcode/provider";
import {
  currentWorkflowProcessIdentity,
  probeWorkflowOwner,
} from "../storage/workflow-process-owner.js";

const OWNER_VERSION = "probe-owner-v1";
const OWNER_PATTERN =
  /^probe-owner-v1:([a-f0-9]{64}):([1-9]\d{0,9}):([1-9]\d{0,15}):[a-f0-9-]{36}$/u;

/** 新旧文件共用 clientId 字段，旧 UUID 仍可读取，但不能用来推断进程已退出。 */
export class ApiKeySharedRecoveryOwner {
  private readonly identity = currentWorkflowProcessIdentity();
  readonly clientId: string;

  constructor(clientId?: string) {
    const { hostId, processId, startedAt } = this.identity;
    this.clientId =
      clientId ?? [OWNER_VERSION, hostId, processId, startedAt, randomUUID()].join(":");
  }

  async retireExited(
    recovery: RoutingRecovery,
    entries: Record<string, RoutingRecoveryEntry>,
    leases: Record<string, { clientId: string; recoveryPermit?: RoutingRecoveryPermit }>,
    keys: readonly string[],
  ): Promise<string[]> {
    const retired: string[] = [];
    for (const key of keys) {
      const entry = entries[key];
      if (!entry?.probe || !entry.dispatched) continue;
      const lease = leases[entry.probe];
      const permit = lease?.recoveryPermit;
      if (!permit || permit.closed || lease.clientId === this.clientId) continue;
      const match = OWNER_PATTERN.exec(lease.clientId);
      if (!match) continue;
      const owner = { hostId: match[1]!, processId: Number(match[2]), startedAt: Number(match[3]) };
      if ((await probeWorkflowOwner(owner, this.identity)) !== "retired") continue;
      // 文件锁内核实匹配代次。进程退出只证明本地取消/反馈无法再到达。
      if (recovery.retireExitedProbe(permit)) retired.push(entry.probe);
    }
    return retired;
  }
}
