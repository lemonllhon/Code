import { createMcpToolDisplay } from "../../tool/executor/result-display.js";
import { loadProjectPermissionRuleset } from "../../tool/executor/permission-rules-persistence.js";
import { resolveRuntimePermissionCapability } from "../../tool/executor/permission-capability.js";
import type {
  ExecutableToolCall,
  MessageId,
  PermissionBrokerResult,
  SessionEvent,
  ToolCall,
  ToolCallId,
  ToolDependency,
  ToolExecutionResult,
  ToolSchedule,
  TraceContext,
} from "../deps.js";
import {
  HookEventName,
  RewindScope,
  SessionEventType,
  getCurrentTraceContext,
  traceContextToLogContext,
} from "../deps.js";
import {
  WORKSPACE_CHECKPOINT_CONTENT_TYPE,
  createTurnCancelledError,
  findParallelGroupIndex,
  getFileMutationCheckpointCandidate,
  isResolvablePermissionBroker,
  isTurnCancellationError,
  recordTurnFileChange,
  stringifyWorkspaceCheckpointArtifact,
  throwIfTurnAborted,
} from "../helpers/index.js";
import { resolveRuntimeCapabilityContext } from "./streaming-tool-execution.js";
import type { AgentRuntimeInternal } from "../internal.js";
import type {
  ExecuteToolsOptions,
  ExecuteToolsResult,
  PermissionDecisionResult,
} from "../types.js";

export async function scheduleTools(
  this: AgentRuntimeInternal,
  toolCalls: ToolCall[],
): Promise<ToolSchedule> {
  const entries = toolCalls.map((call) => this.registry.get(call.name));
  const parallelMcp = entries.map((entry) => {
    const serverName = entry?.metadata.mcpPresentation?.serverName;
    return (
      !!serverName && this.config?.mcp?.servers?.[serverName]?.supportsParallelToolCalls === true
    );
  });
  const capabilityContext = resolveRuntimeCapabilityContext(this);
  // 根因：旧调度仅读静态 metadata 且仅对 parallelMcp 解析动态能力，致只读 Bash/Git/Memory/预放行 WebFetch 被串行。
  // 修复依据：统一按单次调用解析能力；规则预检仅解除调度屏障，执行前仍由 call-runner 二次权威鉴权。
  const capabilities = toolCalls.map((tc, index) =>
    entries[index]
      ? resolveRuntimePermissionCapability(entries[index], tc.input, capabilityContext)
      : undefined,
  );
  // 存在 PreToolUse 钩子时保留串行审批屏障，避免改参或拒绝前并发越界。
  const preToolHooksPossible =
    this.hookRunner && this.hookRunner.hasHooksFor?.(HookEventName.PreToolUse) !== false;
  const needsRulePrecheck = capabilities.map((capability, index) => {
    const entry = entries[index];
    if (!entry || !capability || preToolHooksPossible) return false;
    const effectiveNeedsApproval = capability.permission?.needsApproval ?? capability.needsApproval;
    const effectiveAlwaysAsk = capability.permission?.alwaysAsk ?? capability.alwaysAsk;
    if (
      effectiveNeedsApproval !== true ||
      effectiveAlwaysAsk ||
      capability.destructive ||
      entry.requiresUserInteraction ||
      capability.requiresUserInteraction ||
      entry.metadata.stopTurnOnSuccess
    ) {
      return false;
    }
    if (parallelMcp[index]) return true;
    const effectiveConcurrentSafe = capability.concurrentSafe ?? entry.metadata.concurrentSafe;
    return (
      !entry.metadata.mcpPresentation &&
      capability.readOnly === true &&
      effectiveConcurrentSafe === true
    );
  });
  const rules = needsRulePrecheck.some(Boolean)
    ? await loadProjectPermissionRuleset(this).catch(() => undefined)
    : undefined;
  const dependencies: ToolDependency[] = toolCalls.map((tc, index) => {
    const entry = entries[index];
    const capability = capabilities[index];
    if (!entry || !capability) {
      return {
        toolCallId: tc.id as ToolCallId,
        toolName: tc.name,
        dependsOn: [],
        concurrentSafe: false,
        globalBarrier: true,
      };
    }
    const sideEffectScope = capability.permission?.sideEffectScope ?? capability.sideEffectScope;
    const effectiveConcurrentSafe = capability.concurrentSafe ?? entry.metadata.concurrentSafe;
    const canSkipPrompt =
      rules !== undefined &&
      needsRulePrecheck[index] &&
      this.permissionService.checkPermission(
        {
          toolName: tc.name,
          input: tc.input,
          mode: this.getMode(),
          planEnabled: this.getPlanEnabled(),
          riskLevel: capability.riskLevel ?? entry.metadata.riskLevel,
          workingDirectory: this.workingDirectory,
        },
        capability,
        rules,
      ).decision === "allow";
    const resourceDomain =
      entry.metadata.name === "TodoWrite" || entry.metadata.name === "TodoRead"
        ? "session_todo"
        : sideEffectScope === "network"
          ? "network"
          : "workspace";
    return {
      toolCallId: tc.id as ToolCallId,
      toolName: tc.name,
      dependsOn: [],
      resourceDomain,
      readOnly:
        capability.readOnly === undefined
          ? undefined
          : capability.readOnly && sideEffectScope === "none",
      destructive: capability.destructive,
      concurrentSafe: effectiveConcurrentSafe,
      needsApproval: canSkipPrompt
        ? false
        : (capability.permission?.needsApproval ?? capability.needsApproval),
      alwaysAsk: capability.permission?.alwaysAsk ?? capability.alwaysAsk,
      requiresUserInteraction: entry.requiresUserInteraction ?? capability.requiresUserInteraction,
      stopTurnOnSuccess: entry.metadata.stopTurnOnSuccess,
      sideEffectScope,
    };
  });

  return this.toolScheduler.schedule(dependencies);
}

export async function executeTools(
  this: AgentRuntimeInternal,
  toolCalls: ToolCall[],
  schedule: ToolSchedule,
  options?: ExecuteToolsOptions,
): Promise<ExecuteToolsResult> {
  const executableCalls: ExecutableToolCall[] = toolCalls.map((tc) => ({
    // 会话调度到执行器的转换必须保留 adapter 的解析失败事实，避免占位 {} 被执行。
    ...(tc.inputError === undefined ? {} : { inputError: tc.inputError }),
    id: tc.id,
    name: tc.name,
    input: tc.input,
  }));
  const traceContext = options?.traceContext ?? getCurrentTraceContext() ?? this.rootTraceContext;
  const events: SessionEvent[] = [];

  this.logger?.debug("executeTools: executing schedule", {
    toolCalls: executableCalls.length,
    parallelGroups: schedule.parallelGroups.length,
  });

  const generator = this.executor.executeSchedule(executableCalls, schedule, {
    readBudget: options?.readBudget,
    sessionMemoryCommandId: options?.sessionMemoryCommandId,
    capabilityRequest: options?.capabilityRequest,
    onToolStart: options?.onToolStart,
    automationTurn: options?.automationTurn,
    manualSkillPolicy: options?.manualSkillPolicy,
    automationId: options?.automationId,
    signal: options?.signal,
    traceContext,
    subagentModelOverride: options?.subagentModelOverride,
    orchestration: options?.orchestration,
    model: options?.model,
  });
  let results: ToolExecutionResult[] = [];

  while (true) {
    const next = await generator.next();
    if (next.done) {
      results = next.value;
      break;
    }

    if (next.value.type === "batch_start") {
      continue;
    }

    if (next.value.type === "batch_complete") {
      const batchResults = next.value.results;
      const batchCompleteEvent = this.createEvent(
        SessionEventType.ToolBatchComplete,
        {
          toolCallIds: batchResults.map((result) => result.toolCallId as ToolCallId),
          successCount: batchResults.filter((result) => result.success).length,
          errorCount: batchResults.filter((result) => !result.success).length,
        },
        traceContext,
      );
      await this.appendEvent(batchCompleteEvent, traceContext);
      events.push(batchCompleteEvent);
    }
  }

  this.logger?.debug("executeTools: completed", { resultCount: results.length });
  return { results, events };
}

export async function emitToolScheduledEvents(
  this: AgentRuntimeInternal,
  toolCalls: ToolCall[],
  schedule: ToolSchedule,
  assistantMessageId: MessageId,
  traceContext: TraceContext,
): Promise<SessionEvent[]> {
  const events: SessionEvent[] = [];
  const toolCallById = new Map(toolCalls.map((toolCall) => [toolCall.id, toolCall]));

  for (const item of schedule.items) {
    const toolCall = toolCallById.get(item.toolCallId as string);
    if (!toolCall) continue;
    if (toolCall.name.trim().length === 0) {
      // 把空名投影成普通字符串再发 scheduled 事件，会与合法同名工具发生身份碰撞。
      // 空名只需要 registry-miss result 完成模型恢复，不建立产品工具生命周期。
      continue;
    }
    const event = this.createEvent(
      SessionEventType.ToolCallScheduled,
      {
        toolCallId: item.toolCallId,
        assistantMessageId,
        toolName: toolCall.name,
        input: toolCall.input,
        dependencies: item.dependencies,
        parallelGroupIndex: findParallelGroupIndex(schedule, item.toolCallId),
        canRunParallel: item.canRunParallel,
        // MCP 名称来自 registry discovery，在 scheduled 阶段携带以覆盖全生命周期展示。
        display: createMcpToolDisplay(this.registry.getMetadata(toolCall.name)?.mcpPresentation),
        schedule: {
          parallelGroups: schedule.parallelGroups,
          executionOrder: schedule.executionOrder,
        },
      },
      traceContext,
    );
    await this.appendEvent(event, traceContext);
    events.push(event);
  }

  return events;
}

export async function emitFileMutationCheckpoint(
  this: AgentRuntimeInternal,
  options: {
    abortSignal?: AbortSignal;
    events: SessionEvent[];
    messageId: MessageId;
    result: ToolExecutionResult;
    toolMessageId?: MessageId;
    traceContext: TraceContext;
  },
): Promise<void> {
  if (!this.artifactStore || !options.result.success) return;

  const candidate = getFileMutationCheckpointCandidate(options.result.output);
  if (!candidate) return;

  try {
    throwIfTurnAborted(options.abortSignal);
    const artifact = await this.artifactStore.writeToolResultArtifact(
      {
        sessionId: this.sessionId,
        turnId: options.traceContext.turnId,
        toolCallId: options.result.toolCallId,
        toolName: options.result.toolName,
        content: stringifyWorkspaceCheckpointArtifact(candidate, options.result),
        contentType: WORKSPACE_CHECKPOINT_CONTENT_TYPE,
        retention: "session",
        trace: options.traceContext,
      },
      { signal: options.abortSignal },
    );
    throwIfTurnAborted(options.abortSignal);

    const event = this.createEvent(
      SessionEventType.CheckpointCreated,
      {
        checkpointId: `checkpoint_${crypto.randomUUID()}`,
        messageId: options.messageId,
        targetMessageId: options.messageId,
        toolMessageId: options.toolMessageId,
        scope: RewindScope.Workspace,
        snapshotRef: artifact.uri,
        diffRef: artifact.uri,
        fileCount: candidate.files.length,
      },
      options.traceContext,
    );
    await this.appendEvent(event, options.traceContext);
    options.events.push(event);
    for (const file of candidate.files) {
      recordTurnFileChange(this.currentTurnFileChanges, {
        afterContent: file.content === null ? "" : file.content,
        beforeContent: file.originalFile,
        path: file.filePath,
        structuredPatch: file.structuredPatch,
        toolName: options.result.toolName,
      });
    }

    this.logger?.debug("Workspace checkpoint created", {
      ...traceContextToLogContext(options.traceContext),
      event: "checkpoint.created",
      fileCount: candidate.files.length,
      module: "core.runtime",
      status: "completed",
      toolCallId: options.result.toolCallId,
      toolName: options.result.toolName,
    });
  } catch (error) {
    if (isTurnCancellationError(error, options.abortSignal)) {
      throw createTurnCancelledError(error);
    }

    this.logger?.warn("Workspace checkpoint creation failed", {
      ...traceContextToLogContext(options.traceContext),
      errorMessage: error instanceof Error ? error.message : String(error),
      event: "checkpoint.create.failed",
      filePath: candidate.filePath,
      module: "core.runtime",
      status: "failed",
      toolCallId: options.result.toolCallId,
      toolName: options.result.toolName,
    });
  }
}

export async function emitPermissionRequest(
  this: AgentRuntimeInternal,
  toolCallId: ToolCallId,
  toolName: string,
  riskLevel: string,
): Promise<void> {
  const traceContext = getCurrentTraceContext() ?? this.rootTraceContext;
  const event = this.createEvent(
    SessionEventType.PermissionRequested,
    {
      toolCallId,
      toolName,
      riskLevel: riskLevel as "low" | "medium" | "high" | "critical",
      reason: `Tool ${toolName} requires approval`,
      input: {},
    },
    traceContext,
  );
  await this.appendEvent(event, traceContext);
}

export async function resolvePermission(
  this: AgentRuntimeInternal,
  toolCallId: ToolCallId,
  decision: PermissionDecisionResult,
): Promise<void> {
  const brokerResult: PermissionBrokerResult = {
    decision: decision.allowed ? "allow" : "deny",
    reason: decision.reason,
    modifiedInput: decision.modifiedInput,
    permissionUpdates: decision.permissionUpdates,
    resolvedAt: new Date(),
  };

  if (isResolvablePermissionBroker(this.permissionBroker)) {
    const resolved = this.permissionBroker.resolvePermission(toolCallId, brokerResult);
    if (resolved) return;
  }

  const traceContext = getCurrentTraceContext() ?? this.rootTraceContext;
  const event = this.createEvent(
    SessionEventType.PermissionResolved,
    {
      toolCallId,
      decision: brokerResult.decision,
      reason: brokerResult.reason,
      modifiedInput: brokerResult.modifiedInput,
    },
    traceContext,
  );
  await this.appendEvent(event, traceContext);
}
