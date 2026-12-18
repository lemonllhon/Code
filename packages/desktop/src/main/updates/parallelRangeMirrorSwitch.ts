import {
  cancelRangeBodyQuietly,
  throwIfRangeAborted,
  validate206Headers,
  type RangeCapableFetch,
  type RangeCapableResponse,
} from "./parallelRangeIo.js";

export const DEFAULT_SLOW_LINK_BYTES_PER_SEC = 100 * 1024;
export const DEFAULT_SLOW_LINK_WINDOW_MS = 15_000;
export const DEFAULT_MIRROR_PROBE_BYTES = 256 * 1024;
const PROBE_TIMEOUT_MS = 6_000;

export interface RangeMirrorSwitchOptions {
  slowBytesPerSec?: number;
  slowWindowMs?: number;
  probeBytes?: number;
  now?: () => number;
}

export interface RangeMirrorCoordinator {
  currentUrl(): string;
  candidateCount(): number;
  recordBytes(bytes: number): void;
  maybeSwitchOnSlowLink(signal: AbortSignal): Promise<boolean>;
  switchOnFailure(failedUrl: string): boolean;
}

function normalizeMirrorUrls(primary: string, fallbacks?: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of [primary, ...(fallbacks ?? [])]) {
    const trimmed = raw?.trim();
    if (!trimmed) continue;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") continue;
      if (!seen.has(parsed.href)) {
        seen.add(parsed.href);
        out.push(parsed.href);
      }
    } catch {
      continue;
    }
  }
  return out.length > 0 ? out : [primary];
}

/**
 * 协调 Updater Range 下载的龟速探测与备用镜像切换：
 * - 仅在持续低于 slowBytesPerSec 超过 slowWindowMs 时以 singleflight 方式探测下一镜像的 256 KiB Range；
 * - 校验 HTTP 206 + Content-Range，丢弃样本字节，确认备用链路更快时才切换，绝不破坏单调进度与 SHA-512 校验。
 */
export function createRangeMirrorCoordinator(params: {
  primaryUrl: string;
  fallbackUrls?: readonly string[];
  remoteTotalSize: number;
  fetcher: RangeCapableFetch;
  requestHeaders?: Record<string, string>;
  options?: RangeMirrorSwitchOptions;
}): RangeMirrorCoordinator {
  const urls = normalizeMirrorUrls(params.primaryUrl, params.fallbackUrls);
  const now = params.options?.now ?? Date.now;
  const slowBytesPerSec = params.options?.slowBytesPerSec ?? DEFAULT_SLOW_LINK_BYTES_PER_SEC;
  const slowWindowMs = params.options?.slowWindowMs ?? DEFAULT_SLOW_LINK_WINDOW_MS;
  const probeBytes = Math.min(
    params.options?.probeBytes ?? DEFAULT_MIRROR_PROBE_BYTES,
    Math.max(1, params.remoteTotalSize),
  );

  let activeIndex = 0;
  let windowStartMs = now();
  let windowBytes = 0;
  let inFlightProbe: Promise<boolean> | null = null;
  const triedIndexes = new Set<number>([0]);

  const resetWindow = () => {
    windowStartMs = now();
    windowBytes = 0;
  };

  const nextCandidateIndex = (): number | null => {
    for (let offset = 1; offset < urls.length; offset += 1) {
      const idx = (activeIndex + offset) % urls.length;
      if (!triedIndexes.has(idx)) return idx;
    }
    return null;
  };

  async function probeMirrorSpeed(
    candidateUrl: string,
    signal: AbortSignal,
  ): Promise<number | null> {
    const endInclusive = probeBytes - 1;
    const probeStart = now();
    const probeSignal = AbortSignal.any([signal, AbortSignal.timeout(PROBE_TIMEOUT_MS)]);
    try {
      const response = await params.fetcher(candidateUrl, {
        signal: probeSignal,
        headers: {
          ...params.requestHeaders,
          Range: `bytes=0-${endInclusive}`,
        },
      });
      try {
        validate206Headers(response, 0, endInclusive, params.remoteTotalSize);
      } catch {
        await cancelRangeBodyQuietly(response.body);
        return null;
      }
      let received = 0;
      for await (const chunk of response.body!) {
        received += chunk.byteLength;
        if (received >= probeBytes) break;
      }
      await cancelRangeBodyQuietly(response.body);
      if (received < probeBytes) return null;
      const elapsedSec = Math.max(0.001, (now() - probeStart) / 1000);
      return received / elapsedSec;
    } catch {
      return null;
    }
  }

  return {
    currentUrl: () => urls[activeIndex]!,
    candidateCount: () => urls.length,
    recordBytes(bytes: number) {
      if (bytes > 0) windowBytes += bytes;
    },
    switchOnFailure(failedUrl: string): boolean {
      if (urls[activeIndex] !== failedUrl) return true;
      const nextIdx = nextCandidateIndex();
      if (nextIdx === null) return false;
      activeIndex = nextIdx;
      triedIndexes.add(nextIdx);
      resetWindow();
      return true;
    },
    async maybeSwitchOnSlowLink(signal: AbortSignal): Promise<boolean> {
      if (urls.length < 2) return false;
      const elapsedMs = now() - windowStartMs;
      if (elapsedMs < slowWindowMs) return false;
      const currentSpeed = windowBytes / Math.max(0.001, elapsedMs / 1000);
      if (currentSpeed >= slowBytesPerSec) {
        resetWindow();
        return false;
      }
      const nextIdx = nextCandidateIndex();
      if (nextIdx === null) return false;
      if (inFlightProbe) return inFlightProbe;
      inFlightProbe = (async () => {
        try {
          const probeSpeed = await probeMirrorSpeed(urls[nextIdx]!, signal);
          if (probeSpeed !== null && probeSpeed > Math.max(currentSpeed * 1.25, slowBytesPerSec)) {
            activeIndex = nextIdx;
            triedIndexes.add(nextIdx);
            resetWindow();
            return true;
          }
          // 本次探测未胜出则记入已探，避免死循环重复探测同一慢镜像
          triedIndexes.add(nextIdx);
          resetWindow();
          return false;
        } finally {
          inFlightProbe = null;
        }
      })();
      return inFlightProbe;
    },
  };
}

export async function fetchWithMirrorFailover(params: {
  mirror: RangeMirrorCoordinator;
  fetcher: RangeCapableFetch;
  signal: AbortSignal;
  headers?: Record<string, string>;
}): Promise<RangeCapableResponse> {
  const { mirror, fetcher, signal, headers } = params;
  for (;;) {
    const activeUrl = mirror.currentUrl();
    try {
      const res = await fetcher(activeUrl, { signal, ...(headers ? { headers } : {}) });
      if (res.ok && res.body) return res;
      await cancelRangeBodyQuietly(res.body);
      if (!mirror.switchOnFailure(activeUrl)) {
        throw new Error(
          `Update artifact download failed: HTTP ${res.status} ${res.statusText}`.trim(),
        );
      }
    } catch (err) {
      throwIfRangeAborted(signal);
      if (!mirror.switchOnFailure(activeUrl)) throw err;
    }
  }
}
