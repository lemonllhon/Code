import type { ExecdLifecycleEvent, ExecdLifecycleOwnerKind } from "@lcode/adapters/exec";
import type { Logger } from "@lcode/contracts";
import type { readRuntimeMemorySnapshot } from "@lcode/shared/node";

export type RuntimeMemorySnapshot = Awaited<ReturnType<typeof readRuntimeMemorySnapshot>>;
export const MIB = 1024 * 1024;

export type ExecdGovernanceMode = "off" | "observe" | "trim-only" | "full";
export type ExecdPressureLevel = "normal" | "elevated" | "critical";

export const SAMPLER_DRIFT_THRESHOLD_MS = 180_000;
export const RESUME_GRACE_DURATION_MS = 3 * 60_000;
export const MAX_BACKOFF_PARK_MS = 60 * 60_000;
export const REJECT_COOLDOWN_TICKS = 5;
export const L1_SOFT_TRIM_BYTES = 4 * MIB;

export interface TierThresholdsMs {
  readonly t1SoftTrimMs: number;
  readonly t2QuiesceMs: number;
  readonly t3ParkMs: number;
}

export function resolveBaseThresholds(
  pressure: ExecdPressureLevel,
  isMru: boolean,
): TierThresholdsMs {
  if (pressure === "critical") {
    return isMru
      ? { t1SoftTrimMs: 0, t2QuiesceMs: 60_000, t3ParkMs: 3 * 60_000 }
      : { t1SoftTrimMs: 0, t2QuiesceMs: 0, t3ParkMs: 60_000 };
  }
  if (pressure === "elevated") {
    return isMru
      ? { t1SoftTrimMs: 3 * 60_000, t2QuiesceMs: 8 * 60_000, t3ParkMs: 15 * 60_000 }
      : { t1SoftTrimMs: 60_000, t2QuiesceMs: 4 * 60_000, t3ParkMs: 6 * 60_000 };
  }
  return isMru
    ? { t1SoftTrimMs: 8 * 60_000, t2QuiesceMs: 20 * 60_000, t3ParkMs: 35 * 60_000 }
    : { t1SoftTrimMs: 4 * 60_000, t2QuiesceMs: 10 * 60_000, t3ParkMs: 18 * 60_000 };
}

export function resolveExecdPressureLevel(params: {
  memory?: RuntimeMemorySnapshot;
  liveCount: number;
  totalVfsBytes: number;
}): ExecdPressureLevel {
  const { memory, liveCount, totalVfsBytes } = params;
  if (
    liveCount >= 8 ||
    (memory !== undefined && memory.availableBytes < Math.min(512 * MIB, memory.limitBytes * 0.08))
  ) {
    return "critical";
  }
  if (
    liveCount >= 4 ||
    totalVfsBytes > 192 * MIB ||
    (memory !== undefined && memory.availableBytes < Math.max(1024 * MIB, memory.limitBytes * 0.12))
  ) {
    return "elevated";
  }
  return "normal";
}

export function computeEffectiveParkThresholdMs(params: {
  baseParkMs: number;
  ownerKind: ExecdLifecycleOwnerKind | "workspace-pool";
  cachedFiles: number;
  cachedOutlines: number;
  fastRewakeCount: number;
}): number {
  const warmthFactor =
    params.cachedFiles >= 500 || params.cachedOutlines >= 100
      ? 1.5
      : params.cachedFiles > 0 && params.cachedFiles < 50 && params.cachedOutlines < 20
        ? 0.85
        : 1.0;
  const ownerFactor = params.ownerKind === "project-native" ? 0.75 : 1.0;
  const backoffFactor =
    params.fastRewakeCount > 0 ? Math.min(2.5, 1.5 ** params.fastRewakeCount) : 1.0;
  return Math.min(
    MAX_BACKOFF_PARK_MS,
    Math.round(params.baseParkMs * warmthFactor * ownerFactor * backoffFactor),
  );
}

export function logExecdLifecycleEvent(
  logger: Logger | undefined,
  event: ExecdLifecycleEvent & {
    bucketId: string;
    workspaceKey: string;
    ownerKind: ExecdLifecycleOwnerKind | "workspace-pool";
    ownerId: string;
  },
): void {
  if (!logger) return;
  const base = {
    bucketId: event.bucketId,
    generation: event.generation,
    module: "bootstrap.execd_governor",
    ownerKind: event.ownerKind,
    ...(event.pid !== undefined ? { pid: event.pid } : {}),
  };
  if (event.type === "spawned") {
    logger.info("lcode-execd process spawned", {
      ...base,
      event: "execd.process.spawned",
      fastRewake: event.fastRewake,
      isRewake: event.isRewake,
      ...(event.parkedDurationMs !== undefined ? { parkedDurationMs: event.parkedDurationMs } : {}),
    });
  } else if (event.type === "trimmed") {
    logger.info("lcode-execd VFS cache trimmed", {
      ...base,
      activeWatchers: event.activeWatchers,
      event: "execd.lifecycle.trimmed",
      freedFileBytes: event.freedFileBytes,
      remainingFileBytes: event.remainingFileBytes,
      tier: event.tier,
    });
  } else if (event.type === "parked") {
    logger.info("lcode-execd process parked on idle", {
      ...base,
      ackMs: event.ackMs,
      closeMs: event.closeMs,
      event: "execd.lifecycle.parked",
      idleMs: event.idleMs,
    });
  } else if (event.type === "park_rejected") {
    logger.debug("lcode-execd idle park rejected", {
      ...base,
      event: "execd.lifecycle.park_rejected",
      reason: event.reason,
    });
  } else if (event.type === "exit_unconfirmed") {
    logger.warn("lcode-execd exit confirmation timed out", {
      ...base,
      event: "execd.lifecycle.exit_unconfirmed",
      phase: event.phase,
    });
  }
}
