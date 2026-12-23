import { classifyStreamingToolDomain, executeDuringStream } from "./streaming-tool-execution.js";
/* eslint-disable max-lines -- streaming tool ledger 与失败恢复安全性必须在同一 coordinator 内判定。 */
import { readModelFailureDisposition, type DiscardedStreamOutput } from "@lcode/contracts";
import { TurnMachineImpl } from "../deps.js";
import type { MessageId, Model, ModelToolCall, ToolCallId, TraceContext } from "../deps.js";
import { emitStreamingToolLedgerUpdate } from "../helpers/index.js";
import type { AgentRuntimeInternal } from "../internal.js";
import type { StreamedToolExecutionResult } from "../types.js";
import { createSyntheticStreamedToolResult } from "./streaming-tool-synthetic-result.js";
import {
  beginStreamRecoveryAttempt,
  emitStreamRecoveryRetryEvents,
  emitStreamRecoveryStarted,
  hasStreamRecoveryBudget,
  isRetryableStreamRecoveryFailure,
  recoverPartialAssistantOutputFailure,
} from "./streaming-recovery.js";
import { executeToolCallsForModelStep } from "./turn-tools.js";
import { recordModelHistoryRound, type RegularTurnLoopState } from "./turn-loop-state.js";
import { createRuntimeAssistantEntry } from "../../agent/message-history.js";
import { commitTurnRequestEntries } from "./turn-output-token-continuation.js";

const STREAMING_TOOL_CANCEL_DRAIN_TIMEOUT_MS = 250;

interface StreamingToolCoordinator {
  accept(toolCall: ModelToolCall): void;
  abandon(reason: "cancelled" | "model_failed"): Promise<void>;
  drain(toolCalls: readonly ModelToolCall[]): Promise<StreamedToolExecutionResult[]>;
  recordReasoningDelta(text: string): void;
  recordDiscardedOutput(output: DiscardedStreamOutput): void;
  recordTextDelta(text: string): void;
  recoverFromModelFailure(
    error: unknown,
    assistantCreatedAt: number,
    options?: { allowProviderFailover?: boolean; failedRequestId?: string },
  ): Promise<{
    failoverSafe: boolean;
    providerExecutionUnconfirmed?: boolean;
    providerFailoverOverrideUsed: boolean;
    recovered: boolean;
  }>;
}

export function createStreamingToolCoordinator(
  runtime: AgentRuntimeInternal,
  state: RegularTurnLoopState,
  options: {
    assistantMessageId: MessageId;
    model: Model;
    traceContext: TraceContext;
  },
): StreamingToolCoordinator {
  const abortController = new AbortController();
  const handles = new Map<string, Promise<StreamedToolExecutionResult | undefined>>();
  const capabilityRequest = state.capabilityRequest;
  const acceptedToolCalls = new Map<string, ModelToolCall>();
  let discardedReasoningBytes = 0;
  let discardedTextBytes = 0;
  let bufferedOutput: DiscardedStreamOutput | undefined;
  let providerExecutedToolObserved = false;
  let workspaceStreamingOpen = true;
  let todoStreamingOpen = true;
  let closed = false;

  const abortOnTurnCancel = () => abortController.abort();
  if (state.turnAbortSignal.aborted) abortOnTurnCancel();
  state.turnAbortSignal.addEventListener("abort", abortOnTurnCancel, { once: true });

  return {
    accept(toolCall) {
      // 根因：maxTurns 收口步或 automation 达上限时 tools=[]，但流式提前执行器此前未拦截，
      // 模型幻觉出的只读工具会在流中启动并留下孤立句柄与卡死的 running 工具项。
      // 修复依据：在本地终止态直接拒绝接收任何流式工具调用。
      if (
        closed ||
        abortController.signal.aborted ||
        state.maxTurnsWrapUpActive === true ||
        state.automationCreateLimitReached === true
      ) {
        return;
      }
      // model.ts 已完成 runtime admission。这里必须保留空名原值，使正常 finish
      // 走 end-of-stream registry miss，同时让 finish 前断流保留 synthetic interrupted error。
      const normalizedToolCall = { ...toolCall };
      if (normalizedToolCall.providerExecuted) {
        providerExecutedToolObserved = true;
        workspaceStreamingOpen = false;
        todoStreamingOpen = false;
        return;
      }
      if (acceptedToolCalls.has(normalizedToolCall.id)) return;
      acceptedToolCalls.set(normalizedToolCall.id, normalizedToolCall);
      const streamingDomain = classifyStreamingToolDomain(runtime, normalizedToolCall);
      if (streamingDomain === "todo_exclusive") {
        // TodoWrite 只写 session-local 清单：只阻止后续 TodoRead 越序提前读，
        // 不关闭工作区 Read/Grep/Glob 的流式提前执行；TodoWrite 自身仍待 finish 后执行。
        todoStreamingOpen = false;
        return;
      }
      if (streamingDomain === "barrier") {
        // 后置 Read 不能越过尚未执行的 Write/交互/未知能力，避免读取旧状态。
        workspaceStreamingOpen = false;
        todoStreamingOpen = false;
        return;
      }
      if (streamingDomain === "todo_shared" && !todoStreamingOpen) return;
      if (streamingDomain === "workspace_shared" && !workspaceStreamingOpen) return;
      if (handles.has(normalizedToolCall.id)) return;
      const promise = executeDuringStream(runtime, state, {
        capabilityRequest,
        abortSignal: abortController.signal,
        assistantMessageId: options.assistantMessageId,
        // model admission 已去重；只读工具可能先落盘，序号必须来自全部本地声明。
        declarationIndex: acceptedToolCalls.size - 1,
        model: options.model,
        toolCall: normalizedToolCall,
        traceContext: options.traceContext,
      }).catch(async (error) => {
        if (abortController.signal.aborted) return undefined;
        runtime.logger?.warn("Streaming tool execution fell back to end-of-stream execution", {
          error: error instanceof Error ? error.message : String(error),
          event: "tool.streaming.execution_failed",
          module: "core.runtime",
          status: "failed",
          toolCallId: normalizedToolCall.id,
          toolName: normalizedToolCall.name,
        });
        return undefined;
      });
      handles.set(normalizedToolCall.id, promise);
    },

    async abandon(reason) {
      closed = true;
      abortController.abort();
      const status = reason === "cancelled" ? "tool_cancelled" : "tool_abandoned";
      await Promise.all(
        Array.from(acceptedToolCalls.values()).map((toolCall) =>
          emitStreamingToolLedgerUpdate(runtime, state.events, options.traceContext, {
            assistantMessageId: options.assistantMessageId,
            toolCall: {
              id: toolCall.id as ToolCallId,
              input: toolCall.input,
              name: toolCall.name,
            },
            status,
            executionTiming: "during_stream",
            blockedReason: reason,
          }),
        ),
      );
      await raceWithTimeout(
        Promise.allSettled(handles.values()),
        STREAMING_TOOL_CANCEL_DRAIN_TIMEOUT_MS,
      );
      state.turnAbortSignal.removeEventListener("abort", abortOnTurnCancel);
    },

    async drain(toolCalls) {
      closed = true;
      const keptIds = new Set(toolCalls.map((toolCall) => toolCall.id));
      const orphanHandles: Promise<StreamedToolExecutionResult | undefined>[] = [];
      for (const [id, handle] of handles.entries()) {
        if (!keptIds.has(id)) orphanHandles.push(handle);
      }
      if (orphanHandles.length > 0) {
        abortController.abort();
        await raceWithTimeout(
          Promise.allSettled(orphanHandles),
          STREAMING_TOOL_CANCEL_DRAIN_TIMEOUT_MS,
        );
      }
      const results: StreamedToolExecutionResult[] = [];
      for (const toolCall of toolCalls) {
        const handle = handles.get(toolCall.id);
        if (!handle) continue;
        const result = await handle;
        if (result) results.push(result);
      }
      state.turnAbortSignal.removeEventListener("abort", abortOnTurnCancel);
      return results;
    },

    recordReasoningDelta(text) {
      discardedReasoningBytes += new TextEncoder().encode(text).byteLength;
    },

    recordTextDelta(text) {
      discardedTextBytes += new TextEncoder().encode(text).byteLength;
    },

    recordDiscardedOutput(output) {
      if (closed || abortController.signal.aborted) return;
      bufferedOutput = output;
      providerExecutedToolObserved ||= output.providerExecutionObserved;
    },

    async recoverFromModelFailure(error, assistantCreatedAt, recoveryOptions = {}) {
      // 暂存的推理可能挡住后续远端工具。即使已有可见正文或本地调用，也不能
      // 越过远端副作用和明确的重试裁决，靠错误文案或切换供应商重新派发。
      if (
        bufferedOutput &&
        (providerExecutedToolObserved || readModelFailureDisposition(error) !== "retryable")
      ) {
        return {
          failoverSafe: false,
          providerExecutionUnconfirmed: providerExecutedToolObserved,
          providerFailoverOverrideUsed: false,
          recovered: false,
        };
      }
      if (
        state.turnAbortSignal.aborted ||
        !hasStreamRecoveryBudget(state, runtime.config?.subagentRequestRetries)
      ) {
        return {
          // 恢复预算耗尽时无法再收口 in-flight handle；即使 promise 恰好已完成，也不能
          // 在没有 ledger 结果的情况下假定工具未执行，跨供应商会有重复副作用风险。
          failoverSafe: !providerExecutedToolObserved && handles.size === 0,
          providerFailoverOverrideUsed: false,
          recovered: false,
        };
      }
      const recoveryEventOptions = {
        ...options,
        ...(recoveryOptions.failedRequestId
          ? { failedRequestId: recoveryOptions.failedRequestId }
          : {}),
      };
      // 已越过 Runner 重试边界的片段可能全部留在脱敏缓冲，尚未触发 Core 的 delta 回调。
      const discarded = {
        discardedReasoningBytes: discardedReasoningBytes + (bufferedOutput?.reasoningBytes ?? 0),
        discardedTextBytes: discardedTextBytes + (bufferedOutput?.textBytes ?? 0),
      };
      if (acceptedToolCalls.size === 0) {
        // provider-executed 工具没有本地 ledger 可供幂等恢复。此时只允许原有的同供应商
        // retryable 恢复，不能借 failover override 把非重试错误转成一次旧供应商重投。
        const allowProviderFailover =
          recoveryOptions.allowProviderFailover === true && !providerExecutedToolObserved;
        const recovered = await recoverPartialAssistantOutputFailure({
          allowProviderFailover,
          abortController,
          assistantCreatedAt,
          ...discarded,
          error,
          options: recoveryEventOptions,
          runtime,
          state,
          turnAbortListener: abortOnTurnCancel,
        });
        return {
          failoverSafe: !providerExecutedToolObserved,
          providerFailoverOverrideUsed:
            recovered === true && allowProviderFailover && !isRetryableStreamRecoveryFailure(error),
          recovered,
        };
      }
      abortController.abort();
      const recoveryAttempt = beginStreamRecoveryAttempt(
        state,
        runtime.config?.subagentRequestRetries,
      );
      const toolCalls = Array.from(acceptedToolCalls.values());
      const settledResults = await collectCompletedResults(handles, toolCalls);
      const settledResultById = new Map(
        settledResults.map((result) => [result.toolCallId, result]),
      );
      const streamedToolResults = toolCalls.map(
        (toolCall) =>
          settledResultById.get(toolCall.id as ToolCallId) ??
          createSyntheticStreamedToolResult(
            toolCall,
            handles.has(toolCall.id) ? "unknown_execution_state" : "not_executed",
          ),
      );
      const hasUnknownToolExecution = toolCalls.some(
        (toolCall) => handles.has(toolCall.id) && !settledResultById.has(toolCall.id as ToolCallId),
      );
      await emitStreamRecoveryStarted(runtime, state, recoveryEventOptions, error, recoveryAttempt);
      state.modelResponse = "";
      state.modelStepCount += 1;
      recordModelHistoryRound(state);
      state.toolCallCount += streamedToolResults.length;
      // 合并修复：恢复请求依赖 assistant tool-call 与随后 tool result 成对出现。
      // 因此必须同步推进本轮 request history，不能只更新 canonical history。
      commitTurnRequestEntries(runtime, state.turnRequestState, [
        createRuntimeAssistantEntry("", toolCalls, undefined, options.model),
      ]);
      state.turnMachine = new TurnMachineImpl(state.turnMachine.receiveModelResponse(""));
      await executeToolCallsForModelStep.call(runtime, state, {
        assistantCreatedAt,
        assistantMessageId: options.assistantMessageId,
        modelTraceContext: options.traceContext,
        result: {
          finishReason: "tool-calls",
          providerMetadata: { recoveredFromStreamFailure: true },
          text: "",
          toolCalls,
          usage: {},
        },
        streamedToolResults,
        toolCalls,
      });
      await emitStreamRecoveryRetryEvents(runtime, state, recoveryEventOptions, {
        ...recoveryAttempt,
        ...discarded,
        reason: "latest_committed_tool_result",
        toolCallIds: streamedToolResults.map((result) => result.toolCallId),
      });
      state.turnAbortSignal.removeEventListener("abort", abortOnTurnCancel);
      return {
        failoverSafe: !providerExecutedToolObserved && !hasUnknownToolExecution,
        providerFailoverOverrideUsed: false,
        recovered: true,
      };
    },
  };
}

async function raceWithTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T | undefined> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<undefined>((resolve) => {
        timeout = setTimeout(() => resolve(undefined), timeoutMs);
      }),
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

async function collectCompletedResults(
  handles: Map<string, Promise<StreamedToolExecutionResult | undefined>>,
  toolCalls: readonly ModelToolCall[],
): Promise<StreamedToolExecutionResult[]> {
  const settled = await Promise.all(
    toolCalls.map((toolCall) => {
      const handle = handles.get(toolCall.id);
      if (!handle) return undefined;
      return raceWithTimeout(
        handle.catch(() => undefined),
        STREAMING_TOOL_CANCEL_DRAIN_TIMEOUT_MS,
      );
    }),
  );
  return settled.filter((result): result is StreamedToolExecutionResult => result !== undefined);
}
