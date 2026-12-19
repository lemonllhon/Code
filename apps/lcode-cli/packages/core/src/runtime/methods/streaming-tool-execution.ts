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
import { resolveRuntimePermissionCapability } from "../../tool/executor/permission-capability.js";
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
    orchestration: state.orchestration,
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

export type StreamingToolDomain = "workspace_shared" | "todo_shared" | "todo_exclusive" | "barrier";

export function resolveRuntimeCapabilityContext(runtime: AgentRuntimeInternal) {
  const taskType = runtime.config?.taskType;
  return {
    bashShellSelection: runtime.config?.bashShellSelection,
    runtimeScope:
      taskType === "subagent_child" ||
      taskType === "workflow_child" ||
      taskType === "nested_workflow_child"
        ? ("subagent" as const)
        : ("main" as const),
    workingDirectory: runtime.workingDirectory,
    workspaceRoot: runtime.workspaceRoot,
  };
}

/**
 * 根因：旧逻辑仅按静态 metadata 判定流式准入，既排除了动态只读免审批工具（Git inspect /
 * 只读 POSIX Bash / MemoryReview 只读），又把 TodoWrite 误当成全局工作区屏障截断后续 Read。
 * 修复依据：复用既有 resolveRuntimePermissionCapability 做 per-call 判定，并将 session_todo
 * 域与 workspace 读写域解耦，TodoWrite 仅延后执行且只阻断后续 TodoRead 的流中提前执行。
 */
export function classifyStreamingToolDomain(
  runtime: AgentRuntimeInternal,
  toolCall: ModelToolCall,
): StreamingToolDomain {
  if (toolCall.providerExecuted) return "barrier";
  if (toolCall.inputError) return "barrier";
  if (toolCall.name.trim().length === 0) return "barrier";
  const entry = runtime.registry.get(toolCall.name);
  if (!entry) return "barrier";
  const capability = resolveRuntimePermissionCapability(
    entry,
    toolCall.input,
    resolveRuntimeCapabilityContext(runtime),
  );
  const sideEffectScope = capability.permission?.sideEffectScope ?? capability.sideEffectScope;
  const requiresUserInteraction =
    entry.requiresUserInteraction ?? capability.requiresUserInteraction;
  const needsApproval = capability.permission?.needsApproval ?? capability.needsApproval;
  const alwaysAsk = capability.permission?.alwaysAsk ?? capability.alwaysAsk;
  const concurrentSafe = capability.concurrentSafe ?? entry.metadata.concurrentSafe;

  if (
    entry.metadata.name === "TodoWrite" &&
    !capability.destructive &&
    !needsApproval &&
    !alwaysAsk &&
    !entry.metadata.stopTurnOnSuccess &&
    !requiresUserInteraction
  ) {
    return "todo_exclusive";
  }

  if (
    runtime.config.modelStreaming !== "on" ||
    (runtime.config.streamingToolExecution ?? "readOnly") === "off"
  ) {
    return "barrier";
  }

  const streamableReadOnly = Boolean(
    capability.readOnly &&
    concurrentSafe &&
    !capability.destructive &&
    !needsApproval &&
    !alwaysAsk &&
    !entry.metadata.stopTurnOnSuccess &&
    !requiresUserInteraction &&
    sideEffectScope === "none",
  );
  if (!streamableReadOnly) return "barrier";
  return entry.metadata.name === "TodoRead" ? "todo_shared" : "workspace_shared";
}

export function shouldExecuteToolDuringStream(
  runtime: AgentRuntimeInternal,
  toolCall: ModelToolCall,
): boolean {
  const domain = classifyStreamingToolDomain(runtime, toolCall);
  return domain === "workspace_shared" || domain === "todo_shared";
}
