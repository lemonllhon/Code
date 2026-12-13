import { callExecdPing, callExecdTrimCache } from "./execd-client-rpc.js";
import type { ExecdUnaryTransport } from "./execd-client-rpc.js";
import type { ExecdChildGeneration } from "./execd-child-generation.js";
import type {
  ExecdClientSnapshot,
  ExecdLifecycleEvent,
  ExecdLifecycleTier,
  ExecdTrimCacheParams,
  ExecdTrimCacheResponse,
  ExecdTryParkOutcome,
} from "./execd-lifecycle.types.js";
import type { ExecdStatsSnapshot } from "./execd-protocol.types.js";

const CAPABILITY_PROBE_TIMEOUT_MS = 250;
const TRY_PARK_RESPONSE_TIMEOUT_MS = 350;

export async function ensureGenerationCapabilities(
  unaryTransport: ExecdUnaryTransport,
  getCurrentGen: () => ExecdChildGeneration | undefined,
  gen: ExecdChildGeneration,
  signal?: AbortSignal,
): Promise<boolean> {
  if (gen.capabilities !== undefined) return true;
  const probeSignal = signal
    ? AbortSignal.any([signal, AbortSignal.timeout(CAPABILITY_PROBE_TIMEOUT_MS)])
    : AbortSignal.timeout(CAPABILITY_PROBE_TIMEOUT_MS);
  const pong = await callExecdPing(unaryTransport, probeSignal);
  if (!pong || getCurrentGen() !== gen) return false;
  if (gen.capabilities === undefined) gen.capabilities = new Set(pong.capabilities);
  return true;
}

export async function runClientTrimCache(params: {
  unaryTransport: ExecdUnaryTransport;
  getCurrentGen: () => ExecdChildGeneration | undefined;
  canTrimNow: () => boolean;
  getActivitySeq: () => number;
  getInFlightRequests: () => number;
  setTier: (tier: "trimmed" | "quiesced") => void;
  onLifecycleEvent?: (event: ExecdLifecycleEvent) => void;
  trimParams: ExecdTrimCacheParams;
  signal?: AbortSignal;
}): Promise<ExecdTrimCacheResponse | "unsupported" | undefined> {
  const gen = params.getCurrentGen();
  if (!gen || !gen.isRunning() || !params.canTrimNow()) return undefined;
  const capsOk = await ensureGenerationCapabilities(
    params.unaryTransport,
    params.getCurrentGen,
    gen,
    params.signal,
  );
  if (!capsOk || params.getCurrentGen() !== gen || !gen.isRunning()) return undefined;
  if (!gen.supports("trim_cache")) return "unsupported";
  const seqBefore = params.getActivitySeq();
  const res = await callExecdTrimCache(params.unaryTransport, params.trimParams, params.signal);
  if (!res || params.getCurrentGen() !== gen) return undefined;
  const nextTier: "trimmed" | "quiesced" = params.trimParams.stopWatchers ? "quiesced" : "trimmed";
  if (params.getActivitySeq() === seqBefore && params.getInFlightRequests() === 0) {
    params.setTier(nextTier);
  }
  params.onLifecycleEvent?.({
    type: "trimmed",
    generation: gen.generation,
    pid: gen.pid,
    tier: nextTier,
    freedFileBytes: res.freedFileBytes,
    remainingFileBytes: res.remainingFileBytes,
    activeWatchers: res.activeWatchers,
  });
  return res;
}

export function buildExecdClientSnapshot(state: {
  gen: ExecdChildGeneration | undefined;
  nextGenerationId: number;
  parking: boolean;
  closing: boolean;
  closed: boolean;
  circuitOpen: boolean;
  tier: ExecdLifecycleTier;
  inFlightRequests: number;
  activitySeq: number;
  lastDemandStartMonoMs?: number;
  lastDemandEndMonoMs?: number;
  lastParkedAtMonoMs?: number;
  fastRewakeCount: number;
  lastKnownVfsBytes: number;
  lastKnownCachedFiles: number;
  lastKnownCachedTrees: number;
  lastKnownCachedOutlines: number;
}): ExecdClientSnapshot {
  const running = Boolean(state.gen?.isRunning());
  return {
    running,
    parking: state.parking,
    closing: state.closing,
    closed: state.closed,
    circuitOpen: state.circuitOpen,
    exitUnconfirmed: Boolean(state.gen?.exitUnconfirmed),
    tier: running ? state.tier : "cold",
    generation: state.gen?.generation ?? state.nextGenerationId,
    ...(running && state.gen ? { pid: state.gen.pid } : {}),
    inFlightRequests: state.inFlightRequests,
    activitySeq: state.activitySeq,
    ...(state.lastDemandStartMonoMs !== undefined
      ? { lastDemandStartMonoMs: state.lastDemandStartMonoMs }
      : {}),
    ...(state.lastDemandEndMonoMs !== undefined
      ? { lastDemandEndMonoMs: state.lastDemandEndMonoMs }
      : {}),
    ...(state.lastParkedAtMonoMs !== undefined
      ? { lastParkedAtMonoMs: state.lastParkedAtMonoMs }
      : {}),
    fastRewakeCount: state.fastRewakeCount,
    lastKnownVfsBytes: running ? state.lastKnownVfsBytes : 0,
    lastKnownCachedFiles: running ? state.lastKnownCachedFiles : 0,
    lastKnownCachedTrees: running ? state.lastKnownCachedTrees : 0,
    lastKnownCachedOutlines: running ? state.lastKnownCachedOutlines : 0,
    ...(state.gen?.capabilities
      ? {
          supportsTrimCache: state.gen.supports("trim_cache"),
          supportsTryPark: state.gen.supports("try_park"),
        }
      : {}),
  };
}

export async function executeGenerationParkHandshake(params: {
  gen: ExecdChildGeneration;
  idleMs: number;
  nextId: (prefix: string) => string;
  onParked: (gen: ExecdChildGeneration, stats?: ExecdStatsSnapshot) => void;
  onLifecycleEvent?: (event: ExecdLifecycleEvent) => void;
}): Promise<ExecdTryParkOutcome> {
  const { gen, idleMs, nextId, onParked, onLifecycleEvent } = params;
  const parkId = nextId("park");
  const t0 = performance.now();
  const reply = await new Promise<
    | { kind: "accepted"; stats?: ExecdStatsSnapshot }
    | { kind: "rejected"; reason: string; activeWorks?: number; lingeringPipeReaders?: number }
  >((resolve) => {
    const timer = setTimeout(() => {
      gen.deletePending(parkId);
      resolve({ kind: "rejected", reason: "probe_timeout" });
    }, TRY_PARK_RESPONSE_TIMEOUT_MS);
    timer.unref?.();
    const cleanup = () => clearTimeout(timer);
    gen.registerPending(parkId, {
      cleanup,
      onDisconnect: () => resolve({ kind: "accepted" }),
      onFrame: (frame) => {
        gen.deletePending(parkId);
        cleanup();
        if (frame.event === "park_result") {
          if (frame.accepted) resolve({ kind: "accepted", stats: frame.stats });
          else {
            resolve({
              kind: "rejected",
              reason: frame.reason ?? "busy",
              activeWorks: frame.active_works,
              lingeringPipeReaders: frame.lingering_pipe_readers,
            });
          }
        } else {
          resolve({ kind: "rejected", reason: "unexpected_frame" });
        }
      },
    });
    if (!gen.sendFrame({ op: "try_park", id: parkId, allow_lingering_pipes: false })) {
      gen.deletePending(parkId);
      cleanup();
      resolve({ kind: "rejected", reason: "send_failed" });
    }
  });

  if (reply.kind === "rejected") {
    onLifecycleEvent?.({
      type: "park_rejected",
      generation: gen.generation,
      pid: gen.pid,
      reason: reply.reason,
    });
    return {
      status: "rejected",
      reason: reply.reason,
      activeWorks: reply.activeWorks,
      lingeringPipeReaders: reply.lingeringPipeReaders,
    };
  }

  const ackMs = Math.max(0, Math.round(performance.now() - t0));
  const exitReport = await gen.terminate("accepted_park", nextId);
  if (exitReport.exitUnconfirmed) {
    onLifecycleEvent?.({
      type: "exit_unconfirmed",
      generation: gen.generation,
      pid: gen.pid,
      phase: "park",
    });
  } else {
    onParked(gen, reply.stats);
    onLifecycleEvent?.({
      type: "parked",
      generation: gen.generation,
      pid: gen.pid,
      idleMs,
      ackMs,
      closeMs: exitReport.closeMs,
      stats: reply.stats,
    });
  }
  return {
    status: "parked",
    generation: gen.generation,
    pid: gen.pid,
    ackMs,
    closeMs: exitReport.closeMs,
    exitUnconfirmed: exitReport.exitUnconfirmed,
    stats: reply.stats,
  };
}

export async function runClientTryPark(params: {
  unaryTransport: ExecdUnaryTransport;
  getCurrentGen: () => ExecdChildGeneration | undefined;
  isBlocked: () => boolean;
  getInFlightRequests: () => number;
  getActivitySeq: () => number;
  getLastDemandEndMonoMs: () => number | undefined;
  setParkingPromise: (p: Promise<ExecdTryParkOutcome> | undefined) => void;
  getParkingPromise: () => Promise<ExecdTryParkOutcome> | undefined;
  nextId: (prefix: string) => string;
  onParked: (gen: ExecdChildGeneration, stats?: ExecdStatsSnapshot) => void;
  onLifecycleEvent?: (event: ExecdLifecycleEvent) => void;
  expected?: {
    generation?: number;
    activitySeq?: number;
    stillEligible?: () => boolean;
  };
}): Promise<ExecdTryParkOutcome> {
  const initialGen = params.getCurrentGen();
  if (!initialGen || !initialGen.isRunning() || params.isBlocked()) {
    return { status: "skipped", reason: "not_running" };
  }
  if (initialGen.capabilities === undefined) {
    const ok = await ensureGenerationCapabilities(
      params.unaryTransport,
      params.getCurrentGen,
      initialGen,
    );
    if (!ok) return { status: "skipped", reason: "capability_probe_failed" };
  }
  // 关键同步区：最后一次条件重验与设置 parkingPromise 之间绝不插入 await。
  const gen = params.getCurrentGen();
  if (!gen || gen !== initialGen || !gen.isRunning() || params.isBlocked()) {
    return { status: "skipped", reason: "state_changed" };
  }
  if (!gen.supports("try_park")) return { status: "unsupported" };
  if (params.getInFlightRequests() > 0 || gen.pendingCount > 0) {
    return { status: "skipped", reason: "in_flight" };
  }
  const { expected } = params;
  if (expected?.generation !== undefined && gen.generation !== expected.generation) {
    return { status: "skipped", reason: "generation_mismatch" };
  }
  if (expected?.activitySeq !== undefined && params.getActivitySeq() !== expected.activitySeq) {
    return { status: "skipped", reason: "activity_changed" };
  }
  if (expected?.stillEligible && !expected.stillEligible()) {
    return { status: "skipped", reason: "ineligible" };
  }
  const lastEnd = params.getLastDemandEndMonoMs();
  const idleMs = lastEnd !== undefined ? Math.max(0, Math.round(performance.now() - lastEnd)) : 0;
  const parkPromise = executeGenerationParkHandshake({
    gen,
    idleMs,
    nextId: params.nextId,
    onParked: params.onParked,
    onLifecycleEvent: params.onLifecycleEvent,
  });
  params.setParkingPromise(parkPromise);
  try {
    return await parkPromise;
  } finally {
    if (params.getParkingPromise() === parkPromise) params.setParkingPromise(undefined);
  }
}
