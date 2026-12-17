import { resolve } from "node:path";
import type { Logger } from "../deps.js";

export const DEFAULT_GIT_REPO_CIRCUIT_COOLDOWN_MS = 10 * 60 * 1_000;

export type GitTurnShadowCircuitReason =
  | "index_too_large"
  | "status_truncated"
  | "timeout"
  | "too_many_dirty_entries";

interface RepoCoordinatorSlot {
  circuitOpenUntilMs: number;
  circuitReason?: GitTurnShadowCircuitReason;
  tail: Promise<void>;
}

const repoCoordinatorSlots = new Map<string, RepoCoordinatorSlot>();

export function normalizeGitRepoCoordinatorKey(
  repoRoot: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const normalized = resolve(repoRoot);
  return platform === "win32" ? normalized.toLowerCase() : normalized;
}

function getOrCreateSlot(repoKey: string): RepoCoordinatorSlot {
  let slot = repoCoordinatorSlots.get(repoKey);
  if (!slot) {
    slot = {
      circuitOpenUntilMs: 0,
      tail: Promise.resolve(),
    };
    repoCoordinatorSlots.set(repoKey, slot);
  }
  return slot;
}

export function getRepoGitShadowCircuitState(
  repoRoot: string,
  nowMs = Date.now(),
  platform: NodeJS.Platform = process.platform,
): {
  open: boolean;
  reason?: GitTurnShadowCircuitReason;
  remainingMs: number;
} {
  const repoKey = normalizeGitRepoCoordinatorKey(repoRoot, platform);
  const slot = repoCoordinatorSlots.get(repoKey);
  if (!slot || slot.circuitOpenUntilMs <= 0) {
    return { open: false, remainingMs: 0 };
  }
  if (nowMs >= slot.circuitOpenUntilMs) {
    slot.circuitOpenUntilMs = 0;
    slot.circuitReason = undefined;
    return { open: false, remainingMs: 0 };
  }
  return {
    open: true,
    ...(slot.circuitReason ? { reason: slot.circuitReason } : {}),
    remainingMs: slot.circuitOpenUntilMs - nowMs,
  };
}

/**
 * 原因：慢盘或未配置 .gitignore 的大仓库在一次 Git 探测超时后，原本无任何熔断记忆，
 * 后续每一步 Bash 及并行子智能体都会继续触发新一轮扫盘，形成多进程叠加雪崩。
 * 修复依据：按规范化 repoRoot 记录冷却熔断期，窗口内所有后续快照直接零进程跳过。
 */
export function tripRepoGitShadowCircuit(input: {
  cooldownMs?: number;
  detail?: Readonly<Record<string, boolean | number | string>>;
  logger?: Logger;
  nowMs?: number;
  platform?: NodeJS.Platform;
  reason: GitTurnShadowCircuitReason;
  repoRoot: string;
}): void {
  const nowMs = input.nowMs ?? Date.now();
  const cooldownMs = Math.max(1_000, input.cooldownMs ?? DEFAULT_GIT_REPO_CIRCUIT_COOLDOWN_MS);
  const repoKey = normalizeGitRepoCoordinatorKey(input.repoRoot, input.platform);
  const slot = getOrCreateSlot(repoKey);
  const wasOpenWithSameReason =
    nowMs < slot.circuitOpenUntilMs && slot.circuitReason === input.reason;

  slot.circuitOpenUntilMs = Math.max(slot.circuitOpenUntilMs, nowMs + cooldownMs);
  slot.circuitReason = input.reason;

  if (!wasOpenWithSameReason) {
    input.logger?.warn("Suspended git turn shadow diff for repository after budget breach", {
      cooldownMs,
      event: "turn.git_shadow.circuit_open",
      module: "core.runtime",
      reason: input.reason,
      ...input.detail,
    });
  }
}

/**
 * 同一仓库根在进程内串行执行 Git 影子状态探测与差异计算，避免主会话与多子智能体并发争抢同一磁盘。
 */
export async function runRepoGitShadowExclusive<T>(
  repoRoot: string,
  task: () => Promise<T>,
  options?: {
    abortedFallback: T;
    platform?: NodeJS.Platform;
    signal?: AbortSignal;
  },
): Promise<T> {
  if (options?.signal?.aborted) {
    return options.abortedFallback;
  }

  const repoKey = normalizeGitRepoCoordinatorKey(repoRoot, options?.platform);
  const slot = getOrCreateSlot(repoKey);
  const previous = slot.tail;

  let releaseSlot!: () => void;
  const currentGate = new Promise<void>((resolvePromise) => {
    releaseSlot = resolvePromise;
  });
  slot.tail = previous.then(() => currentGate);

  const waitForTurn = async (): Promise<boolean> => {
    if (!options?.signal) {
      await previous;
      return true;
    }
    const signal = options.signal;
    if (signal.aborted) return false;
    return await new Promise<boolean>((resolvePromise) => {
      let finished = false;
      const onAbort = () => {
        if (finished) return;
        finished = true;
        resolvePromise(false);
      };
      signal.addEventListener("abort", onAbort, { once: true });
      void previous.then(() => {
        signal.removeEventListener("abort", onAbort);
        if (finished) return;
        finished = true;
        resolvePromise(!signal.aborted);
      });
    });
  };

  try {
    const acquired = await waitForTurn();
    if (!acquired && options) {
      return options.abortedFallback;
    }
    return await task();
  } finally {
    releaseSlot();
  }
}

export function resetGitTurnShadowCoordinatorForTesting(): void {
  repoCoordinatorSlots.clear();
}
