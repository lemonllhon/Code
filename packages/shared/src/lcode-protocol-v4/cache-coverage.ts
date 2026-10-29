import { z } from "zod";

const counter = z.number().int().nonnegative();
export const cacheMetricCoverageSchema = z.object({
  reportedRequests: counter,
  unreportedRequests: counter,
  legacyUnknownRequests: counter,
  legacyBaselineUnknown: z.boolean(),
});
export const cacheCoverageSchema = z.object({
  read: cacheMetricCoverageSchema,
  write: cacheMetricCoverageSchema,
});
export type CacheMetricCoverage = z.infer<typeof cacheMetricCoverageSchema>;
export type CacheCoverage = z.infer<typeof cacheCoverageSchema>;

export function markLegacyCacheBaseline(previous?: CacheCoverage): CacheCoverage {
  const metric = (value: CacheMetricCoverage | undefined): CacheMetricCoverage => ({
    reportedRequests: 0,
    unreportedRequests: 0,
    legacyUnknownRequests: 0,
    ...value,
    legacyBaselineUnknown: true,
  });
  return { read: metric(previous?.read), write: metric(previous?.write) };
}

type Usage = {
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  cacheReadTokensReported?: boolean;
  cacheWriteTokensReported?: boolean;
};

export function advanceCacheCoverage(
  previous: CacheCoverage | undefined,
  usage: Usage,
  legacyBaselineUnknown = false,
): CacheCoverage {
  const advance = (key: "read" | "write"): CacheMetricCoverage => {
    const value = key === "read" ? usage.cacheReadTokens : usage.cacheWriteTokens;
    const reported =
      key === "read" ? usage.cacheReadTokensReported : usage.cacheWriteTokensReported;
    const result = {
      reportedRequests: 0,
      unreportedRequests: 0,
      legacyUnknownRequests: 0,
      legacyBaselineUnknown,
      ...previous?.[key],
    };
    if (Number.isSafeInteger(value) && value! >= 0 && (reported === true || value! > 0))
      result.reportedRequests++;
    else if (reported === false) result.unreportedRequests++;
    else result.legacyUnknownRequests++;
    return result;
  };
  return { read: advance("read"), write: advance("write") };
}

/** Unknown zero is not evidence of no cache writes; positive incomplete totals are lower bounds. */
export function cacheMetricDisplay(
  value: number | undefined,
  coverage: CacheMetricCoverage | undefined,
): { value: number | null; partial: boolean } {
  const valid = Number.isSafeInteger(value) && value! >= 0;
  const complete =
    coverage &&
    coverage.reportedRequests > 0 &&
    coverage.unreportedRequests === 0 &&
    coverage.legacyUnknownRequests === 0 &&
    !coverage.legacyBaselineUnknown;
  return {
    value: valid && (value! > 0 || complete) ? value! : null,
    partial: valid && value! > 0 && !complete,
  };
}
