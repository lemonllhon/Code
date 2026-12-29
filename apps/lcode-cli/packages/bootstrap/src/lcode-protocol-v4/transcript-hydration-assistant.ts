// Transcript → SessionEvent 合成（「reduce(transcript) ≡ reduce(events)」）。
//
// 动机：v4 投影是事件溯源，但部分历史突变（纯对话 fork 复制 message 不复制 event、
// rewind 截断只动 message 库）会让 session 的事件日志无法覆盖可见 transcript。冷订阅
// hydration 从事件日志重建拿不到这些历史（「fork-child 历史」）。
//
// 本模块把 message 库的 transcript 反向合成为 reducer 能消费的 SessionEvent 序列——
// 从而复用整套 ProductProjection 归约逻辑，不必再写一份 message→row 的平行归约器。
// 合成事件是「视图重建」用途：只需产出与真实事件流「归约等价」的最小序列。
// v4 冷恢复只能重放 ProductProjection 认识的事件；如果 transcript 里的
// tool/reasoning/subagent/compact part 不反向合成，重启后历史可见运行态会从快照里消失。
import { isPreservedToolDeferral, TODO_REVIEW_REQUIRED } from "@lcode/shared";
import type { MessagePart, MessageWithParts } from "@lcode/contracts";

import { parseCompletedToolPartMetadata, SessionEventType } from "@lcode/contracts";

import { shouldHideInvalidToolCallFromProduct } from "../tool-call-product-visibility.js";

import {
  type PushEvent,
  type AssistantSynthesisState,
  type TurnResultForHydration,
} from "./transcript-hydration-types.js";

import {
  subagentInfoFromToolPart,
  synthesizeSubagentLifecycle,
  subagentStatusFromToolPart,
  synthesizeSubtaskPart,
} from "./transcript-hydration-subagents.js";

import {
  isPersistedAssistantCancellation,
  isPersistedStreamRecoveryDiscard,
} from "./transcript-hydration-errors.js";

import {
  messageCreatedAtMs,
  normalizeTurnResult,
  reasoningTimeBounds,
  toolPartTimeBounds,
} from "./transcript-hydration-values.js";

import { synthesizeGoalVerificationPart } from "./transcript-hydration-goal.js";

import { synthesizeCompactPart } from "./transcript-hydration-compact.js";

const REASONING_EVENTS_PER_PART = 3;

function toolPartStartMs(part: Extract<MessagePart, { type: "tool" }>): number | undefined {
  return "time" in part.state && typeof part.state.time.start === "number"
    ? part.state.time.start
    : undefined;
}

/**
 * 根因：修复前的运行时会在流式阶段先落盘安全只读 tool part，再在流结束后落盘 reasoning/text，
 * 导致旧库中同一 assistant message 出现 tool(seq=1) 早于 reasoning/text(seq=2,3) 的倒置。
 * 修复依据：不改写原数据库，仅在冷恢复视图合成前把显式携带 `time.start < earliestToolStartMs`
 * 的 reasoning/text 按原相对顺序前置到首个 tool 之前；无时间戳或更晚的跨工具片段保持原序。
 */
function orderLegacyInvertedAssistantParts(parts: readonly MessagePart[]): readonly MessagePart[] {
  const firstToolIndex = parts.findIndex((part) => part.type === "tool");
  if (firstToolIndex === -1) return parts;
  let earliestToolStartMs: number | undefined;
  for (let index = firstToolIndex; index < parts.length; index += 1) {
    const part = parts[index]!;
    if (part.type !== "tool") continue;
    const startMs = toolPartStartMs(part);
    if (
      startMs !== undefined &&
      (earliestToolStartMs === undefined || startMs < earliestToolStartMs)
    ) {
      earliestToolStartMs = startMs;
    }
  }
  if (earliestToolStartMs === undefined) return parts;
  const lifted: MessagePart[] = [];
  const trailing: MessagePart[] = [];
  for (let index = firstToolIndex; index < parts.length; index += 1) {
    const part = parts[index]!;
    if (
      (part.type === "reasoning" || part.type === "text") &&
      typeof part.time?.start === "number" &&
      part.time.start < earliestToolStartMs
    ) {
      lifted.push(part);
    } else {
      trailing.push(part);
    }
  }
  if (lifted.length === 0) return parts;
  return [...parts.slice(0, firstToolIndex), ...lifted, ...trailing];
}

function stableToolSchedule(toolCallId: string) {
  return {
    executionOrder: [toolCallId],
    parallelGroups: [[toolCallId]],
  };
}

function synthesizeTextPart(
  part: Extract<MessagePart, { type: "text" }>,
  assistantMessageId: string,
  assistantMessageCreatedAtMs: number | undefined,
  push: PushEvent,
  turnId: string,
): void {
  if (part.ignored === true || part.text.length === 0) return;
  push(
    SessionEventType.ModelStreaming,
    {
      kind: "text_start",
      delta: "",
      done: false,
      assistantMessageId,
      partId: part.id,
    },
    turnId,
    // cold 合成事件不能统一用“首条消息时间 + seq”：刷新后
    // assistant 动作栏会把不同历史回复显示成接近同一时间。text row 创建时必须
    // 保留所属 transcript assistant message 的真实创建时间；事件顺序仍由 seq 裁决。
    assistantMessageCreatedAtMs,
  );
  push(
    SessionEventType.ModelStreaming,
    {
      kind: "text_delta",
      delta: part.text,
      done: false,
      assistantMessageId,
      partId: part.id,
    },
    turnId,
  );
  push(
    SessionEventType.ModelStreaming,
    { kind: "text_end", delta: "", done: false, partId: part.id },
    turnId,
  );
}

function synthesizeReasoningPart(
  part: Extract<MessagePart, { type: "reasoning" }>,
  assistantMessageId: string,
  push: PushEvent,
  turnId: string,
  representedPartCount = 1,
): void {
  if (part.text.length === 0) return;
  // 原因：冷恢复此前丢弃 reasoning part.time，导致历史思考行无法还原真实耗时。
  const bounds = reasoningTimeBounds([part]);
  push(
    SessionEventType.ModelStreaming,
    { kind: "reasoning_start", delta: "", done: false, assistantMessageId, partId: part.id },
    turnId,
    bounds?.start,
  );
  push(
    SessionEventType.ModelStreaming,
    { kind: "reasoning_delta", delta: part.text, done: false, partId: part.id },
    turnId,
  );
  push(
    SessionEventType.ModelStreaming,
    { kind: "reasoning_end", delta: "", done: false, partId: part.id },
    turnId,
    bounds?.end,
    representedPartCount * REASONING_EVENTS_PER_PART - (REASONING_EVENTS_PER_PART - 1),
  );
}

function synthesizeToolPart(
  part: Extract<MessagePart, { type: "tool" }>,
  assistantMessageId: string,
  push: PushEvent,
  turnId: string,
): AssistantSynthesisState {
  if (shouldHideInvalidToolCallFromProduct(part.tool, part.metadata)) {
    // footprint 过滤只决定是否需要补事件，不能阻止实际合成；这里必须在事件源头
    // 跳过带原始空名 metadata 的恢复 part，避免 cold hydration 重新物化工具行。
    return { resultType: "success", toolCallCount: 0 };
  }
  const toolCallId = part.callID;
  const persistedMetadata = parseCompletedToolPartMetadata(
    "metadata" in part.state ? part.state.metadata : part.metadata,
  );
  // 原因：冷恢复未透传 tool part.state.time，多轮老会话的工具行退回整段会话首条消息时间，
  // 导致时刻菜单 elapsed(createdAt, turn.startedAt) 全为 undefined、左侧时间列空白。
  const timeBounds = toolPartTimeBounds(part);
  push(
    SessionEventType.ToolCallScheduled,
    {
      toolCallId,
      assistantMessageId,
      toolName: part.tool,
      input: part.state.input,
      ...(persistedMetadata?.display ? { display: persistedMetadata.display } : {}),
      schedule: stableToolSchedule(toolCallId),
    },
    turnId,
    timeBounds?.start,
  );

  const started =
    part.state.status === "running" ||
    part.state.status === "completed" ||
    // 待办专用步骤在工具派发前就拒绝了调用，冷恢复不能凭错误记录合成“已启动”。
    (part.state.status === "error" && part.state.metadata?.errorType !== TODO_REVIEW_REQUIRED);
  if (started) {
    push(
      SessionEventType.ToolCallStarted,
      {
        toolCallId,
        toolName: part.tool,
        ...(persistedMetadata?.display ? { display: persistedMetadata.display } : {}),
        startedAt: new Date(timeBounds?.start ?? 0),
      },
      turnId,
      timeBounds?.start,
    );
  }

  const subagentInfo = subagentInfoFromToolPart(part);
  if (subagentInfo && started) {
    synthesizeSubagentLifecycle(subagentInfo, subagentStatusFromToolPart(part), push, turnId);
  }

  if (part.state.status === "completed") {
    push(
      SessionEventType.ToolCallResult,
      {
        toolCallId,
        duration: Math.max(0, part.state.time.end - part.state.time.start),
        result: {
          success: true,
          content: part.state.output,
          ...(persistedMetadata?.display ? { display: persistedMetadata.display } : {}),
        },
      },
      turnId,
      timeBounds?.end,
    );
    return { resultType: "success", toolCallCount: 1 };
  }

  if (part.state.status === "error") {
    push(
      SessionEventType.ToolCallResult,
      {
        toolCallId,
        duration: Math.max(0, part.state.time.end - part.state.time.start),
        result: {
          success: false,
          content: part.state.error,
          error: {
            type: isPreservedToolDeferral(part.state.metadata?.errorType)
              ? part.state.metadata.errorType
              : "fault.runtime.toolFailed",
            message: part.state.error,
          },
        },
      },
      turnId,
      timeBounds?.end,
    );
    return { resultType: "success", toolCallCount: 1 };
  }

  // CLI 重启后无法证明历史 pending/running 工具仍在运行，不能把
  // active work / stop 按钮复活；让 TurnComplete(cancelled) 统一收口成只读历史。
  return { resultType: "cancelled", toolCallCount: 1 };
}

// preface 轮开轮门槛：只含 model_change/session_fork 宿主等不可渲染内容的 assistant
// 消息不开轮，避免合成出只有「已工作」壳的空轮。
export function assistantMessageHasSynthesizableContent(message: MessageWithParts): boolean {
  return message.parts.some((part) => {
    switch (part.type) {
      case "text":
        return part.ignored !== true && part.text.length > 0;
      case "reasoning":
        return part.text.length > 0;
      case "tool":
        return !shouldHideInvalidToolCallFromProduct(part.tool, part.metadata);
      case "subtask":
      case "compaction":
        return true;
      case "timeline":
        return (
          part.timelineType === "context_compaction" || part.timelineType === "goal_verification"
        );
      default:
        return false;
    }
  });
}

export function synthesizeAssistantParts(
  message: MessageWithParts,
  emittedCompactOperations: Set<string>,
  durableCompactPartsByOperation: ReadonlyMap<string, Extract<MessagePart, { type: "compaction" }>>,
  emittedGoalVerifications: Set<string>,
  push: PushEvent,
  turnId: string,
): AssistantSynthesisState {
  let resultType: TurnResultForHydration =
    message.info.role === "assistant" && message.info.error
      ? isPersistedAssistantCancellation(message.info.error)
        ? "cancelled"
        : isPersistedStreamRecoveryDiscard(message.info.error)
          ? "success"
          : "error_during_execution"
      : message.info.role === "assistant" && message.info.time.completed === undefined
        ? // 进程退出可能只持久化 step-start/partial，却没有 assistant error；
          // 旧 cold hydration 默认 success，伪造正常 TurnComplete 并让异常 Worked 被收起。
          "cancelled"
        : "success";
  let toolCallCount = 0;
  const reasoningParts: Extract<MessagePart, { type: "reasoning" }>[] = [];
  const flushReasoning = () => {
    const first = reasoningParts[0];
    if (!first) return;
    const mergedTime = reasoningTimeBounds(reasoningParts) ?? first.time;
    // UI 虽已合并行，但每个词仍合成三条事件，publisher 会反复编码增长的完整
    // 思考行，实测大历史恢复耗时数秒。仅折叠展示事件，原 parts 与签名保持原样。
    synthesizeReasoningPart(
      { ...first, ...(mergedTime ? { time: mergedTime } : {}), text: reasoningParts.map((part) => part.text).join("") },
      String(message.info.id),
      push,
      turnId,
      reasoningParts.length,
    );
    reasoningParts.length = 0;
  };
  for (const part of orderLegacyInvertedAssistantParts(message.parts)) {
    if (part.type === "reasoning") {
      if (part.text.length > 0) reasoningParts.push(part);
      continue;
    }
    flushReasoning();
    switch (part.type) {
      case "text":
        synthesizeTextPart(
          part,
          String(message.info.id),
          messageCreatedAtMs(message),
          push,
          turnId,
        );
        break;
      case "tool": {
        const state = synthesizeToolPart(part, String(message.info.id), push, turnId);
        toolCallCount += state.toolCallCount;
        resultType = normalizeTurnResult(resultType, state.resultType);
        break;
      }
      case "timeline":
        if (synthesizeGoalVerificationPart(part, emittedGoalVerifications, push, turnId)) {
          break;
        }
        synthesizeCompactPart(
          part,
          emittedCompactOperations,
          durableCompactPartsByOperation,
          push,
          turnId,
        );
        break;
      case "compaction":
        synthesizeCompactPart(
          part,
          emittedCompactOperations,
          durableCompactPartsByOperation,
          push,
          turnId,
        );
        break;
      case "subtask":
        synthesizeSubtaskPart(part, push, turnId);
        break;
      default:
        break;
    }
  }
  flushReasoning();
  const assistantFeedback = message.info.metadata?.assistantFeedback;
  if (assistantFeedback === "like" || assistantFeedback === "dislike") {
    push(
      SessionEventType.AssistantFeedbackUpdated,
      { entityId: String(message.info.id), feedback: assistantFeedback },
      turnId,
    );
  }
  return { resultType, toolCallCount };
}
