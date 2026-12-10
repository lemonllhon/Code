import type { OutputTokenRejection } from "@lcode/adapters/model";
export { classifyOutputTokenRejection } from "@lcode/adapters/model";
import { MAX_OUTPUT_TOKEN_PROBE_CANDIDATE, type ModelOutputTokenDiscovery } from "@lcode/shared";

const START_TOKENS = 1024;
const MIN_PROBE_TOKENS = 16;
const MAX_ATTEMPTS = 8;
type Observation = "accepted" | OutputTokenRejection;

export async function measureOutputTokenRange(
  probe: (value: number) => Promise<Observation>,
  signal?: AbortSignal,
): Promise<ModelOutputTokenDiscovery> {
  let accepted = 0;
  let rejected: number | undefined;
  let reportedMaximum: number | undefined;
  let candidate = START_TOKENS;
  for (let attempt = 0; attempt < MAX_ATTEMPTS && !signal?.aborted; attempt += 1) {
    const outcome = await probe(candidate);
    if (signal?.aborted || outcome === "unknown") break;
    if (outcome === "accepted") accepted = candidate;
    else {
      rejected = candidate;
      if (
        typeof outcome === "object" &&
        outcome.reportedMaximum > accepted &&
        outcome.reportedMaximum < candidate
      )
        reportedMaximum = outcome.reportedMaximum;
    }
    // 明确数值只是选择下一候选的提示，仍测试 n 和 n+1 才会确认相邻边界。
    if (
      reportedMaximum &&
      reportedMaximum > accepted &&
      (rejected === undefined || reportedMaximum < rejected)
    ) {
      candidate = reportedMaximum;
    } else if (reportedMaximum === accepted && rejected !== undefined && rejected - accepted > 1) {
      candidate = accepted + 1;
      reportedMaximum = undefined;
    } else if (rejected === undefined) {
      if (candidate === MAX_OUTPUT_TOKEN_PROBE_CANDIDATE) break;
      candidate = Math.min(candidate * 4, MAX_OUTPUT_TOKEN_PROBE_CANDIDATE);
    } else {
      // 只有已经建立成功下界时，明确的范围错误才构成较高的失败边界。
      if (accepted === 0) {
        if (candidate === MIN_PROBE_TOKENS) break;
        candidate = Math.max(MIN_PROBE_TOKENS, Math.floor(candidate / 4));
      } else {
        if (rejected - accepted <= 1) break;
        candidate = accepted + Math.floor((rejected - accepted) / 2);
      }
    }
  }
  return accepted > 0
    ? {
        source: "measured",
        acceptedThrough: accepted,
        ...(rejected === undefined ? {} : { rejectedAt: rejected }),
      }
    : { source: "unknown" };
}
