import { readFile } from "node:fs/promises";
import { availableParallelism, freemem, totalmem } from "node:os";
import { dirname, join, resolve } from "node:path";
import { configuredRuntimeHeapMb, normalizeRuntimeHeapOptions } from "./runtimeHeapOptions.js";

export const MIB = 1024 * 1024;
const LOW_MEMORY_LIMIT = 2048 * MIB;
export const RUNTIME_MEMORY_SYSTEM_HEADROOM_BYTES = 128 * MIB;

export interface RuntimeMemorySnapshot {
  limitBytes: number;
  availableBytes: number;
}
export interface RuntimeMemoryLease {
  heapMb: number;
  reservationBytes?: number;
  decision?: RuntimeMemoryDecision;
  observeRss?(bytes: number): void;
  release(): void;
}
export interface RuntimeMemoryDecision {
  limitBytes: number;
  availableBytes: number;
  hostRssBytes: number;
  pendingBytes: number;
  reservedBytes: number;
  headroomBytes: number;
  capacityBytes: number;
  requestedHeapMb: number;
  minimumReservationBytes: number;
}
export type RuntimeMemoryRole = "agent" | "auxiliary-agent" | "repl-worker" | "search-worker";
function isAgentRole(role: RuntimeMemoryRole): boolean {
  return role === "agent" || role === "auxiliary-agent";
}
export function resolveRuntimeHeapMb(role: RuntimeMemoryRole, limitBytes: number): number {
  if (role === "auxiliary-agent") return limitBytes <= LOW_MEMORY_LIMIT ? 256 : 512;
  if (role !== "agent") return limitBytes <= LOW_MEMORY_LIMIT ? 96 : 192;
  for (const [gib, heap] of [
    [32, 4096],
    [16, 2048],
    [8, 1024],
    [4, 512],
  ] as const) {
    if (limitBytes >= gib * 1024 * MIB) return heap;
  }
  return 256;
}

export function runtimeMemoryHeadroom(limitBytes: number): number {
  return limitBytes <= LOW_MEMORY_LIMIT
    ? 128 * MIB
    : Math.max(256 * MIB, Math.min(2048 * MIB, limitBytes / 16));
}

function fullReservationBytes(role: RuntimeMemoryRole, heapMb: number): number {
  // 预留还必须覆盖 young-space、Node/WASM 和执行单元开销，不能只把 old-space 当 RSS。
  const overhead = isAgentRole(role) ? Math.max(192, Math.min(1024, heapMb / 2)) : 128;
  return (heapMb + overhead) * MIB;
}

function startupReservationBytes(role: RuntimeMemoryRole, heapMb: number): number {
  const full = fullReservationBytes(role, heapMb);
  // 根因：把每个存活 Agent 的最大堆长期占满账目，会在 RSS 很低时挡住整个会话。
  // 堆上限仍检查实际余量；串行准入只预留启动窗口，观测后继续覆盖真实 RSS 与增长余量。
  return isAgentRole(role) ? Math.min(full, (role === "agent" ? 704 : 448) * MIB) : full;
}

export class RuntimeMemoryBudgetError extends Error {
  readonly code = "RUNTIME_MEMORY_BUDGET_EXCEEDED";
  constructor(
    role: RuntimeMemoryRole,
    readonly reason:
      | "system-pressure"
      | "startup-reservations"
      | "worker-concurrency" = "system-pressure",
    readonly decision?: RuntimeMemoryDecision,
  ) {
    super(
      `Runtime memory budget is insufficient for ${role}. Close an unused workspace or retry after the current operation completes.`,
    );
    this.name = "RuntimeMemoryBudgetError";
  }
}

/** Node 的 availableMemory 在部分系统只反映宿主；Linux 还须逐级读取真实 cgroup 余量。 */
export async function readRuntimeMemorySnapshot(): Promise<RuntimeMemorySnapshot> {
  const constrained = process.constrainedMemory?.() ?? 0;
  let limitBytes = constrained > 0 ? Math.min(totalmem(), constrained) : totalmem();
  let availableBytes = process.availableMemory?.() || freemem();
  if (process.platform === "linux") {
    const meminfo = await readFile("/proc/meminfo", "utf8").catch(() => "");
    const available = /^MemAvailable:\s+(\d+) kB/m.exec(meminfo);
    if (available) availableBytes = Math.min(availableBytes, Number(available[1]) * 1024);
    const membership = await readFile("/proc/self/cgroup", "utf8").catch(() => "");
    const relative = /^0::(.*)$/m.exec(membership)?.[1];
    const root = "/sys/fs/cgroup";
    if (relative !== undefined) {
      let directory = resolve(root, "." + relative);
      while (directory === root || directory.startsWith(root + "/")) {
        const [max, current] = await Promise.all([
          readFile(join(directory, "memory.max"), "utf8").catch(() => "max"),
          readFile(join(directory, "memory.current"), "utf8").catch(() => "0"),
        ]);
        const maximum = Number(max.trim());
        if (Number.isFinite(maximum) && maximum > 0) {
          limitBytes = Math.min(limitBytes, maximum);
          availableBytes = Math.min(availableBytes, Math.max(0, maximum - Number(current.trim())));
        }
        if (directory === root) break;
        directory = dirname(directory);
      }
    }
  }
  return { limitBytes, availableBytes: Math.min(limitBytes, availableBytes) };
}

/** 只拥有未释放的资源预留，不拥有业务队列；同一 Host 的全部 manager 共用实例。 */
export function createRuntimeMemoryBudget(probe = readRuntimeMemorySnapshot) {
  const leases = new Map<symbol, { role: RuntimeMemoryRole; bytes: number; observed: number }>();
  let admission = Promise.resolve();
  return {
    async acquire(
      role: RuntimeMemoryRole,
      options: { nodeOptions?: string } = {},
    ): Promise<RuntimeMemoryLease> {
      const previous = admission;
      const barrier = Promise.withResolvers<void>();
      admission = barrier.promise;
      await previous;
      try {
        const snapshot = await probe();
        const lowMemory = snapshot.limitBytes <= LOW_MEMORY_LIMIT;
        let pending = 0,
          reserved = 0;
        for (const lease of leases.values()) {
          const charged = Math.max(
            lease.bytes,
            lease.observed + (isAgentRole(lease.role) ? 192 * MIB : 0),
          );
          pending += Math.max(0, charged - lease.observed);
          reserved += charged;
        }
        const workers = [...leases.values()].filter((lease) => lease.role === "repl-worker").length;
        const maxWorkers = lowMemory ? 1 : Math.max(1, Math.min(4, availableParallelism() - 1));
        const headroom = runtimeMemoryHeadroom(snapshot.limitBytes);
        const hostRss = process.memoryUsage.rss();
        const actualCapacity = Math.min(
          snapshot.availableBytes - headroom,
          snapshot.limitBytes - headroom - hostRss,
        );
        const capacity = Math.min(
          snapshot.availableBytes - headroom - pending,
          snapshot.limitBytes - headroom - hostRss - reserved,
        );
        const configured = configuredRuntimeHeapMb(options.nodeOptions, snapshot.availableBytes);
        const defaultHeap = resolveRuntimeHeapMb(role, snapshot.limitBytes);
        const safetyMaximum =
          role === "agent"
            ? Math.max(256, Math.min(8192, Math.floor(snapshot.limitBytes / MIB / 4)))
            : defaultHeap;
        const wanted = Math.floor(
          Math.min(safetyMaximum, Number.isFinite(configured) ? configured : defaultHeap),
        );
        const minimum = Math.min(wanted, isAgentRole(role) ? 256 : defaultHeap);
        const candidates = [
          ...new Set([
            wanted,
            ...[4096, 2048, 1024, 512, 256, 192, 96].filter(
              (value) => value < wanted && value >= minimum,
            ),
          ]),
        ];
        const decision: RuntimeMemoryDecision = {
          limitBytes: snapshot.limitBytes,
          availableBytes: snapshot.availableBytes,
          hostRssBytes: hostRss,
          pendingBytes: pending,
          reservedBytes: reserved,
          headroomBytes: headroom,
          capacityBytes: capacity,
          requestedHeapMb: wanted,
          minimumReservationBytes: startupReservationBytes(role, minimum),
        };
        if (role === "repl-worker" && workers >= maxWorkers)
          throw new RuntimeMemoryBudgetError(role, "worker-concurrency", decision);
        const heapMb = candidates.find(
          (value) =>
            value > 0 &&
            fullReservationBytes(role, value) <= actualCapacity &&
            startupReservationBytes(role, value) <= capacity,
        );
        if (heapMb === undefined)
          throw new RuntimeMemoryBudgetError(
            role,
            fullReservationBytes(role, minimum) > actualCapacity
              ? "system-pressure"
              : "startup-reservations",
            decision,
          );
        const bytes = startupReservationBytes(role, heapMb);
        const token = Symbol(role);
        const lease = { role, bytes, observed: 0 };
        leases.set(token, lease);
        return {
          heapMb,
          decision,
          reservationBytes: bytes,
          observeRss: (bytes) => {
            if (leases.has(token) && Number.isSafeInteger(bytes) && bytes >= 0)
              lease.observed = bytes;
          },
          release: () => {
            leases.delete(token);
          },
        };
      } finally {
        barrier.resolve();
      }
    },
  };
}

export const runtimeMemoryBudget = createRuntimeMemoryBudget();

/** NODE_OPTIONS 是已有 Node 合同；保留其它参数并将安全上限放在最后。显式更小值保留。 */
export function withRuntimeHeapLimit(nodeOptions: string | undefined, heapMb: number): string {
  const effective = Math.min(
    heapMb,
    configuredRuntimeHeapMb(nodeOptions, process.availableMemory?.() || freemem()),
  );
  return normalizeRuntimeHeapOptions(nodeOptions, effective);
}
