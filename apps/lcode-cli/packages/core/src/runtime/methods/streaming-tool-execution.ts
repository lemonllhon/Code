import type {
  MessageId,
  Model,
  ModelToolCall,
  ToolCall,
  ToolCallId,
  TraceContext,
} from "../deps.js";
import { createPartId } from "../deps.js";
import {
  emitStreamingToolLedgerUpdate,
  requireRuntimeToolCallName,
  throwIfTurnAborted,
  toRecordInput,
} from "../helpers/index.js";
import type { AgentRuntimeInternal } from "../internal.js";
import type { StreamedToolExecutionResult } from "../types.js";
import { mcpToolPartMetadata } from "./tool-part-metadata.js";
import { persistPendingToolPart } from "./tool-part-persistence.js";
import {
  isAutomationMutationRestrictedTurn,
  type RegularTurnLoopState,
} from "./turn-loop-state.js";

export async function executeDuringStream(
  runtime: AgentRuntimeInternal,
  state: RegularTurnLoopState,
  options: {
    capabilityRequest?: import("../../tool/capability-exposure.js").CapabilityRequestSnapshot;
    abortSignal: AbortSignal;
    assistantMessageId: MessageId;
    declarationIndex: number;
    model: Model;
    toolCall: ModelToolCall;
    traceContext: TraceContext;
  },
): Promise<StreamedToolExecutionResult | undefined> {
  throwIfTurnAborted(state.turnAbortSignal);
  throwIfTurnAborted(options.abortSignal);
  const toolName = requireRuntimeToolCallName(options.toolCall, {
    logger: runtime.logger,
    model: options.model,
    source: "streamingToolCoordinator.executeDuringStream",
    traceContext: options.traceContext,
  });
  const toolCall: ToolCall = {
    ...(options.toolCall.inputError === undefined
      ? {}
      : { inputError: options.toolCall.inputError }),
    id: options.toolCall.id as ToolCallId,
    input: options.toolCall.input,
    name: toolName,
  };
  const partID = createPartId();
  const input = toRecordInput(toolCall.input);
  const metadata = mcpToolPartMetadata(
    runtime.registry.getMetadata(toolCall.name)?.mcpPresentation,
  );
  // during_stream 是 pending/running part 的首个 durable writer；若绕过
  // turn-tools 的 metadata 写入，Stop 发生在 drain 前时冷恢复只能退化成通用工具卡。
  await persistPendingToolPart(runtime, {
    assistantMessageId: options.assistantMessageId,
    declarationIndex: options.declarationIndex,
    input,
    metadata,
    model: options.model,
    partID,
    toolCall,
    traceContext: options.traceContext,
  });
  // 等待落盘或排队时可能已取消，旧步骤不能在终态后重新进入运行态。
  throwIfTurnAborted(options.abortSignal);
  await emitStreamingToolLedgerUpdate(runtime, state.events, options.traceContext, {
    assistantMessageId: options.assistantMessageId,
    toolCall,
    status: "tool_call_closed",
    executionTiming: "during_stream",
    input,
  });

  throwIfTurnAborted(options.abortSignal);
  const schedule = await runtime.scheduleTools([toolCall]);
  throwIfTurnAborted(options.abortSignal);
  const scheduledEvents = await runtime.emitToolScheduledEvents(
    [toolCall],
    schedule,
    options.assistantMessageId,
    options.traceContext,
  );
  state.events.push(...scheduledEvents);
  throwIfTurnAborted(options.abortSignal);
  await emitStreamingToolLedgerUpdate(runtime, state.events, options.traceContext, {
    assistantMessageId: options.assistantMessageId,
    toolCall,
    status: "tool_queued",
    executionTiming: "during_stream",
    input,
  });

  throwIfTurnAborted(options.abortSignal);
  const execution = await runtime.executeTools([toolCall], schedule, {
    readBudget: state.readBudget,
    capabilityRequest: options.capabilityRequest,
    subagentModelOverride: state.subagentModelOverride,
    model: state.model,
    automationTurn: isAutomationMutationRestrictedTurn(state),
    automationId: state.automationId,
    signal: options.abortSignal,
    traceContext: options.traceContext,
    onToolStart: async () => {
      throwIfTurnAborted(options.abortSignal);
      const startedAt = Date.now();
      await runtime.persistPart(
        {
          id: partID,
          sessionID: runtime.sessionId,
          messageID: options.assistantMessageId,
          type: "tool",
          callID: toolCall.id,
          declarationIndex: options.declarationIndex,
          tool: toolCall.name,
          state: {
            status: "running",
            input,
            title: toolCall.name,
            metadata: metadata ?? {},
            time: {
              start: startedAt,
            },
          },
        },
        options.traceContext,
      );
      throwIfTurnAborted(options.abortSignal);
      await emitStreamingToolLedgerUpdate(runtime, state.events, options.traceContext, {
        assistantMessageId: options.assistantMessageId,
        toolCall,
        status: "tool_started",
        executionTiming: "during_stream",
        input,
        startedAt: new Date(startedAt),
      });
    },
  });
  throwIfTurnAborted(options.abortSignal);
  state.events.push(...execution.events);
  const result = execution.results[0];
  if (!result) return undefined;
  return {
    input,
    ledgerRecorded: true,
    partID,
    result,
    toolCallId: toolCall.id as ToolCallId,
  };
}

export function shouldExecuteToolDuringStream(
  runtime: AgentRuntimeInternal,
  toolCall: ModelToolCall,
): boolean {
  if (toolCall.providerExecuted) return false;
  if (toolCall.inputError) return false;
  if (toolCall.name.trim().length === 0) return false;
  if (runtime.config.modelStreaming !== "on") return false;
  if ((runtime.config.streamingToolExecution ?? "readOnly") === "off") {
    return false;
  }
  const entry = runtime.registry.get(toolCall.name);
  if (!entry) return false;
  const metadata = entry.metadata;
  const sideEffectScope = entry.permission?.sideEffectScope ?? metadata.sideEffectScope;
  const requiresUserInteraction = entry.requiresUserInteraction ?? metadata.requiresUserInteraction;
  return (
    metadata.readOnly &&
    metadata.concurrentSafe &&
    !metadata.destructive &&
    !metadata.needsApproval &&
    !entry.permission?.needsApproval &&
    !entry.permission?.alwaysAsk &&
    !metadata.stopTurnOnSuccess &&
    !requiresUserInteraction &&
    sideEffectScope === "none"
  );
}
