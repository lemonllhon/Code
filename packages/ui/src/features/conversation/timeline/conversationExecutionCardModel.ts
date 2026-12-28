import {
  extractPlanStepsFromToolInput,
  extractPlanStepsFromToolOutput,
  isMainAgentToolProjectionSource,
  toolNonExecutionReason,
  type LCodePlanStep,
} from "@lcode/shared";
import type { ToolCallRow } from "@lcode/shared/lcode-protocol-v4";
import { resolveToolCallIdentity } from "@/features/tool-calls/model/toolIdentity.js";
import type { AssistantWorkRow, ConversationTurnFlowItem } from "./conversationTurnFlowItems.js";

export type ExecutionCardCategoryKey = "search" | "command" | "edit" | "git" | "agent";

export interface ExecutionCardCategoryCount {
  key: ExecutionCardCategoryKey;
  count: number;
}

export interface ConversationExecutionCardSummary {
  totalSteps: number;
  completedSteps: number;
  categories: readonly ExecutionCardCategoryCount[];
  planSteps: readonly LCodePlanStep[];
  activePhaseTitle?: string;
}

const CATEGORY_ORDER: readonly ExecutionCardCategoryKey[] = [
  "search",
  "command",
  "edit",
  "git",
  "agent",
];

function classifyExecutionCardCategory(row: ToolCallRow): ExecutionCardCategoryKey | null {
  const { family } = resolveToolCallIdentity({ toolName: row.toolName, input: row.input });
  switch (family) {
    case "file-read":
    case "search":
    case "session-context":
    case "explore":
      return "search";
    case "shell":
    case "node-repl":
      return "command";
    case "file-write":
      return "edit";
    case "git":
      return "git";
    case "agent":
      return "agent";
    default:
      return null;
  }
}

function isSettledToolStatus(status: ToolCallRow["status"]): boolean {
  return status === "success" || status === "error" || status === "cancelled";
}

/**
 * 统一执行卡片纯投影：从工作段历史行汇总步数、工具分类计数与最新 TodoWrite 计划清单。
 *
 * 根因：折叠运行态此前直接裸露可反复在 1~6 行间切换的多行过程旁白，导致贴底跟随下页面持续上下跳动。
 * 修复依据：卡片折叠态只展示固定结构的步数/分类胶囊、单行实时进展栏与稳定的结构化任务清单，
 * 完整无上限过程旁白收敛至卡片展开态按序呈现。
 */
export function buildConversationExecutionCardModel(
  rows: readonly AssistantWorkRow[],
): ConversationExecutionCardSummary {
  let totalSteps = 0;
  let completedSteps = 0;
  const counts = new Map<ExecutionCardCategoryKey, number>();
  let planSteps: LCodePlanStep[] = [];

  for (const row of rows) {
    if (row.kind !== "toolCall") continue;
    if (!isMainAgentToolProjectionSource(row.input, row.display)) continue;
    // 未派发的命令在历史中可查，但不增加已执行的步骤和分类数。
    if (row.status === "error" && toolNonExecutionReason(row.error)) continue;

    if (row.toolName === "TodoWrite" || row.toolName === "TodoRead") {
      // 待审批、流式参数或执行中的清单尚未提交，不能覆盖上一次成功写入的待办。
      if (row.toolName === "TodoWrite" && row.status === "success") {
        // PreToolUse 可改写输入。与 V4 投影一致，优先使用实际写入的清单（包括清空）。
        const extracted =
          extractPlanStepsFromToolOutput({ title: row.toolName, output: row.output?.text }) ??
          extractPlanStepsFromToolInput({ title: row.toolName, input: row.input });
        if (extracted !== null) {
          planSteps = extracted;
        }
      }
      continue;
    }

    totalSteps += 1;
    if (isSettledToolStatus(row.status)) {
      completedSteps += 1;
    }
    const category = classifyExecutionCardCategory(row);
    if (category) {
      counts.set(category, (counts.get(category) ?? 0) + 1);
    }
  }

  const categories: ExecutionCardCategoryCount[] = [];
  for (const key of CATEGORY_ORDER) {
    const count = counts.get(key) ?? 0;
    if (count > 0) {
      categories.push({ key, count });
    }
  }

  const activeStep = planSteps.find((step) => step.status === "in_progress");

  return {
    totalSteps,
    completedSteps,
    categories,
    planSteps,
    ...(activeStep ? { activePhaseTitle: activeStep.title } : {}),
  };
}

/** 将过程旁白压缩为单行文本，仅用于折叠运行态固定单行进展栏无工具/等待态时的兜底显示。 */
export function formatSingleLineNarrationPreview(
  text: string | undefined,
  maxChars = 140,
): string | undefined {
  if (!text) return undefined;
  const normalized = text
    .replace(/```[\s\S]*?```/gu, " ")
    .replace(/^[#>*\s]+/gmu, "")
    .replace(/[`*_~]/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
  if (!normalized) return undefined;
  if (normalized.length <= maxChars) return normalized;
  return `${normalized.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

export function isAssistantHistoryFlowItem(item: ConversationTurnFlowItem): boolean {
  return (
    item.kind === "assistantHistory" ||
    (item.kind === "cuaGroup" && item.flowKind === "assistantHistory")
  );
}

export interface IndexedConversationFlowItem {
  item: ConversationTurnFlowItem;
  index: number;
}

/** 将工作段 flowItems 拆分为前置用户输入、连续历史执行块与后置最终答复，供统一执行卡片包裹。 */
export function partitionWorkSegmentFlowItems(flowItems: readonly ConversationTurnFlowItem[]): {
  leading: IndexedConversationFlowItem[];
  history: IndexedConversationFlowItem[];
  trailing: IndexedConversationFlowItem[];
} {
  const firstAssistantIndex = flowItems.findIndex((item) => item.kind !== "userInput");
  if (firstAssistantIndex < 0) {
    return {
      leading: flowItems.map((item, index) => ({ item, index })),
      history: [],
      trailing: [],
    };
  }
  let historyEnd = firstAssistantIndex;
  while (historyEnd < flowItems.length && isAssistantHistoryFlowItem(flowItems[historyEnd]!)) {
    historyEnd += 1;
  }
  return {
    leading: flowItems.slice(0, firstAssistantIndex).map((item, index) => ({ item, index })),
    history: flowItems
      .slice(firstAssistantIndex, historyEnd)
      .map((item, offset) => ({ item, index: firstAssistantIndex + offset })),
    trailing: flowItems
      .slice(historyEnd)
      .map((item, offset) => ({ item, index: historyEnd + offset })),
  };
}
