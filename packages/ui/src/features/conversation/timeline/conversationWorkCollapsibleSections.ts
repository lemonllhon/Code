import type { AssistantWorkRow } from "./conversationTurnFlowItems.js";
import {
  classifyConversationMomentAction,
  isConversationThinkingStatus,
  type ConversationMomentAction,
  type ConversationWorkMomentLabels,
  type ConversationWorkMomentVisibility,
} from "./conversationWorkMoments.js";
import { conversationWorkPhases, updatedConversationWorkTask } from "./conversationWorkOverview.js";

export type ConversationWorkCollapsibleSection =
  | {
      kind: "collapsible";
      key: string | number;
      title: string;
      rows: readonly AssistantWorkRow[];
    }
  | {
      kind: "plain";
      key: string | number;
      rows: readonly AssistantWorkRow[];
    };

function sectionKeyForAnchor(anchor: AssistantWorkRow): string | number {
  return anchor.entityId ?? anchor.rowId;
}

function formatActionMomentTitle(
  action: ConversationMomentAction,
  labels: ConversationWorkMomentLabels,
  office: boolean,
): string {
  const officeTitle = labels[action.kind];
  const rawTitle = office ? officeTitle : (action.description ?? officeTitle);
  const title = action.failed ? labels.failed(rawTitle) : rawTitle;
  return title.slice(0, 160).replace(/\s+/gu, " ").trim();
}

/**
 * 为展开态工作历史构建统一的折叠分组：
 * - 显式 TodoWrite 主任务阶段直接折叠为 `> 阶段名`；
 * - 无单一进行中主任务计划的片段，复用与「时刻」菜单完全一致的具名动作归组规则
 *   （查阅/编辑文档与文件、具名命令、明确失败步骤），折叠为同类 `> 时刻名` 行；
 * - 位于首个折叠时刻之前的纯思考/开场说明（不含工具调用）归入首个时刻内展开查看，
 *   避免旧开场白常驻顶部盖过下方最新进度。
 *
 * 根因：过去 ConversationWorkPhases 仅折叠 TodoWrite phase，一旦主任务计划结束或未启用
 * TodoWrite，后续全部时刻都在工作区内裸露平铺，且早期的开场白固定在顶部。
 * 修复依据：复用 conversationWorkMoments 的动作分类口径，让工作区折叠行与「时刻」菜单一一对应，
 * 同时保持原行顺序与手动展开 key 稳定性。
 */
export function buildConversationWorkCollapsibleSections(
  rows: readonly AssistantWorkRow[],
  visibility: ConversationWorkMomentVisibility,
  labels: ConversationWorkMomentLabels,
  office: boolean,
): ConversationWorkCollapsibleSection[] {
  const rawSections: ConversationWorkCollapsibleSection[] = [];
  for (const phase of conversationWorkPhases(rows)) {
    if (phase.rows.length === 0) continue;
    if (phase.title && !isConversationThinkingStatus(phase.title)) {
      rawSections.push({
        kind: "collapsible",
        key: sectionKeyForAnchor(phase.rows[0]!),
        title: phase.title.slice(0, 160).replace(/\s+/gu, " ").trim(),
        rows: phase.rows,
      });
      continue;
    }

    let group:
      | {
          action: ConversationMomentAction;
          anchor: AssistantWorkRow;
          rows: AssistantWorkRow[];
        }
      | undefined;
    let detailStart = 0;
    const flushGroup = () => {
      if (!group) return;
      rawSections.push({
        kind: "collapsible",
        key: sectionKeyForAnchor(group.anchor),
        title: formatActionMomentTitle(group.action, labels, office),
        rows: group.rows,
      });
    };

    for (let index = 0; index < phase.rows.length; index += 1) {
      const row = phase.rows[index]!;
      const action = classifyConversationMomentAction(row, visibility);
      if (!action) continue;
      if (
        !group ||
        group.action.kind !== action.kind ||
        group.action.description !== action.description ||
        group.action.failed !== action.failed
      ) {
        flushGroup();
        group = { action, anchor: row, rows: [] };
      }
      for (; detailStart <= index; detailStart += 1) {
        group.rows.push(phase.rows[detailStart]!);
      }
    }
    if (group) {
      for (; detailStart < phase.rows.length; detailStart += 1) {
        group.rows.push(phase.rows[detailStart]!);
      }
      flushGroup();
    } else {
      rawSections.push({
        kind: "plain",
        key: sectionKeyForAnchor(phase.rows[0]!),
        rows: phase.rows,
      });
    }
  }

  let sections = rawSections;

  // 首个折叠时刻前的纯思考/开场白（不含工具调用）并入首个折叠时刻，保留原锚点 key。
  if (
    sections.length >= 2 &&
    sections[0]?.kind === "plain" &&
    sections[1]?.kind === "collapsible" &&
    !sections[0].rows.some((row) => row.kind === "toolCall")
  ) {
    const [preamble, firstCollapsible, ...rest] = sections;
    sections = [
      {
        ...firstCollapsible!,
        rows: [...preamble!.rows, ...firstCollapsible!.rows],
      },
      ...rest,
    ];
  }

  // 轮末 TodoWrite 全部收口为 completed 后，正式正文前若仅剩隐藏的完成态 TodoWrite 与已完成纯思考
  // （无其它工具、无过程正文、非流式），并入最后一个折叠阶段，避免展开工作区时在折叠列表下方悬置孤立的「思考」。
  const lastSection = sections.at(-1);
  const previousSection = sections.at(-2);
  if (
    sections.length >= 2 &&
    lastSection?.kind === "plain" &&
    previousSection?.kind === "collapsible" &&
    lastSection.rows.every(
      (row) =>
        (row.kind === "reasoning" && row.state !== "streaming") ||
        (row.kind === "toolCall" &&
          row.toolName === "TodoWrite" &&
          visibility.messageStreamShowTodos !== true &&
          updatedConversationWorkTask(row) === null),
    )
  ) {
    sections = [
      ...sections.slice(0, -2),
      {
        ...previousSection,
        rows: [...previousSection.rows, ...lastSection.rows],
      },
    ];
  }

  return sections;
}
