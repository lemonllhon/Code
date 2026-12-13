import { callExecdUnary, type ExecdUnaryTransport } from "./execd-client-rpc.js";
import type {
  ExecdPongResponse,
  ExecdTrimCacheParams,
  ExecdTrimCacheResponse,
} from "./execd-lifecycle.types.js";

export function callExecdPing(
  transport: ExecdUnaryTransport,
  signal?: AbortSignal,
): Promise<ExecdPongResponse | undefined> {
  if (!transport.isRunning()) return Promise.resolve(undefined);
  return callExecdUnary<ExecdPongResponse>(
    transport,
    "ping",
    (id) => ({ op: "ping", id }),
    (frame) =>
      frame.event === "pong"
        ? {
            protocolVersion: frame.protocol_version,
            version: frame.version,
            pid: frame.pid,
            platform: frame.platform,
            cacheGeneration: frame.cache_generation,
            cacheBytes: frame.cache_bytes,
            maxCacheBytes: frame.max_cache_bytes ?? 0,
            capabilities: Array.isArray(frame.capabilities)
              ? frame.capabilities.filter((c): c is string => typeof c === "string")
              : [],
            activeWorks: typeof frame.active_works === "number" ? frame.active_works : 0,
            lingeringPipeReaders:
              typeof frame.lingering_pipe_readers === "number" ? frame.lingering_pipe_readers : 0,
          }
        : undefined,
    { signal },
  );
}

export function callExecdTrimCache(
  transport: ExecdUnaryTransport,
  params: ExecdTrimCacheParams,
  signal?: AbortSignal,
): Promise<ExecdTrimCacheResponse | undefined> {
  if (!transport.isRunning()) return Promise.resolve(undefined);
  return callExecdUnary<ExecdTrimCacheResponse>(
    transport,
    "trim",
    (id) => ({
      op: "trim_cache",
      id,
      target_file_bytes: Math.max(0, Math.trunc(params.targetFileBytes)),
      ...(params.dropTrees ? { drop_trees: true } : {}),
      ...(params.dropOutlines ? { drop_outlines: true } : {}),
      ...(params.stopWatchers ? { stop_watchers: true } : {}),
    }),
    (frame) =>
      frame.event === "trim_cache_completed"
        ? {
            freedFileBytes: frame.freed_file_bytes,
            remainingFileBytes: frame.remaining_file_bytes,
            ...(typeof frame.remaining_files === "number"
              ? { remainingFiles: frame.remaining_files }
              : {}),
            remainingTrees: frame.remaining_trees,
            remainingOutlines: frame.remaining_outlines,
            activeWatchers: frame.active_watchers,
            generation: frame.generation,
          }
        : undefined,
    { signal },
  );
}
