import type { ToolExecutionResult, TraceContext } from "../deps.js";
import type { UsageStorePort } from "@lcode/contracts";
import type { AgentRuntimeInternal } from "../internal.js";

export async function recordToolUsageFromResult(
  runtime: AgentRuntimeInternal,
  result: ToolExecutionResult,
  traceContext: TraceContext,
): Promise<void> {
  const usageStore = usageStoreFor(runtime);
  if (!usageStore) return;

  const metadata = runtime.registry.get(result.toolName)?.metadata;
  const outputBytes = outputSizeBytes(result);
  const errorType = result.error?.type;
  const startedAt = result.startedAt.getTime();
  const completedAt = result.completedAt.getTime();
  const wallDurationMs = Math.max(0, completedAt - startedAt);
  const commandDetail =
    result.performance?.detail?.kind === "command" ? result.performance.detail.command : undefined;
  // 根因：原实现硬编码 firstOutputAt = completedAt 与 timeToFirstOutputMs = completedAt - startedAt，
  // 忽略了命令执行器已记录的 command.firstOutputMs，且会把 0 字节静默命令伪造为“结束瞬间首输出”。
  // 修复依据：命令工具优先采用 command.firstOutputMs（钳制在 [0, wallDurationMs]），
  // 0 字节静默命令保持 undefined；短命令（未触发轮询但确有输出字节）与非命令工具回退完成时刻。
  const commandFirstOutputMs =
    commandDetail &&
    typeof commandDetail.firstOutputMs === "number" &&
    Number.isFinite(commandDetail.firstOutputMs)
      ? Math.min(Math.max(0, Math.trunc(commandDetail.firstOutputMs)), wallDurationMs)
      : undefined;
  const commandHasOutput =
    commandDetail !== undefined
      ? commandDetail.outputBytes !== undefined
        ? commandDetail.outputBytes > 0
        : (outputBytes ?? 0) > 0
      : true;
  const timeToFirstOutputMs = commandDetail
    ? (commandFirstOutputMs ?? (commandHasOutput ? wallDurationMs : undefined))
    : wallDurationMs;
  const firstOutputAt =
    timeToFirstOutputMs !== undefined ? startedAt + timeToFirstOutputMs : undefined;

  try {
    await usageStore.upsertToolUsage({
      id: toolUsageId(runtime.sessionId, result.toolCallId),
      sessionID: runtime.sessionId,
      turnID: traceContext.turnId,
      traceID: traceContext.traceId,
      toolCallID: result.toolCallId,
      toolName: result.toolName,
      sideEffectScope: metadata?.sideEffectScope,
      readOnly: metadata?.readOnly,
      destructive: metadata?.destructive,
      approvalStatus: "none",
      status: result.success ? "completed" : "error",
      startedAt,
      firstOutputAt,
      completedAt,
      durationMs: result.durationMs,
      exitCode: commandDetail?.exitCode,
      timeToFirstOutputMs,
      outputBytes,
      truncated: result.serialization?.truncated,
      retryCount: 0,
      retryable: false,
      cancelledByUser: errorType?.includes("cancel") ?? false,
      errorType,
      errorMessage: result.error?.message,
    });
  } catch (error) {
    // 结果路径的 SQLite Usage 写入没有旁路保护，磁盘/锁异常会阻断后续
    // Tool Result 持久化与模型续跑；观测失败绝不能改变 Agent 业务语义。
    runtime.logger?.warn("Usage tool fact write failed", {
      errorMessage: error instanceof Error ? error.message : String(error),
      event: "usage.tool.write.failed",
      module: "core.runtime",
      status: "failed",
      toolCallId: result.toolCallId,
      traceId: traceContext.traceId,
      turnId: traceContext.turnId,
    });
  }
}

function usageStoreFor(runtime: AgentRuntimeInternal): UsageStorePort | undefined {
  const candidate = runtime.sessionStore as Partial<UsageStorePort> | undefined;
  return candidate?.recordModelUsage &&
    candidate.upsertTurnUsage &&
    candidate.upsertToolUsage &&
    candidate.pruneUsage
    ? (candidate as UsageStorePort)
    : undefined;
}

function toolUsageId(sessionId: string, toolCallId: string): string {
  return `usage_tool_${sessionId}_${toolCallId}`;
}

function outputSizeBytes(result: ToolExecutionResult): number | undefined {
  if (result.serialization) return result.serialization.returnedBytes;
  if (typeof result.output === "string") {
    return new TextEncoder().encode(result.output).length;
  }
  return undefined;
}
