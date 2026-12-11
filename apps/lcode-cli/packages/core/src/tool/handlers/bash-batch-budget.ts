import type { BashBatchJobOutput, BashBatchOutput, ExecutionResult } from "@lcode/contracts";
import { distillCommandOutput } from "../distiller/index.js";
import { isSemanticNonErrorBashBatchExit } from "./bash-semantics.js";

export interface RawExecutedBatchJob {
  spec: {
    id: string;
    cmd: string;
  };
  skipped: boolean;
  result?: ExecutionResult;
  combinedRawText: string;
  stderrText: string;
}

export function finalizeBatchOutput(
  orderedRaw: readonly RawExecutedBatchJob[],
  budgetBytes: number,
  durationMs: number,
): BashBatchOutput {
  const preDistilled = orderedRaw.map((item) => {
    if (item.skipped || !item.result) {
      return {
        item,
        cleanOut: "",
        cleanErr: "",
        neededBytes: 0,
        weight: 0,
        failed: false,
      };
    }
    const res = item.result;
    const semanticOk = isSemanticNonErrorBashBatchExit(item.spec.cmd, res, item.stderrText);
    const failed =
      !semanticOk &&
      (res.status !== "completed" || (res.exitCode !== undefined && res.exitCode !== 0));
    const outDistilled = distillCommandOutput(item.combinedRawText, {
      minBytesToFoldPassingTests: 2_048,
      minContiguousPassingRun: 6,
    });
    const errDistilled = distillCommandOutput(item.stderrText, {
      minBytesToFoldPassingTests: 2_048,
      minContiguousPassingRun: 6,
    });
    const neededBytes =
      Buffer.byteLength(outDistilled.text, "utf8") + Buffer.byteLength(errDistilled.text, "utf8");
    return {
      item,
      cleanOut: outDistilled.text,
      cleanErr: errDistilled.text,
      neededBytes,
      weight: failed ? 2 : 1,
      failed,
    };
  });

  const allocations = allocateJobBudgets(
    preDistilled.map((d) => ({ neededBytes: d.neededBytes, weight: d.weight })),
    budgetBytes,
  );

  let succeededJobs = 0;
  let failedJobs = 0;
  let skippedJobs = 0;
  let anyCancelled = false;
  let totalOutputBytes = 0;
  let anyTruncated = false;

  const jobOutputs: BashBatchJobOutput[] = preDistilled.map((entry, idx) => {
    const { item } = entry;
    if (item.skipped || !item.result) {
      skippedJobs += 1;
      return {
        id: item.spec.id,
        command: item.spec.cmd,
        status: "skipped",
        durationMs: 0,
        stdout: "",
        stderr: "",
        truncated: false,
      };
    }

    const res = item.result;
    if (res.cancelled) anyCancelled = true;
    if (entry.failed) failedJobs += 1;
    else succeededJobs += 1;

    const jobCap = allocations[idx]!;
    const outBytes = Buffer.byteLength(entry.cleanOut, "utf8");
    const errBytes = Buffer.byteLength(entry.cleanErr, "utf8");
    // 原因：子任务总输出未超配额时不能再按 60% 裁剪 stderr（否则如 9B stdout + 69B stderr 也会把 stderr 误裁为 47B）；
    // 超配额时若 stdout 较小，将剩余配额让渡给 stderr，仅在双流均超限时维持 60% stderr / 40% stdout 优先级。
    const needsSlice = entry.neededBytes > jobCap;
    const errCap = needsSlice
      ? Math.min(errBytes, Math.max(Math.ceil(jobCap * 0.6), jobCap - outBytes))
      : errBytes;
    const errSliced = needsSlice
      ? distillCommandOutput(entry.cleanErr, { maxBytes: errCap, preserveTail: entry.failed })
      : { text: entry.cleanErr, truncated: false };
    const outCap = Math.max(0, jobCap - Buffer.byteLength(errSliced.text, "utf8"));
    const outSliced = needsSlice
      ? distillCommandOutput(entry.cleanOut, { maxBytes: outCap, preserveTail: entry.failed })
      : { text: entry.cleanOut, truncated: false };

    const jobTruncated =
      res.stdout.truncated || res.stderr.truncated || outSliced.truncated || errSliced.truncated;
    if (jobTruncated) anyTruncated = true;

    totalOutputBytes +=
      Buffer.byteLength(outSliced.text, "utf8") + Buffer.byteLength(errSliced.text, "utf8");

    const rawOutputPath = res.stdout.artifactPath ?? res.stderr.artifactPath;
    return {
      id: item.spec.id,
      command: item.spec.cmd,
      status: entry.failed
        ? res.status === "completed"
          ? "failed"
          : res.status
        : "completed",
      ...(res.exitCode !== undefined ? { exitCode: res.exitCode } : {}),
      durationMs: res.durationMs,
      stdout: outSliced.text,
      stderr: errSliced.text,
      truncated: jobTruncated,
      ...(rawOutputPath ? { rawOutputPath } : {}),
    };
  });

  const status: BashBatchOutput["status"] = anyCancelled
    ? "cancelled"
    : failedJobs === 0 && skippedJobs === 0
      ? "completed"
      : succeededJobs > 0
        ? "partial_failure"
        : "failed";

  return {
    status,
    totalJobs: jobOutputs.length,
    succeededJobs,
    failedJobs,
    skippedJobs,
    durationMs,
    totalOutputBytes,
    budgetBytes,
    truncated: anyTruncated,
    jobs: jobOutputs,
  };
}

function allocateJobBudgets(
  items: readonly { neededBytes: number; weight: number }[],
  totalBudget: number,
): number[] {
  const totalNeeded = items.reduce((acc, it) => acc + it.neededBytes, 0);
  if (totalNeeded <= totalBudget) {
    return items.map((it) => it.neededBytes);
  }
  const caps = Array.from<number>({ length: items.length }).fill(0);
  let remainingBudget = totalBudget;
  const unresolved = new Set<number>(
    items.map((it, idx) => (it.neededBytes > 0 ? idx : -1)).filter((i) => i >= 0),
  );

  while (unresolved.size > 0 && remainingBudget > 0) {
    const weightSum = [...unresolved].reduce(
      (acc, idx) => acc + Math.max(1, items[idx]!.weight),
      0,
    );
    let progressed = false;
    const activeIndices = Array.from(unresolved);
    for (const idx of activeIndices) {
      const share = Math.max(
        128,
        Math.floor((remainingBudget * Math.max(1, items[idx]!.weight)) / weightSum),
      );
      if (items[idx]!.neededBytes <= share) {
        caps[idx] = items[idx]!.neededBytes;
        remainingBudget = Math.max(0, remainingBudget - items[idx]!.neededBytes);
        unresolved.delete(idx);
        progressed = true;
      }
    }
    if (!progressed) {
      for (const idx of unresolved) {
        caps[idx] = Math.max(
          128,
          Math.floor((remainingBudget * Math.max(1, items[idx]!.weight)) / weightSum),
        );
      }
      break;
    }
  }
  return caps;
}
