import { getHeapStatistics } from "node:v8";

export const RUNTIME_MEMORY_SAMPLE_PREFIX = "[lcode-runtime-memory] ";
const sources = {
  readReturnedChars: 0,
  readPeakChars: 0,
  searchReturnedBytes: 0,
  searchPeakBytes: 0,
};
export interface RuntimeMemorySample {
  version: 1;
  pid: number;
  at: number;
  rssBytes: number;
  heapUsedBytes: number;
  heapLimitBytes: number;
  externalBytes: number;
  arrayBufferBytes: number;
  sources: typeof sources;
}
export function recordRuntimeMemoryCost(source: "read" | "search", size: number): void {
  if (!Number.isSafeInteger(size) || size < 0) return;
  if (source === "read") {
    sources.readReturnedChars = Math.min(Number.MAX_SAFE_INTEGER, sources.readReturnedChars + size);
    sources.readPeakChars = Math.max(sources.readPeakChars, size);
  } else {
    sources.searchReturnedBytes = Math.min(
      Number.MAX_SAFE_INTEGER,
      sources.searchReturnedBytes + size,
    );
    sources.searchPeakBytes = Math.max(sources.searchPeakBytes, size);
  }
}
export function collectRuntimeMemorySample(): RuntimeMemorySample {
  const memory = process.memoryUsage();
  return {
    version: 1,
    pid: process.pid,
    at: Date.now(),
    rssBytes: memory.rss,
    heapUsedBytes: memory.heapUsed,
    heapLimitBytes: getHeapStatistics().heap_size_limit,
    externalBytes: memory.external,
    arrayBufferBytes: memory.arrayBuffers,
    sources: { ...sources },
  };
}
export function parseRuntimeMemorySample(line: string): RuntimeMemorySample | undefined {
  if (!line.startsWith(RUNTIME_MEMORY_SAMPLE_PREFIX) || line.length > 4096) return undefined;
  try {
    const sample = JSON.parse(
      line.slice(RUNTIME_MEMORY_SAMPLE_PREFIX.length),
    ) as RuntimeMemorySample;
    const numeric = [
      sample.pid,
      sample.at,
      sample.rssBytes,
      sample.heapUsedBytes,
      sample.heapLimitBytes,
      sample.externalBytes,
      sample.arrayBufferBytes,
    ];
    if (
      sample.version !== 1 ||
      !sample.sources ||
      !numeric.every((value) => Number.isSafeInteger(value) && value >= 0)
    )
      return undefined;
    const cost = Object.fromEntries(
      Object.keys(sources).map((key) => [key, sample.sources[key as keyof typeof sources]]),
    ) as typeof sources;
    if (!Object.values(cost).every((value) => Number.isSafeInteger(value) && value >= 0))
      return undefined;
    // 只投影白名单数字，不能借采样旁路透传第三方文本或环境变量。
    return {
      version: 1,
      pid: sample.pid,
      at: sample.at,
      rssBytes: sample.rssBytes,
      heapUsedBytes: sample.heapUsedBytes,
      heapLimitBytes: sample.heapLimitBytes,
      externalBytes: sample.externalBytes,
      arrayBufferBytes: sample.arrayBufferBytes,
      sources: cost,
    };
  } catch {
    return undefined;
  }
}
export function installRuntimeMemoryTelemetry(writeLine: (line: string) => void): () => void {
  let lastAt = 0,
    lastBucket = "";
  const sample = () => {
    try {
      const value = collectRuntimeMemorySample();
      const bucket = `${Math.floor(value.rssBytes / 16 / 1024 / 1024)}:${Math.floor(value.heapUsedBytes / 16 / 1024 / 1024)}`;
      if (bucket === lastBucket && value.at - lastAt < 60_000) return;
      lastAt = value.at;
      lastBucket = bucket;
      writeLine(RUNTIME_MEMORY_SAMPLE_PREFIX + JSON.stringify(value) + "\n");
    } catch {
      /* 观测失败不能中断会话或触发诊断递归。 */
    }
  };
  sample();
  const timer = setInterval(sample, 5_000);
  timer.unref();
  return () => clearInterval(timer);
}
