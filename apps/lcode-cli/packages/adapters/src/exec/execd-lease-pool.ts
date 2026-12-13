import { createHash } from "node:crypto";
import { ExecdClient } from "./execd-client.js";
import type {
  ExecdBatchParams,
  ExecdBatchResponse,
  ExecdClientTransport,
  ExecdLifecycleEvent,
  ExecdLifecycleOwnerKind,
  ExecdOutlineResponse,
  ExecdRunParams,
  ExecdRunResponse,
  ExecdSearchSymbolsResponse,
  ExecdVfsGlobResponse,
  ExecdVfsGrepResponse,
  ManagedExecdHandle,
  ManagedExecdRun,
} from "./execd-lifecycle.types.js";
import type { ExecdStatsSnapshot } from "./execd-protocol.types.js";

export interface AcquireExecdLeaseInput {
  workspaceKey: string;
  binaryPath: string;
  spawnEnv: NodeJS.ProcessEnv;
  ownerKind?: ExecdLifecycleOwnerKind;
  ownerId?: string;
  isolated?: boolean;
  isProtected?: () => boolean;
  hasUnsettledBackgroundTasks?: () => boolean;
}

export interface ExecdTrackedChildProcess {
  pid: number;
  bucketId: string;
  workspaceKey: string;
  ownerKind: ExecdLifecycleOwnerKind | "workspace-pool";
  ownerId: string;
  generation: number;
  lifecycleState: "active" | "trimmed" | "quiesced" | "parking";
  leaseCount: number;
  vfsBytes: number;
}

export interface ExecdLeasePoolOptions {
  onLifecycleEvent?: (
    event: ExecdLifecycleEvent & {
      bucketId: string;
      workspaceKey: string;
      ownerKind: ExecdLifecycleOwnerKind | "workspace-pool";
      ownerId: string;
    },
  ) => void;
}

interface LeaseState {
  readonly leaseId: string;
  readonly ownerKind: ExecdLifecycleOwnerKind;
  readonly ownerId: string;
  readonly isProtected?: () => boolean;
  readonly hasUnsettledBackgroundTasks?: () => boolean;
  readonly activeRuns: Set<ManagedExecdRun>;
  readonly activeUnaryControllers: Set<AbortController>;
  closed: boolean;
}

interface BucketEntry {
  readonly bucketKey: string;
  readonly bucketId: string;
  readonly workspaceKey: string;
  readonly client: ExecdClient;
  readonly leases: Map<string, LeaseState>;
  readonly handle: ManagedExecdHandle;
  closing?: Promise<void>;
}

export interface ExecdLeasePool {
  acquireLease(input: AcquireExecdLeaseInput): ExecdClientTransport;
  listManagedHandles(): ManagedExecdHandle[];
  listLiveProcesses(): ExecdTrackedChildProcess[];
  close(): Promise<void>;
}

function computeSpawnEnvFingerprint(env: NodeJS.ProcessEnv): string {
  const hash = createHash("sha256");
  const keys = Object.keys(env).sort();
  for (const key of keys) {
    const val = env[key];
    if (val === undefined) continue;
    hash.update(key);
    hash.update("=");
    hash.update(val);
    hash.update("\0");
  }
  return hash.digest("hex").slice(0, 16);
}

/**
 * 按 `(workspaceKey, binaryPath, spawnEnvFingerprint)` 分桶共享物理 `ExecdClient`。
 * 原因：同一工作区打开多个会话 Tab 时，每个会话独立启动 lcode-execd 会产生 N 倍 128MiB VFS 与 notify 监听；
 * 修复依据：复用同身份守护进程，由租约代理（ExecdLeaseClient）按 lease 追踪并在单会话关闭时仅取消该会话在途请求。
 */
export function createExecdLeasePool(options: ExecdLeasePoolOptions = {}): ExecdLeasePool {
  const buckets = new Map<string, BucketEntry>();
  let poolClosed = false;
  let bucketSeq = 0;
  let leaseSeq = 0;

  const resolveBucketOwnerSummary = (
    leases: ReadonlyMap<string, LeaseState>,
  ): { ownerKind: ExecdLifecycleOwnerKind | "workspace-pool"; ownerId: string } => {
    if (leases.size === 1) {
      const only = leases.values().next().value!;
      return { ownerKind: only.ownerKind, ownerId: only.ownerId };
    }
    const first = leases.values().next().value;
    return {
      ownerKind: "workspace-pool",
      ownerId: first ? `${first.ownerId}+${Math.max(0, leases.size - 1)}` : "pool",
    };
  };

  const ensureBucket = (input: AcquireExecdLeaseInput): BucketEntry => {
    const normalizedKey = input.workspaceKey.trim() || "__default__";
    const envHash = computeSpawnEnvFingerprint(input.spawnEnv);
    const bucketKey = input.isolated
      ? `isolated:${++bucketSeq}:${normalizedKey}`
      : `shared:${normalizedKey}\0${input.binaryPath}\0${envHash}`;
    const existing = buckets.get(bucketKey);
    if (existing && !existing.closing) return existing;

    const bucketId = `execd_b${++bucketSeq}`;
    const leases = new Map<string, LeaseState>();
    const client = new ExecdClient(input.binaryPath, input.spawnEnv, {
      onLifecycleEvent: (event) => {
        const owner = resolveBucketOwnerSummary(leases);
        options.onLifecycleEvent?.({
          ...event,
          bucketId,
          workspaceKey: normalizedKey,
          ownerKind: owner.ownerKind,
          ownerId: owner.ownerId,
        });
      },
    });
    const handle: ManagedExecdHandle = {
      handleId: bucketId,
      workspaceKey: normalizedKey,
      get ownerKind() {
        return resolveBucketOwnerSummary(leases).ownerKind;
      },
      get ownerId() {
        return resolveBucketOwnerSummary(leases).ownerId;
      },
      leaseCount: () => leases.size,
      isProtected: () => {
        for (const lease of leases.values()) {
          if (lease.isProtected?.()) return true;
        }
        return false;
      },
      hasUnsettledWork: () => {
        if (client.inspectSnapshot().inFlightRequests > 0) return true;
        for (const lease of leases.values()) {
          if (
            lease.activeRuns.size > 0 ||
            lease.activeUnaryControllers.size > 0 ||
            lease.hasUnsettledBackgroundTasks?.()
          ) {
            return true;
          }
        }
        return false;
      },
      inspectSnapshot: () => client.inspectSnapshot(),
      refreshStats: async (signal) => {
        await client.stats(signal);
      },
      trimCache: (params, signal) => client.trimCache(params, signal),
      tryPark: (expected) =>
        client.tryPark({
          ...expected,
          stillEligible: () =>
            !handle.isProtected() &&
            !handle.hasUnsettledWork() &&
            (expected?.stillEligible?.() ?? true),
        }),
    };
    const created: BucketEntry = {
      bucketKey,
      bucketId,
      workspaceKey: normalizedKey,
      client,
      leases,
      handle,
    };
    buckets.set(bucketKey, created);
    return created;
  };

  const acquireLease = (input: AcquireExecdLeaseInput): ExecdClientTransport => {
    const bucket = ensureBucket(input);
    const leaseId = `lease_${++leaseSeq}`;
    const lease: LeaseState = {
      leaseId,
      ownerKind: input.ownerKind ?? "session",
      ownerId: input.ownerId ?? leaseId,
      isProtected: input.isProtected,
      hasUnsettledBackgroundTasks: input.hasUnsettledBackgroundTasks,
      activeRuns: new Set(),
      activeUnaryControllers: new Set(),
      closed: false,
    };
    bucket.leases.set(leaseId, lease);

    const withUnaryLease = async <T>(
      callerSignal: AbortSignal | undefined,
      invoke: (signal: AbortSignal) => Promise<T | undefined>,
    ): Promise<T | undefined> => {
      if (poolClosed || lease.closed || callerSignal?.aborted) return undefined;
      const leaseCtrl = new AbortController();
      lease.activeUnaryControllers.add(leaseCtrl);
      const mergedSignal = callerSignal
        ? AbortSignal.any([callerSignal, leaseCtrl.signal])
        : leaseCtrl.signal;
      try {
        return await invoke(mergedSignal);
      } finally {
        lease.activeUnaryControllers.delete(leaseCtrl);
      }
    };

    return {
      isRunning: () => !lease.closed && bucket.client.isRunning(),
      isCircuitOpen: () => bucket.client.isCircuitOpen(),
      async run(params: ExecdRunParams): Promise<ExecdRunResponse | undefined> {
        return await this.startManagedRun(params).completion;
      },
      startManagedRun(params: ExecdRunParams): ManagedExecdRun {
        if (poolClosed || lease.closed || params.signal?.aborted) {
          const noop = () => {};
          return {
            id: "lease_closed",
            completion: Promise.resolve(undefined),
            promoteBackground: noop,
            cancel: noop,
            detachAbort: noop,
          };
        }
        const handle = bucket.client.startManagedRun(params);
        lease.activeRuns.add(handle);
        void handle.completion.finally(() => {
          lease.activeRuns.delete(handle);
        });
        return handle;
      },
      batch(params: ExecdBatchParams): Promise<ExecdBatchResponse | undefined> {
        return withUnaryLease(params.signal, (signal) =>
          bucket.client.batch({ ...params, signal }),
        );
      },
      invalidate(paths: readonly string[]): Promise<void> {
        if (poolClosed || lease.closed) return Promise.resolve();
        return bucket.client.invalidate(paths);
      },
      outline(request, signal): Promise<ExecdOutlineResponse | undefined> {
        return withUnaryLease(signal, (s) => bucket.client.outline(request, s));
      },
      searchSymbols(request, signal): Promise<ExecdSearchSymbolsResponse | undefined> {
        return withUnaryLease(signal, (s) => bucket.client.searchSymbols(request, s));
      },
      vfsGlob(request, signal): Promise<ExecdVfsGlobResponse | undefined> {
        return withUnaryLease(signal, (s) => bucket.client.vfsGlob(request, s));
      },
      vfsGrep(request, signal): Promise<ExecdVfsGrepResponse | undefined> {
        return withUnaryLease(signal, (s) => bucket.client.vfsGrep(request, s));
      },
      stats(signal?: AbortSignal): Promise<ExecdStatsSnapshot | undefined> {
        if (poolClosed || lease.closed) return Promise.resolve(undefined);
        return bucket.client.stats(signal);
      },
      async close(): Promise<void> {
        if (lease.closed) return;
        lease.closed = true;
        for (const run of lease.activeRuns) {
          run.cancel();
          run.detachAbort();
        }
        lease.activeRuns.clear();
        for (const ctrl of lease.activeUnaryControllers) {
          ctrl.abort(new Error("Execd lease closed"));
        }
        lease.activeUnaryControllers.clear();
        bucket.leases.delete(leaseId);
        if (bucket.leases.size === 0 && buckets.get(bucket.bucketKey) === bucket) {
          buckets.delete(bucket.bucketKey);
          bucket.closing = bucket.client.close();
          await bucket.closing;
        }
      },
    };
  };

  return {
    acquireLease,
    listManagedHandles: () => [...buckets.values()].filter((b) => !b.closing).map((b) => b.handle),
    listLiveProcesses: () => {
      const out: ExecdTrackedChildProcess[] = [];
      for (const bucket of buckets.values()) {
        if (bucket.closing) continue;
        const snap = bucket.client.inspectSnapshot();
        if (!snap.running || !snap.pid) continue;
        const owner = resolveBucketOwnerSummary(bucket.leases);
        out.push({
          pid: snap.pid,
          bucketId: bucket.bucketId,
          workspaceKey: bucket.workspaceKey,
          ownerKind: owner.ownerKind,
          ownerId: owner.ownerId,
          generation: snap.generation,
          lifecycleState: snap.parking ? "parking" : snap.tier === "cold" ? "active" : snap.tier,
          leaseCount: bucket.leases.size,
          vfsBytes: snap.lastKnownVfsBytes,
        });
      }
      return out;
    },
    async close(): Promise<void> {
      if (poolClosed) return;
      poolClosed = true;
      const all = [...buckets.values()];
      buckets.clear();
      await Promise.allSettled(
        all.map(async (bucket) => {
          for (const lease of bucket.leases.values()) {
            lease.closed = true;
            for (const run of lease.activeRuns) run.cancel();
            for (const ctrl of lease.activeUnaryControllers) ctrl.abort();
          }
          bucket.leases.clear();
          await (bucket.closing ?? bucket.client.close());
        }),
      );
    },
  };
}
