import { readFile } from "node:fs/promises";
import { availableParallelism, freemem, totalmem } from "node:os";
import { posix } from "node:path";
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
  observedAgentCount: number;
  agentGrowthReserveBytes: number;
}
export type RuntimeMemoryRole = "agent" | "auxiliary-agent" | "repl-worker" | "search-worker";
function isAgentRole(role: RuntimeMemoryRole): boolean {
  return role === "agent" || role === "auxiliary-agent";
}
export function resolveRuntimeHeapMb(role: RuntimeMemoryRole, limitBytes: number): number {
  if (role === "auxiliary-agent") return limitBytes <= LOW_MEMORY_LIMIT ? 256 : 512;
  if (role === "search-worker") return limitBytes <= LOW_MEMORY_LIMIT ? 192 : 384;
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
  // 原因：此前对 >2GiB 主机按 limitBytes/16 最高扣除 2GiB 系统余量（20GiB 扣 1.27GiB、32GiB 扣 2GiB），
  // 叠加最小 448MiB 预留后，大内存桌面机即使零存活 Agent 也需 1.7~2.5GiB 空闲物理内存才能启动首个会话，
  // 在 Windows Standby 文件缓存占满物理页的常态下频繁误报 RUNTIME_MEMORY_BUDGET_EXCEEDED。
  // 修复依据：<=2GiB 保持 128MiB，>2GiB 按 clamp(floor(limitBytes/16), 256MiB, 512MiB) 收口系统余量，
  // 使 16GiB+ 主机与 8GiB 主机保持一致的 512MiB 安全余量，同时保留动态堆降档与真实高 RSS 压力保护。
  return limitBytes <= LOW_MEMORY_LIMIT
    ? 128 * MIB
    : Math.max(256 * MIB, Math.min(512 * MIB, Math.floor(limitBytes / 16)));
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

export function formatRuntimeMemoryBudgetDiagnostics(error: RuntimeMemoryBudgetError): string {
  const d = error.decision;
  if (!d) return `reason=${error.reason}`;
  const toMiB = (bytes: number) => Math.round(bytes / MIB);
  return (
    `reason=${error.reason} availMiB=${toMiB(d.availableBytes)} limitMiB=${toMiB(d.limitBytes)} ` +
    `capMiB=${toMiB(d.capacityBytes)} reservedMiB=${toMiB(d.reservedBytes)} ` +
    `pendingMiB=${toMiB(d.pendingBytes)} reqHeapMiB=${d.requestedHeapMb}`
  );
}

interface RuntimeMemoryProbe {
  platform: NodeJS.Platform;
  totalBytes: number;
  constrainedBytes: number;
  availableBytes: number | undefined;
  freeBytes: number;
  readText(path: string): Promise<string>;
}

function byteCount(text: string): number | undefined {
  if (!/^\d+$/.test(text.trim())) return undefined;
  const value = Number(text.trim());
  return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function cleanInactiveFile(stat: string, v1: boolean): number {
  const prefix = v1 && /^total_inactive_file[\t ]/m.test(stat) ? "total_" : "";
  const keys = v1
    ? [`${prefix}inactive_file`, `${prefix}dirty`, `${prefix}writeback`]
    : ["inactive_file", "file_dirty", "file_writeback"];
  const values = keys.map((key) =>
    byteCount(new RegExp(`^${key}[\\t ]+([^\\r\\n]+)`, "m").exec(stat)?.[1] ?? ""),
  );
  if (values.some((value) => value === undefined)) return 0;
  // cgroup.current 包含文件缓存；只抵扣干净的非活动文件页，脏页/回写和未知统计不授予额度。
  return Math.max(0, values[0]! - values[1]! - values[2]!);
}

/** 仅默认探测执行机器；显式依赖用于跨平台、离线验证同一条探测路径。 */
export async function readRuntimeMemorySnapshot(
  probe?: RuntimeMemoryProbe,
): Promise<RuntimeMemorySnapshot> {
  const runtime = probe ?? {
    platform: process.platform,
    totalBytes: totalmem(),
    constrainedBytes: process.constrainedMemory?.() ?? 0,
    availableBytes: process.availableMemory?.(),
    freeBytes: freemem(),
    readText: (path: string) => readFile(path, "utf8"),
  };
  let limitBytes =
    runtime.constrainedBytes > 0
      ? Math.min(runtime.totalBytes, runtime.constrainedBytes)
      : runtime.totalBytes;
  // 0 是有效的压力结果，不能回退为宿主 freemem 后绕过进程限制。
  let availableBytes = runtime.availableBytes ?? runtime.freeBytes;
  if (runtime.platform === "linux") {
    const read = (path: string) => runtime.readText(path).catch(() => "");
    const [meminfo, membership] = await Promise.all([
      read("/proc/meminfo"),
      read("/proc/self/cgroup"),
    ]);
    const hostKb = byteCount(/^MemAvailable:[\t ]+(\d+) kB/m.exec(meminfo)?.[1] ?? "");
    const hostAvailable = hostKb === undefined ? Infinity : hostKb * 1024;
    availableBytes = Math.min(availableBytes, hostAvailable);
    const legacy = [...membership.matchAll(/^\d+:([^:\r\n]+):(\/[^\r\n]*)/gm)].find((match) =>
      match[1]!.split(",").includes("memory"),
    );
    const relative = legacy?.[2] ?? /^0::(\/[^\r\n]*)/m.exec(membership)?.[1];
    const root = legacy ? "/sys/fs/cgroup/memory" : "/sys/fs/cgroup";
    const bounds: number[] = [];
    let credit = 0,
      leaf = true;
    if (relative !== undefined) {
      let directory = posix.resolve(root, "." + relative);
      while (directory === root || directory.startsWith(root + "/")) {
        const [max, high, currentText, stat] = await Promise.all([
          read(posix.join(directory, legacy ? "memory.limit_in_bytes" : "memory.max")),
          read(posix.join(directory, legacy ? "memory.soft_limit_in_bytes" : "memory.high")),
          read(posix.join(directory, legacy ? "memory.usage_in_bytes" : "memory.current")),
          read(posix.join(directory, "memory.stat")),
        ]);
        const current = byteCount(currentText);
        const reclaimable =
          current === undefined ? 0 : Math.min(current, cleanInactiveFile(stat, !!legacy));
        if (leaf) credit = reclaimable;
        const limits = [byteCount(max), byteCount(high)].filter((value) => value !== undefined);
        for (const maximum of limits) {
          limitBytes = Math.min(limitBytes, maximum);
          if (current !== undefined) bounds.push(Math.max(0, maximum - current + reclaimable));
        }
        if (directory === root) break;
        directory = posix.dirname(directory);
        leaf = false;
      }
    }
    // Node 的 cgroup 可用量可能把缓存全计为占用；叶节点只计一次，所有父级及宿主仍共同收口。
    availableBytes = Math.min(availableBytes + credit, hostAvailable, ...bounds);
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
        const workers = [...leases.values()].filter((lease) => lease.role === "repl-worker").length;
        const maxWorkers = lowMemory ? 1 : Math.max(1, Math.min(4, availableParallelism() - 1));
        const headroom = runtimeMemoryHeadroom(snapshot.limitBytes);
        const hostRss = process.memoryUsage.rss();
        const actualCapacity = Math.min(
          snapshot.availableBytes - headroom,
          snapshot.limitBytes - headroom - hostRss,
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
        const minimumReservationBytes = startupReservationBytes(role, minimum);
        let pending = 0,
          reserved = 0,
          observedAgentCount = 0;
        for (const lease of leases.values()) {
          // 根因：已有正数 RSS 的低占用进程仍永久保留启动下限，导致机器有余量却账面满额。
          // 未观测/零 RSS 的进程与一次性 Worker 保留完整承诺；仅已观测 Agent 动态结算。
          const observedAgent = isAgentRole(lease.role) && lease.observed > 0;
          const charged = observedAgent ? lease.observed : Math.max(lease.bytes, lease.observed);
          if (observedAgent) observedAgentCount++;
          pending += Math.max(0, charged - lease.observed);
          reserved += charged;
        }
        const unallocated = Math.min(
          snapshot.availableBytes - headroom - pending,
          snapshot.limitBytes - headroom - hostRss - reserved,
        );
        // 增长池随本次真实余量收缩/恢复，不能先占满额度再拒绝可容纳的最小启动。
        const agentGrowthReserveBytes = Math.min(
          observedAgentCount * 192 * MIB,
          Math.floor(Math.max(0, unallocated - minimumReservationBytes) / 2),
        );
        pending += agentGrowthReserveBytes;
        reserved += agentGrowthReserveBytes;
        const capacity = Math.min(
          snapshot.availableBytes - headroom - pending,
          snapshot.limitBytes - headroom - hostRss - reserved,
        );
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
          minimumReservationBytes,
          observedAgentCount,
          agentGrowthReserveBytes,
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

export interface SoftMemoryCeiling {
  ceilingBytes: number;
  usableBytes: number;
  source: "user-node-options" | "auto-quarter-limit";
}

/**
 * 计算低内存软上限（usable / 4，下限 256 MiB），用于诊断告警与温和堆预算参考；
 * 若用户显式设置了 NODE_OPTIONS `--max-old-space-size`，严格保留用户设定值。
 */
export async function resolveSoftMemoryCeiling(
  options: {
    probe?: RuntimeMemoryProbe;
    nodeOptions?: string;
  } = {},
): Promise<SoftMemoryCeiling> {
  const snapshot = await readRuntimeMemorySnapshot(options.probe);
  const configuredMb = configuredRuntimeHeapMb(options.nodeOptions, snapshot.limitBytes);
  if (Number.isFinite(configuredMb) && configuredMb > 0) {
    return {
      ceilingBytes: Math.floor(configuredMb * MIB),
      usableBytes: snapshot.limitBytes,
      source: "user-node-options",
    };
  }
  return {
    ceilingBytes: Math.max(256 * MIB, Math.floor(snapshot.limitBytes / 4)),
    usableBytes: snapshot.limitBytes,
    source: "auto-quarter-limit",
  };
}

/** NODE_OPTIONS 是已有 Node 合同；保留其它参数并将安全上限放在最后。显式更小值保留。 */
export function withRuntimeHeapLimit(nodeOptions: string | undefined, heapMb: number): string {
  const effective = Math.min(
    heapMb,
    configuredRuntimeHeapMb(nodeOptions, process.availableMemory?.() || freemem()),
  );
  return normalizeRuntimeHeapOptions(nodeOptions, effective);
}
