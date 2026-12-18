import { ChevronDownIcon, ChevronUpIcon, ShieldCheckIcon } from "lucide-react";
import { useState } from "react";
import { NestedToolCallBlock } from "@/features/tool-calls/core/NestedToolCallSlot.js";
import type { ToolCallBlockRenderContext } from "@/features/tool-calls/core/shared.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";

type ToolCallTreeChild = ToolCallBlockRenderContext["toolCallNode"]["childToolCalls"][number];

export const TOOL_GROUP_OVERFLOW_THRESHOLD = 6;
const HEAD_VISIBLE_STEPS = 3;
const TAIL_VISIBLE_STEPS = 2;

export interface ToolGroupAutoApproveAudit {
  count: number;
  reason?: string;
}

/**
 * 从子工具调用中提取自动批准审计信息（仅在输出或结构化字段显式标注时触发）。
 */
export function summarizeToolGroupAutoApproveAudit(
  childToolCalls: readonly ToolCallTreeChild[],
): ToolGroupAutoApproveAudit | null {
  let count = 0;
  let reason: string | undefined;
  for (const child of childToolCalls) {
    const raw = child.toolCall as unknown as Record<string, unknown>;
    const output =
      raw.output && typeof raw.output === "object"
        ? (raw.output as Record<string, unknown>)
        : undefined;
    const autoApproved =
      raw.autoApproved === true ||
      output?.autoApproved === true ||
      raw.approvalDecision === "auto_approved" ||
      raw.permissionMode === "yolo";
    if (!autoApproved) continue;
    count += 1;
    const candidateReason =
      typeof raw.approvalRule === "string" && raw.approvalRule.trim()
        ? raw.approvalRule.trim()
        : typeof output?.approvalRule === "string" && output.approvalRule.trim()
          ? output.approvalRule.trim()
          : undefined;
    if (!reason && candidateReason) reason = candidateReason;
  }
  return count > 0 ? { count, ...(reason ? { reason } : {}) } : null;
}

export function partitionToolGroupSteps<T>(
  steps: readonly T[],
  expanded: boolean,
): { head: readonly T[]; hiddenCount: number; tail: readonly T[] } {
  if (expanded || steps.length <= TOOL_GROUP_OVERFLOW_THRESHOLD) {
    return { head: steps, hiddenCount: 0, tail: [] };
  }
  return {
    head: steps.slice(0, HEAD_VISIBLE_STEPS),
    hiddenCount: steps.length - HEAD_VISIBLE_STEPS - TAIL_VISIBLE_STEPS,
    tail: steps.slice(steps.length - TAIL_VISIBLE_STEPS),
  };
}

export function ToolGroupOverflowList({
  childToolCalls,
  context,
}: {
  childToolCalls: readonly ToolCallTreeChild[];
  context: ToolCallBlockRenderContext;
}) {
  const { intl } = useLCodeIntl();
  const [expandedAll, setExpandedAll] = useState(false);
  const { head, hiddenCount, tail } = partitionToolGroupSteps(childToolCalls, expandedAll);
  const audit = summarizeToolGroupAutoApproveAudit(childToolCalls);

  const renderNode = (node: ToolCallTreeChild) => (
    <NestedToolCallBlock
      key={node.toolCall.toolId}
      toolCallNode={node}
      workspacePath={context.workspacePath}
      showIcon={false}
      onOpenCodeViewer={context.onOpenCodeViewer}
      onOpenFileLink={context.onOpenFileLink}
      onOpenBrowserUrl={context.onOpenBrowserUrl}
      onOpenAutomationsMain={context.onOpenAutomationsMain}
      onLoadFullToolCallFields={context.onLoadFullToolCallFields}
    />
  );

  return (
    <div className="ml-2 space-y-2 border-border border-l pl-3.5">
      {audit ? (
        <div
          data-testid="tool-group-auto-approve-audit"
          className="flex items-center gap-1.5 text-ui-xs text-foreground-subtle"
        >
          <ShieldCheckIcon className="size-3.5 shrink-0 text-success" aria-hidden="true" />
          <span>
            {intl.formatMessage(
              { id: "chat.toolGroup.autoApproveAudit" },
              {
                count: audit.count,
                reason:
                  audit.reason ?? intl.formatMessage({ id: "chat.toolGroup.autoApproveDefault" }),
              },
            )}
          </span>
        </div>
      ) : null}
      {head.map(renderNode)}
      {hiddenCount > 0 ? (
        <button
          type="button"
          data-testid="tool-group-overflow-toggle"
          onClick={() => setExpandedAll(true)}
          className="inline-flex items-center gap-1.5 rounded-md border border-border/70 bg-surface/60 px-2.5 py-1 text-ui-xs text-foreground-subtle transition-colors hover:bg-surface hover:text-foreground"
        >
          <ChevronDownIcon className="size-3.5 shrink-0" aria-hidden="true" />
          <span>
            {intl.formatMessage(
              { id: "chat.toolGroup.showHiddenSteps" },
              { count: hiddenCount, total: childToolCalls.length },
            )}
          </span>
        </button>
      ) : null}
      {tail.map(renderNode)}
      {expandedAll && childToolCalls.length > TOOL_GROUP_OVERFLOW_THRESHOLD ? (
        <button
          type="button"
          data-testid="tool-group-overflow-collapse"
          onClick={() => setExpandedAll(false)}
          className="inline-flex items-center gap-1 text-ui-xs text-foreground-subtle hover:text-foreground"
        >
          <ChevronUpIcon className="size-3.5 shrink-0" aria-hidden="true" />
          <span>{intl.formatMessage({ id: "chat.toolGroup.collapseHiddenSteps" })}</span>
        </button>
      ) : null}
    </div>
  );
}
