import { useState } from "react";
import { ChevronDownIcon, ChevronRightIcon, LayersIcon } from "lucide-react";
import { TID_V4_ROW, TID_V4_SUBAGENT_OPEN_SIDE_PANE, testId } from "@lcode/shared";
import type { SubagentRow } from "@lcode/shared/lcode-protocol-v4";
import { cn } from "@/shared/lib/utils.js";
import type { StepRunStatus } from "@/features/workflow/graph/types.js";
import { WorkflowAgentPill } from "@/features/workflow/timeline/WorkflowAgentPill.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { runUserAction } from "@/shared/lib/userActionTelemetry.js";
import { getAgentPrimaryText } from "@/features/tool-calls/renderers/agentHelpers.js";
import { ConversationAgentToolCallRow } from "./ConversationAgentToolCallRow.js";
import type { ConversationAgentWaveGroupItem } from "./conversationAgentWaveGrouping.js";
import type { ConversationRowRenderContext } from "./conversationRowContext.js";
import { adaptToolCallRow, isBackgroundOrchestrationAttempt } from "./toolCallRowAdapter.js";

function mapSubagentStatusToPillStatus(status: SubagentRow["status"]): StepRunStatus {
  switch (status) {
    case "running":
      return "running";
    case "success":
      return "done";
    case "failed":
      return "failed";
    case "cancelled":
      return "cancelled";
  }
}

/**
 * 计算波次成员的有效展示状态：
 * - 根因：若父 Agent 工具调用因异常或取消结束而未收到后续 SubagentStopped，
 *   `subagentRow.status` 会滞留 `"running"`，导致波次卡持续转圈。
 * - 修复依据：仅在 `subagentRow.status === "running"` 且父工具呈 `error`/`cancelled` 时
 *   收敛为终态；后台启动成功的 `row.status === "success"` 保持 `"running"` 直至真正结束。
 */
export function resolveEffectiveWaveMemberStatus(
  member: ConversationAgentWaveGroupItem["items"][number],
): SubagentRow["status"] {
  // 原工具的失败不能覆盖后续后台恢复尝试，波次状态需与展开后的子任务卡片一致。
  if (
    member.subagentRow.status !== "running" ||
    isBackgroundOrchestrationAttempt(member.subagentRow)
  ) {
    return member.subagentRow.status;
  }
  if (member.row.status === "error") {
    return "failed";
  }
  if (member.row.status === "cancelled") {
    return "cancelled";
  }
  return "running";
}

function summarizeWaveCounts(items: readonly ConversationAgentWaveGroupItem["items"][number][]) {
  let running = 0;
  let done = 0;
  let failed = 0;
  let cancelled = 0;
  for (const member of items) {
    switch (resolveEffectiveWaveMemberStatus(member)) {
      case "running":
        running += 1;
        break;
      case "success":
        done += 1;
        break;
      case "failed":
        failed += 1;
        break;
      case "cancelled":
        cancelled += 1;
        break;
    }
  }
  return { running, done, failed, cancelled };
}

/**
 * 并发普通 Agent 子智能体的紧凑波次容器：
 * 复用 workflow-timeline 的 WorkflowAgentPill 视觉原语呈现同波次并行成员，
 * 点击任意成员可直接下钻打开子会话侧栏，展开后展示完整工具调用明细。
 */
export function ConversationAgentWaveGroup({
  item,
  context,
  defaultExpanded = false,
}: {
  item: ConversationAgentWaveGroupItem;
  context: ConversationRowRenderContext;
  defaultExpanded?: boolean;
}) {
  const { intl } = useLCodeIntl();
  const [expanded, setExpanded] = useState(defaultExpanded);
  const counts = summarizeWaveCounts(item.items);

  const statusParts: string[] = [];
  if (counts.running > 0) {
    statusParts.push(
      intl.formatMessage({ id: "chat.subagentWave.status.running" }, { count: counts.running }),
    );
  }
  if (counts.done > 0) {
    statusParts.push(
      intl.formatMessage({ id: "chat.subagentWave.status.done" }, { count: counts.done }),
    );
  }
  if (counts.failed > 0) {
    statusParts.push(
      intl.formatMessage({ id: "chat.subagentWave.status.failed" }, { count: counts.failed }),
    );
  }
  if (counts.cancelled > 0) {
    statusParts.push(
      intl.formatMessage({ id: "chat.subagentWave.status.cancelled" }, { count: counts.cancelled }),
    );
  }

  const statusSummary = statusParts.join(" · ");
  const toggleLabel = intl.formatMessage({
    id: expanded ? "chat.subagentWave.collapse" : "chat.subagentWave.expand",
  });

  // 根因：WorkflowAgentPill 依赖 `.wf-motion` 作用域定义的 `--wf-t-*`/`--wf-ease` 过渡变量，
  // 且 Timeline 选区要求分组行根节点携带 `data-conversation-selectable="true"`。
  return (
    <div
      className="wf-motion min-w-0 rounded-lg border border-border bg-surface"
      data-agent-wave-id={item.waveId}
      data-conversation-selectable="true"
      data-row-id={item.rowId}
      data-testid={testId(TID_V4_ROW, String(item.rowId))}
    >
      <div className="flex min-w-0 items-center justify-between gap-2 px-3 py-2">
        <button
          aria-expanded={expanded}
          className={cn(
            "flex min-w-0 flex-1 items-center gap-2 rounded-md text-left transition-colors",
            "hover:bg-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
            "-mx-1 px-1 py-0.5",
          )}
          data-testid={`agent-wave-toggle-${item.waveId}`}
          onClick={() => setExpanded((prev) => !prev)}
          type="button"
        >
          {expanded ? (
            <ChevronDownIcon aria-hidden className="size-3.5 shrink-0 text-foreground-subtle" />
          ) : (
            <ChevronRightIcon aria-hidden className="size-3.5 shrink-0 text-foreground-subtle" />
          )}
          <LayersIcon aria-hidden className="size-3.5 shrink-0 text-foreground-subtle" />
          <span className="shrink-0 text-ui-sm font-medium text-foreground">
            {intl.formatMessage({ id: "chat.subagentWave.title" }, { count: item.items.length })}
          </span>
          {statusSummary ? (
            <span
              className="min-w-0 truncate text-ui-caption text-foreground-subtle"
              title={statusSummary}
            >
              · {statusSummary}
            </span>
          ) : null}
          <span className="sr-only">{toggleLabel}</span>
        </button>
      </div>

      <div
        className="flex min-w-0 flex-wrap items-center gap-1.5 border-t border-border px-3 py-2"
        data-testid={`agent-wave-pills-${item.waveId}`}
      >
        {item.items.map((member, index) => {
          const legacyNode = adaptToolCallRow(member.row, member.subagentRow);
          const effectiveStatus = resolveEffectiveWaveMemberStatus(member);
          const failureLabel =
            legacyNode.toolCall.agentFailureMessageId &&
            intl.formatMessage({ id: legacyNode.toolCall.agentFailureMessageId });
          const title =
            getAgentPrimaryText(legacyNode.toolCall, "") ||
            ((effectiveStatus === "running" || effectiveStatus === "success") &&
              member.subagentRow.summaryText) ||
            member.subagentRow.subagentType;
          const childSessionId = member.subagentRow.childSessionId;
          const subagentType = member.subagentRow.subagentType;
          const canOpen = Boolean(
            childSessionId && context.sessionId && context.onOpenSubagentSession,
          );
          const openAction =
            canOpen && childSessionId
              ? {
                  label: intl.formatMessage(
                    { id: "chat.subagentWave.openDetail" },
                    { title: failureLabel ? `${title} · ${failureLabel}` : title },
                  ),
                  testId: testId(TID_V4_SUBAGENT_OPEN_SIDE_PANE, childSessionId),
                  onOpen: () => {
                    runUserAction({
                      input: {
                        featureId: "conversation.subagent",
                        action: "open_side_pane",
                        trigger: "button",
                      },
                      operation: () => {
                        if (!context.sessionId || !context.onOpenSubagentSession) return false;
                        context.onOpenSubagentSession({
                          rootSessionId: context.rootSessionId ?? context.sessionId,
                          parentSessionId: context.sessionId,
                          childSessionId,
                          subagentType,
                          title,
                        });
                        return true;
                      },
                      completed: { resultSource: "local_commit" },
                      failureStage: "subagent_open",
                    });
                  },
                }
              : undefined;
          const pillTitle = `${subagentType}: ${title}`;

          return (
            <WorkflowAgentPill
              avatarIndex={index}
              className="max-w-full"
              inertTitle={pillTitle}
              key={member.key}
              laneClass="agent"
              name={title}
              open={openAction}
              size="row"
              status={mapSubagentStatusToPillStatus(effectiveStatus)}
              title={pillTitle}
            >
              {failureLabel ? (
                <span className="shrink-0 text-ui-caption text-destructive">{failureLabel}</span>
              ) : null}
            </WorkflowAgentPill>
          );
        })}
      </div>

      {expanded ? (
        <div
          className="flex flex-col gap-3 border-t border-border px-3 py-2.5"
          data-testid={`agent-wave-details-${item.waveId}`}
        >
          {item.items.map((member) => (
            <ConversationAgentToolCallRow context={context} item={member} key={member.key} nested />
          ))}
        </div>
      ) : null}
    </div>
  );
}
