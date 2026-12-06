import { useState } from "react";
import { ChevronDownIcon, ChevronRightIcon, LayersIcon } from "lucide-react";
import { TID_V4_ROW, TID_V4_SUBAGENT_OPEN_SIDE_PANE, testId } from "@lcode/shared";
import type { SubagentRow } from "@lcode/shared/lcode-protocol-v4";
import { cn } from "@/components/lib/utils.js";
import type { StepRunStatus } from "@/components/workflow-graph/types.js";
import { WorkflowAgentPill } from "@/components/workflow-timeline/WorkflowAgentPill.js";
import { useLCodeIntl } from "@/i18n/IntlProvider.js";
import { runUserAction } from "@/lib/userActionTelemetry.js";
import { getAgentPrimaryText } from "@/ToolCallBlocks/renderers/agentHelpers.js";
import { ConversationAgentToolCallRow } from "@/v4/ConversationAgentToolCallRow.js";
import type { ConversationAgentWaveGroupItem } from "@/v4/conversationAgentWaveGrouping.js";
import type { ConversationRowRenderContext } from "@/v4/conversationRowContext.js";
import { toolCallRowToLegacyNode } from "@/v4/toolCallRowAdapter.js";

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

function summarizeWaveCounts(items: readonly ConversationAgentWaveGroupItem["items"][number][]) {
  let running = 0;
  let done = 0;
  let failed = 0;
  let cancelled = 0;
  for (const member of items) {
    switch (member.subagentRow.status) {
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
}: {
  item: ConversationAgentWaveGroupItem;
  context: ConversationRowRenderContext;
}) {
  const { intl } = useLCodeIntl();
  const [expanded, setExpanded] = useState(false);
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

  const toggleLabel = intl.formatMessage({
    id: expanded ? "chat.subagentWave.collapse" : "chat.subagentWave.expand",
  });

  return (
    <div
      className="min-w-0 rounded-lg border border-border bg-surface"
      data-agent-wave-id={item.waveId}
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
          <span className="truncate text-ui-sm font-medium text-foreground">
            {intl.formatMessage({ id: "chat.subagentWave.title" }, { count: item.items.length })}
          </span>
          {statusParts.length > 0 ? (
            <span className="truncate text-ui-caption text-foreground-subtle">
              · {statusParts.join(" · ")}
            </span>
          ) : null}
          <span className="sr-only">{toggleLabel}</span>
        </button>
      </div>

      <div
        className="flex min-w-0 flex-wrap items-center gap-1.5 border-t border-border/60 px-3 py-2"
        data-testid={`agent-wave-pills-${item.waveId}`}
      >
        {item.items.map((member, index) => {
          const legacyNode = toolCallRowToLegacyNode(member.row);
          const title =
            getAgentPrimaryText(legacyNode.toolCall, "") ||
            member.subagentRow.summaryText ||
            member.subagentRow.subagentType;
          const childSessionId = member.subagentRow.childSessionId;
          const subagentType = member.subagentRow.subagentType;
          const canOpen = Boolean(
            childSessionId && context.sessionId && context.onOpenSubagentSession,
          );
          const openAction =
            canOpen && childSessionId
              ? {
                  label: intl.formatMessage({ id: "chat.subagentWave.openDetail" }, { title }),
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

          return (
            <WorkflowAgentPill
              avatarIndex={index}
              className="max-w-full"
              key={member.key}
              laneClass="agent"
              name={title}
              open={openAction}
              size="row"
              status={mapSubagentStatusToPillStatus(member.subagentRow.status)}
              title={`${subagentType}: ${title}`}
            />
          );
        })}
      </div>

      {expanded ? (
        <div
          className="flex flex-col gap-3 border-t border-border/60 px-3 py-2.5"
          data-testid={`agent-wave-details-${item.waveId}`}
        >
          {item.items.map((member) => (
            <ConversationAgentToolCallRow context={context} item={member} key={member.key} />
          ))}
        </div>
      ) : null}
    </div>
  );
}
