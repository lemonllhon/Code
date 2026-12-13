import type { Logger } from "@lcode/contracts";
import type { TextStreamPart, ToolSet } from "ai";
import type { AiSdkStreamTextResult } from "./runner-runtime.js";
import type { ModelStatusContext } from "./runner-status.js";

const STREAM_ATTEMPT_CLEANUP_TIMEOUT_MS = 1_000;

// 根因：WHATWG ReadableStreamAsyncIterator 在底层流已报错或被 attemptAbortController 中止后，
// 调用 iterator.return() 会直接复抛原流错误或中止原因，旧逻辑一律记为二次清理失败 warn。
// 修复依据：与已上报主错误或本次 abort 原因同源的回声拒绝不再误报，仅独立二次清理故障继续发 warn。
function isEchoedPrimaryOrAbortError(
  reason: unknown,
  primaryError: unknown,
  abortReason: unknown,
): boolean {
  if (reason !== undefined && (reason === primaryError || reason === abortReason)) return true;
  const reasonMessage = reason instanceof Error ? reason.message : undefined;
  if (!reasonMessage) return false;
  if (primaryError instanceof Error && primaryError.message === reasonMessage) return true;
  if (abortReason instanceof Error && abortReason.message === reasonMessage) return true;
  if (
    abortReason !== undefined &&
    reason instanceof Error &&
    (reason.name === "AbortError" ||
      reasonMessage === "Model stream attempt ended before natural EOF." ||
      reasonMessage === "Model stream attempt yielded before its retry.")
  ) {
    return true;
  }
  return false;
}

export async function closeStreamIteratorBestEffort(
  streamIterator: AsyncIterator<TextStreamPart<ToolSet>> | undefined,
  options: {
    abortReason?: unknown;
    attempt: number;
    logger?: Logger;
    primaryError?: unknown;
    result?: AiSdkStreamTextResult;
    statusContext?: Pick<
      ModelStatusContext,
      "requestId" | "queryId" | "sessionId" | "turnId" | "traceId"
    >;
  },
): Promise<void> {
  const cleanupOperations: Array<{ name: string; promise: Promise<unknown> }> = [];
  if (streamIterator?.return) {
    cleanupOperations.push({
      name: "iterator.return",
      promise: Promise.resolve().then(() => streamIterator.return?.()),
    });
  }
  if (options.result?.consumeStream) {
    cleanupOperations.push({
      name: "result.consumeStream",
      // AI SDK fullStream getter 会 tee 并把另一支保存在 baseStream；
      // 只等待外层 iterator.return() 仍可能让底层 reader/连接槽继续被保留。
      promise: Promise.resolve().then(() => options.result?.consumeStream()),
    });
  }
  if (cleanupOperations.length === 0) return;

  let timeout: ReturnType<typeof setTimeout> | undefined;
  const outcome = await Promise.race([
    Promise.allSettled(cleanupOperations.map((operation) => operation.promise)).then((results) => ({
      results,
      type: "settled" as const,
    })),
    new Promise<{ type: "timed_out" }>((resolve) => {
      timeout = setTimeout(() => resolve({ type: "timed_out" }), STREAM_ATTEMPT_CLEANUP_TIMEOUT_MS);
    }),
  ]);
  if (timeout !== undefined) clearTimeout(timeout);
  const { queryId, requestId, sessionId, traceId, turnId } = options.statusContext ?? {};
  // cleanup 是次生结果，沿用原请求关联字段，便于与本轮首个断流错误配对。
  const logContext = { attempt: options.attempt, queryId, requestId, sessionId, traceId, turnId };

  if (outcome.type === "timed_out") {
    options.logger?.warn("Model stream attempt cleanup timed out", {
      ...logContext,
      cleanupOperations: cleanupOperations.map((operation) => operation.name),
      event: "model.stream_attempt_cleanup.timeout",
      status: "waiting",
      timeoutMs: STREAM_ATTEMPT_CLEANUP_TIMEOUT_MS,
    });
    return;
  }

  const failures = outcome.results.flatMap((result, index) =>
    result.status === "rejected" &&
    !isEchoedPrimaryOrAbortError(result.reason, options.primaryError, options.abortReason)
      ? [
          {
            errorMessage:
              result.reason instanceof Error ? result.reason.message : String(result.reason),
            operation: cleanupOperations[index]?.name,
          },
        ]
      : [],
  );
  if (failures.length > 0) {
    // 异步清理失败或超时只能降级告警，不能覆盖原始 provider/retry 错误。
    options.logger?.warn("Model stream attempt cleanup failed", {
      ...logContext,
      event: "model.stream_attempt_cleanup.failed",
      failures,
      status: "failed",
    });
  }
}
