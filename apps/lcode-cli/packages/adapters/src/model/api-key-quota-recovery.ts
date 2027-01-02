import { createHash } from "node:crypto";
import {
  quotaRecoveryHint,
  type ProviderApiKey,
  type RoutingRecovery,
  type RoutingRecoveryPermit,
  type RoutingScheduler,
  type RoutingWindow,
  type SharedQuotaFeedback,
} from "@lcode/provider";
import type { ApiKeyQuotaSnapshot } from "@lcode/shared";
import type { ApiKeySharedQuotaClient } from "./api-key-shared-client.js";
import { apiKeyPoolId } from "./api-key-routing-policy.js";

export function isApiQuotaFailure(feedback: SharedQuotaFeedback) {
  return feedback.statusCode === 402 || feedback.quotaExhausted || feedback.statusCode === 429;
}

/** 同一份读数中的重复资源可能互相矛盾。必须先整体拒绝，禁止部分写入后提前恢复。 */
export function uniqueQuotaResources(windows: readonly RoutingWindow[]): boolean {
  return new Set(windows.map((w) => w.resourceId)).size === windows.length;
}

export type ApiQuotaOwner = { providerId: string; client: ApiKeySharedQuotaClient };

/** 路由原有的窗口投影。按同一个 owner 读写，不能拿共享池的余额证明单把 Key 已恢复。 */
export class ApiKeyQuotaWindows {
  private readonly windows = new Map<string, RoutingWindow[]>();
  private readonly headerReads = new WeakMap<RoutingWindow, number>();
  constructor(
    private readonly recovery: RoutingRecovery,
    private readonly now: () => number,
    private readonly shared?: ApiQuotaOwner,
  ) {}
  get(owner: string) {
    return this.windows.get(owner);
  }
  get size() {
    return this.windows.size;
  }
  clear() {
    this.windows.clear();
  }
  // 重新预留会再次使用缓存。不能把预留时间当成旧 HTTP 响应的读取时间。
  readStartedAt(windows: readonly RoutingWindow[]): number | undefined {
    let earliest: number | undefined;
    for (const window of windows) {
      const timestamp = this.headerReads.get(window);
      if (timestamp !== undefined) earliest = Math.min(timestamp, earliest ?? timestamp);
    }
    return earliest;
  }
  apply(
    snapshot: ApiKeyQuotaSnapshot,
    scheduler?: RoutingScheduler,
    key?: ProviderApiKey,
    modelKey?: string,
    readStartedAt?: number,
  ): RoutingWindow[] {
    if (!uniqueQuotaResources(snapshot.windows)) throw new Error("Duplicate quota resource");
    const owner = JSON.stringify(
      snapshot.poolId
        ? ["pool", snapshot.poolId]
        : modelKey
          ? ["model", snapshot.keyId, modelKey]
          : ["key", snapshot.keyId],
    );
    const merged = new Map((this.windows.get(owner) ?? []).map((w) => [w.resourceId, w]));
    const updates: RoutingWindow[] = [];
    for (const item of snapshot.windows) {
      const window = {
        ...item,
        shared: Boolean(snapshot.poolId),
        coordinated: Boolean(snapshot.poolId && this.shared),
        resourceId: JSON.stringify([owner, item.resourceId]),
      };
      // 相同修订重复回写不能伪造提前恢复，也不能退休已经记账的消费。
      const previous = merged.get(window.resourceId);
      if (previous && previous.revision >= window.revision) continue;
      if (readStartedAt !== undefined) this.headerReads.set(window, readStartedAt);
      updates.push(window);
      merged.set(window.resourceId, window);
      scheduler?.observeQuota(window);
    }
    if (!updates.length) return updates;
    const windows = [...merged.values()];
    this.windows.set(owner, windows);
    // 不能让其他资源的增量刷新替迟到的旧窗口作证。完整历史只用于约束和拒绝时的基线。
    if (!this.shared) this.recovery.observeQuotaRecovery(owner, updates, this.now(), readStartedAt);
    else if (key && readStartedAt === undefined)
      this.shared.client.observePrivateQuota(
        this.shared.providerId,
        apiKeyPoolId(key),
        key.id,
        this.projectPrivate(updates),
      );
    if (snapshot.keyId) scheduler?.touchDirectory(snapshot.keyId);
    if (snapshot.poolId) scheduler?.touchQuotaGroup(snapshot.poolId);
    return updates;
  }
  private projectPrivate(windows?: readonly RoutingWindow[]) {
    return windows?.map(
      ({ shared: _shared, coordinated: _coordinated, resourceId, ...window }) => ({
        ...window,
        // 本地 resourceId 含 Key 和模型标识，不能明文进入跨进程的恢复记录。
        resourceId: createHash("sha256").update(resourceId).digest("hex"),
      }),
    );
  }
  privateWindows(id: string, modelKey?: string) {
    const project = (owner: string) => this.projectPrivate(this.windows.get(owner));
    return {
      keyWindows: project(JSON.stringify(["key", id])),
      modelWindows: modelKey ? project(JSON.stringify(["model", id, modelKey])) : undefined,
    };
  }
  sharedWindows(poolId?: string): RoutingWindow[] {
    return this.projectShared(this.windows.get(JSON.stringify(["pool", poolId])) ?? []);
  }
  projectShared(windows: readonly RoutingWindow[]): RoutingWindow[] {
    return windows
      .filter((w) => w.shared)
      .map(({ shared: _shared, coordinated: _coordinated, ...window }) => window);
  }
  failHttp(
    permit: RoutingRecoveryPermit,
    resource: string,
    now: number,
    feedback: SharedQuotaFeedback,
  ) {
    const hint =
      resource !== "provider" && isApiQuotaFailure(feedback)
        ? quotaRecoveryHint(this.windows.get(resource) ?? [], now)
        : undefined;
    this.recovery.failHttp(permit, [resource], now, feedback, hint);
  }
}
