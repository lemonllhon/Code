// 模型完成的本会话用量、文件摘要与 Continue 资格；保留 usage 扩展字段。
// host 是 ProductProjection 原实例的窄借用视图；函数不持有副本或另建 owner。
import type { ProductProjectionState } from "./product-projection-state.js";
import {
  type SessionEvent,
  type ModelCompletePayload,
  type ModelRequestPayload,
  type ModelUsage,
  getModelUsageContextTokens,
} from "@lcode/contracts";
import {
  advanceCacheCoverage,
  memoryRecallItemsSchema,
  mergeContextTrend,
  type ConversationDelta,
} from "@lcode/shared/lcode-protocol-v4";
import { HYDRATION_TRACE_ID } from "./projection-state.js";
import { acceptsActiveModelEvent } from "./product-projection-model-recovery.js";
import { clearApiRetryAndNonCompactActivity } from "./product-projection-activity.js";
import { mergeMemoryRecallItems } from "./product-projection-memory.js";
import { turnIdOf, findRow } from "./product-projection-rows.js";
import {
  DIRECTORY_INSTRUCTION_MAX_SOURCES,
  appliedDirectoryInstructionsSchema,
} from "@lcode/shared";

type ModelCompleteHost = Pick<
  ProductProjectionState,
  | "snapshot"
  | "rowIndexById"
  | "outputContinuationTextRowId"
  | "streamingTextRowId"
  | "messageIdByRowId"
  | "entityIdByRowId"
  | "outputContinuationRowIdByMessageId"
  | "turnHeaderRowIdByTurnId"
  | "nonRewindableFileChangeTurnIds"
  | "productTurnIdByRuntimeTurnId"
  | "currentTurnId"
  | "contextWindowState"
>;

export function onModelPromptRequest(
  host: ModelCompleteHost,
  event: SessionEvent,
): ConversationDelta[] {
  const { promptInstruction, providerId, modelId, directoryInstructions, memoryRecallItems } =
    event.payload as ModelRequestPayload;
  const rules = appliedDirectoryInstructionsSchema.safeParse(directoryInstructions);
  const recalled = memoryRecallItemsSchema.safeParse(memoryRecallItems);
  if (promptInstruction === undefined && !rules.success && !recalled.success) return [];
  const id = host.turnHeaderRowIdByTurnId.get(turnIdOf(host, event));
  const row = id === undefined ? undefined : findRow(host, id);
  if (row?.kind !== "turnHeader") return [];
  const previous = row.promptRequests?.at(-1);
  const samePrompt =
    previous &&
    previous.providerId === providerId &&
    previous.modelId === modelId &&
    previous.instruction?.planId === promptInstruction?.planId &&
    previous.instruction?.version === promptInstruction?.version;
  const updatePrompt = promptInstruction !== undefined && !samePrompt;
  const updateRules = rules.success && rules.data.length > 0;
  const mergedMemoryRecall =
    recalled.success && recalled.data.length > 0
      ? mergeMemoryRecallItems(row.memoryRecall, recalled.data)
      : undefined;
  if (!updatePrompt && !updateRules && !mergedMemoryRecall) return [];
  const sources = updateRules ? [...(row.directoryInstructions ?? []), ...rules.data] : undefined;
  return [
    {
      op: "row.upserted",
      row: {
        ...row,
        ...(updatePrompt
          ? {
              promptRequests: [
                ...(row.promptRequests ?? []).slice(-19),
                { providerId, modelId, instruction: promptInstruction },
              ],
            }
          : {}),
        ...(sources
          ? { directoryInstructions: sources.slice(-DIRECTORY_INSTRUCTION_MAX_SOURCES) }
          : {}),
        ...(mergedMemoryRecall ? { memoryRecall: mergedMemoryRecall } : {}),
      },
    },
  ];
}

// 伪调用前的短句可能已经投影。只能替换本步的尾段，不能按空正文猜测应撤销哪一行。
function reconcileMarkupPrefix(
  host: ModelCompleteHost,
  event: SessionEvent,
  payload: ModelCompletePayload,
): ConversationDelta[] {
  const length = payload.rawToolMarkupPrefixLength;
  const id = payload.contextSample?.assistantMessageId;
  if (
    !length ||
    !Number.isSafeInteger(length) ||
    length < 0 ||
    !id ||
    !acceptsActiveModelEvent(host, event) ||
    String(event.sessionId) !== host.snapshot.sessionId
  )
    return [];
  const row = host.snapshot.rows.window.at(-1);
  if (
    row?.kind !== "assistantText" ||
    row.turnId !== turnIdOf(host, event) ||
    row.assistantResponseId !== id ||
    row.text.length < length
  )
    return [];
  if (host.streamingTextRowId === row.rowId) host.streamingTextRowId = null;
  const text = row.text.slice(0, -length) + payload.content;
  if (!text) {
    host.messageIdByRowId.delete(row.rowId);
    host.entityIdByRowId.delete(row.rowId);
    return [{ op: "row.removed", fromRowId: row.rowId }];
  }
  // 截断续写曾合并到同一行时，保留前一请求的正文与锚点。
  let assistantResponseId = id;
  if (!payload.content) {
    for (const [previous, rowId] of host.outputContinuationRowIdByMessageId) {
      if (rowId === row.rowId) assistantResponseId = previous;
    }
    host.messageIdByRowId.set(row.rowId, assistantResponseId);
    host.outputContinuationTextRowId = row.rowId;
  }
  return [{ op: "row.upserted", row: { ...row, assistantResponseId, text, state: "complete" } }];
}

export function onModelComplete(host: ModelCompleteHost, event: SessionEvent): ConversationDelta[] {
  const payload = event.payload as ModelCompletePayload;
  const retryClearDeltas = acceptsActiveModelEvent(host, event)
    ? clearApiRetryAndNonCompactActivity(host, { clearApiRetry: true, clearActivity: true })
    : [];
  // 与旧 reducer 同一裁决：只有主会话往返才能覆盖 context 水位。
  const isMainTurn =
    payload.querySource !== undefined
      ? payload.querySource === "main_turn"
      : payload.stopReason !== "tool_internal";
  if (isMainTurn) host.outputContinuationTextRowId = null;
  if (
    isMainTurn &&
    payload.stopReason?.trim().toLowerCase() === "length" &&
    payload.toolCallCount === 0
  ) {
    const lastVisibleRow = host.snapshot.rows.window.at(-1);
    if (
      lastVisibleRow?.kind === "assistantText" &&
      lastVisibleRow.turnId === turnIdOf(host, event) &&
      lastVisibleRow.state === "complete"
    ) {
      host.outputContinuationTextRowId = lastVisibleRow.rowId;
    }
  }
  // subagent ModelComplete 的 usage 仍不是主会话水位，但它携带的
  // fileChanges 是 child session 自己的 workspace 事实，必须独立投影到 child turn header。
  const supportsFileChangeSummary = isMainTurn || payload.querySource === "subagent";
  const deltas = reconcileMarkupPrefix(host, event, payload);
  if (supportsFileChangeSummary && payload.fileChanges && payload.fileChanges.files > 0) {
    const turnId = turnIdOf(host, event);
    if (payload.fileChanges.rewindable === false) {
      host.nonRewindableFileChangeTurnIds.add(turnId);
    } else {
      host.nonRewindableFileChangeTurnIds.delete(turnId);
    }
    const headerRowId = host.turnHeaderRowIdByTurnId.get(turnId);
    const headerRow = headerRowId !== undefined ? findRow(host, headerRowId) : undefined;
    if (headerRow?.kind === "turnHeader") {
      deltas.push({
        op: "row.upserted",
        row: {
          ...headerRow,
          fileChanges: {
            additions: payload.fileChanges.additions,
            deletions: payload.fileChanges.deletions,
            files: payload.fileChanges.files,
            state: "active",
          },
        },
      });
    }
  }
  // Bug 原因：子运行时使用 subagent/workflow_child 而非 main_turn，旧门禁将其
  // 所有完成用量丢弃。只给本会话事件记账，不把内部调用的窗口水位写回父会话。
  const isChildTurn =
    (payload.querySource === "subagent" || payload.querySource === "workflow_child") &&
    String(event.sessionId) === host.snapshot.sessionId;
  if (!isMainTurn && !isChildTurn) return [...deltas, ...retryClearDeltas];
  const usage = payload.usage as ModelUsage;
  const usedTokens = isMainTurn ? (getModelUsageContextTokens(usage) ?? 0) : 0;
  if (isMainTurn) host.contextWindowState.usedTokens = usedTokens;
  const maxTokens = payload.contextWindow ?? host.contextWindowState.maxTokens;
  const cumulative = host.snapshot.usage.cumulative;
  const sample = payload.contextSample;
  const sampleTokens = getModelUsageContextTokens(usage);
  const isCurrentSessionTurn =
    String(event.sessionId) === host.snapshot.sessionId &&
    (!host.contextWindowState.trendRewoundTurnId ||
      (host.currentTurnId !== host.contextWindowState.trendRewoundTurnId &&
        String(event.turnId) !== host.contextWindowState.trendRewoundTurnId)) &&
    (host.currentTurnId === null ||
      event.turnId === undefined ||
      String(event.turnId) === host.currentTurnId);
  const contextTrend =
    sample && sampleTokens !== undefined && isCurrentSessionTurn
      ? mergeContextTrend(host.snapshot.usage.contextTrend, [
          {
            id: `request:${sample.assistantMessageId}`,
            timestamp: event.timestamp.getTime(),
            kind: "request",
            tokenSource: "provider_usage",
            usedTokens: sampleTokens,
            ...(sample.contextPolicy ? { contextPolicy: sample.contextPolicy } : {}),
            ...(sample.privacy ? { privacy: sample.privacy } : {}),
            // payload 中的冻结窗口才是本次请求事实；不使用可能已切换的 projection 容量。
            maxTokens:
              payload.contextWindow &&
              Number.isFinite(payload.contextWindow) &&
              payload.contextWindow > 0
                ? payload.contextWindow
                : null,
            providerId: sample.providerId,
            modelId: sample.modelId,
            ...(event.turnId ? { turnId: String(event.turnId) } : {}),
          },
        ])
      : host.snapshot.usage.contextTrend;
  deltas.push({
    op: "state.updated",
    patch: {
      usage: {
        // usage 是键级替换；保留网络完成事实派生的请求均速，不让 ModelComplete 丢弃它。
        ...host.snapshot.usage,
        ...(String(event.traceId) !== HYDRATION_TRACE_ID
          ? {
              cacheCoverage: advanceCacheCoverage(
                host.snapshot.usage.cacheCoverage,
                usage,
                Object.values(cumulative).some((value) => value > 0),
              ),
            }
          : {}),
        ...(contextTrend ? { contextTrend } : {}),
        // Bug 原因：registry 已显式清除窗口时，缺少 contextWindow 的 ModelComplete
        // 过去会用 0 重建对象，破坏未知容量语义。token 继续在侧状态和累计值中更新。
        contextWindow: !isMainTurn
          ? host.snapshot.usage.contextWindow
          : maxTokens === null
            ? null
            : {
                usedTokens,
                maxTokens,
                autoCompactThresholdTokens:
                  sample?.contextPolicy?.enabled === false
                    ? null
                    : (sample?.contextPolicy?.thresholdTokens ??
                      host.snapshot.usage.contextWindow?.autoCompactThresholdTokens ??
                      null),
                ...(payload.cacheHit ? { cache: payload.cacheHit } : {}),
                ...(payload.contextUsageBreakdown && payload.contextUsageBreakdown.length > 0
                  ? { breakdown: payload.contextUsageBreakdown }
                  : {}),
              },
        cumulative: {
          inputTokens: cumulative.inputTokens + (usage.inputTokens ?? 0),
          outputTokens: cumulative.outputTokens + (usage.outputTokens ?? 0),
          cacheReadTokens: cumulative.cacheReadTokens + (usage.cacheReadTokens ?? 0),
          cacheWriteTokens: cumulative.cacheWriteTokens + (usage.cacheWriteTokens ?? 0),
        },
      },
    },
  });
  // ModelComplete 是缺少 network completed 事件时的成功兜底，不能让重试提示悬挂。
  deltas.push(...retryClearDeltas);
  return deltas;
}
