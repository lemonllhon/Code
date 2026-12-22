import { SessionEventType, type SessionEvent } from "@lcode/contracts";

export interface ColdEventMergeDiagnostic {
  code:
    | "cold_merge.durable_event_suppressed"
    | "cold_merge.ambiguous_legacy_turn_preserved"
    | "cold_merge.settled_queue_event_suppressed"
    | "cold_merge.memory_boundary_preserved"
    | "cold_merge.non_product_event_suppressed"
    | "cold_merge.unclassified_event_preserved";
  count: number;
  eventTypes: Record<string, number>;
}

export const MEMORY_ONLY_EVENT_TYPES = new Set<string>([
  SessionEventType.SessionResumed,
  SessionEventType.SessionTitleUpdated,
  SessionEventType.SessionModeChanged,
  SessionEventType.ExecutionFailoverChanged,
  SessionEventType.PermissionRequested,
  SessionEventType.PermissionResolved,
  SessionEventType.PermissionDenied,
  SessionEventType.UserInputAutoResolutionUpdated,
  SessionEventType.BackgroundTaskStarted,
  SessionEventType.BackgroundTaskUpdated,
  SessionEventType.BackgroundTaskCompleted,
  SessionEventType.BackgroundTaskResultConsumed,
  // workflow run 进度：权威事实在 dwf_event journal 与内存事件里，durable transcript（message/part）
  // 从不合成它，所以它与 BackgroundTask* 同类——memory-only 权威。不分类的后果不是丢事件
  // （兜底分支同样保留），而是每次冷恢复刷一条 unclassified 诊断，把"真的漏了词汇表"这个
  // 信号淹掉。
  SessionEventType.DynamicWorkflowRunProgress,
  SessionEventType.TargetChanged,
  SessionEventType.RewindTriggered,
  // 冷 transcript 不会合成文件 checkpoint，活跃轮次的文件摘要仍使用原事件。
  SessionEventType.CheckpointCreated,
  // Workspace Hook 审批与准入门禁不写入 message/part transcript，仅存于内存事件流并参与 ProductProjection 归约。
  SessionEventType.WorkspaceHookReviewRequested,
  SessionEventType.WorkspaceHookReviewSettled,
  SessionEventType.WorkspaceHookReviewSuperseded,
  SessionEventType.WorkspaceHookAdmissionUpdated,
  // MicrocompactBoundary 驱动 usage.contextTrend，不从冷 transcript 合成。
  SessionEventType.MicrocompactBoundary,
]);

export const TRANSCRIPT_DERIVED_EVENT_TYPES = new Set<string>([
  SessionEventType.SessionCreated,
  SessionEventType.TurnStarted,
  SessionEventType.ModelRequest,
  SessionEventType.ModelSelected,
  SessionEventType.ModelStreaming,
  SessionEventType.ModelNetworkStatus,
  SessionEventType.ModelWaitPrepared,
  SessionEventType.ModelComplete,
  SessionEventType.AssistantFeedbackUpdated,
  SessionEventType.StreamRecoveryStarted,
  SessionEventType.StreamRecoveryTailDiscarded,
  SessionEventType.StreamRecoveryRetryStarted,
  SessionEventType.ToolCallScheduled,
  SessionEventType.ToolCallStarted,
  SessionEventType.ToolCallProgress,
  SessionEventType.ToolCallResult,
  SessionEventType.ToolCallError,
  SessionEventType.TurnComplete,
  SessionEventType.TurnError,
  SessionEventType.CompactStarted,
  SessionEventType.CompactCompleted,
  SessionEventType.CompactFailed,
  SessionEventType.TargetCompletionVerification,
  SessionEventType.SessionForked,
  SessionEventType.SubagentSpawned,
  SessionEventType.SubagentMessage,
  SessionEventType.SubagentStopped,
]);

/**
 * 根因：core 运行时落入 eventStore 的内部账本/批次边界事件不参与已完成轮次的 ProductProjection 归约，
 * 此前未建表导致每次三源冷合并将其追加到 trailingEvents 并刷出 unclassified_event_preserved 告警。
 * 修复依据：对已知非产品投影内部事件与历史保留枚举走 non_product_event_suppressed（debug 级），仅对真正未知的新事件保留 warn 兜底。
 */
export const NON_PRODUCT_EVENT_TYPES = new Set<string>([
  SessionEventType.ToolBatchComplete,
  SessionEventType.StreamingToolLedgerUpdated,
  SessionEventType.StreamRecoveryAnchorCreated,
  SessionEventType.StreamRecoveryAnchorSelected,
  SessionEventType.StreamRecoveryBlocked,
  SessionEventType.CompactBoundary,
  SessionEventType.ModelAnomalyWarning,
  SessionEventType.NetworkRequestStatus,
  SessionEventType.TurnSteerRejected,
  SessionEventType.SessionCompacted,
  SessionEventType.SessionEnded,
  SessionEventType.TurnInputReceived,
  SessionEventType.UserMessage,
  SessionEventType.AssistantMessage,
  SessionEventType.SystemMessage,
  SessionEventType.ModelError,
  SessionEventType.Interrupt,
  SessionEventType.Cancel,
  SessionEventType.Resume,
  SessionEventType.Error,
]);

export const HOOK_LIFECYCLE_EVENT_TYPES = new Set<string>([
  SessionEventType.HookRunStarted,
  SessionEventType.HookRunProgress,
  SessionEventType.HookRunCompleted,
  SessionEventType.HookRunFailed,
  SessionEventType.HookRunBlocked,
]);

export function recordDiagnostic(
  diagnostics: Map<ColdEventMergeDiagnostic["code"], ColdEventMergeDiagnostic>,
  code: ColdEventMergeDiagnostic["code"],
  event: SessionEvent,
): void {
  const existing = diagnostics.get(code);
  if (existing) {
    existing.count += 1;
    existing.eventTypes[event.type] = (existing.eventTypes[event.type] ?? 0) + 1;
    return;
  }
  diagnostics.set(code, {
    code,
    count: 1,
    eventTypes: { [event.type]: 1 },
  });
}

export function stringField(payload: unknown, key: string): string | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const value = (payload as Record<string, unknown>)[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

export function stringArrayField(payload: unknown, key: string): string[] {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return [];
  const value = (payload as Record<string, unknown>)[key];
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string" && item.length > 0)
    : [];
}

export function resequence(events: readonly SessionEvent[]): SessionEvent[] {
  return events.map((event, index) => ({ ...event, sequenceNumber: index + 1 }));
}
