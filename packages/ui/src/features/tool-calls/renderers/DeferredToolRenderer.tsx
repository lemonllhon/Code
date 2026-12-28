import { BookOpenIcon, InfoIcon } from "lucide-react";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { ToolInput } from "@/features/conversation/markdown-elements/tool.js";
import { ToolLayout } from "@/features/tool-calls/core/ToolLayout.js";
import type { ToolCallBlockRenderContext } from "@/features/tool-calls/core/shared.js";

export function DeferredToolCall({
  toolCallNode,
  showIcon,
  sourceLabel,
}: Pick<ToolCallBlockRenderContext, "toolCallNode" | "showIcon" | "sourceLabel">) {
  const { intl } = useLCodeIntl();
  const { toolCall } = toolCallNode;
  const reason = toolCall.nonExecutionReason;
  const Icon = reason ? InfoIcon : BookOpenIcon;
  const label = intl.formatMessage({
    id:
      reason === "todoReview"
        ? "chat.toolCall.notRunDuringChecklist"
        : reason === "unavailable"
          ? "chat.toolCall.notAvailable"
          : "chat.toolCall.directoryRulesDeferred",
  });
  return (
    <ToolLayout
      toolId={toolCall.toolId}
      icon={<Icon className="size-4 shrink-0 text-foreground-subtle" />}
      showIcon={showIcon}
      sourceLabel={sourceLabel}
      kindLabel={toolCall.toolName ?? toolCall.kind}
      primaryText={label}
      prioritizePrimaryText={Boolean(reason)}
      secondaryText={reason && toolCall.title !== toolCall.toolName ? toolCall.title : undefined}
      title={reason ? label : undefined}
      canToggle={toolCall.input !== undefined}
      renderContent={() => <ToolInput input={toolCall.input} />}
    />
  );
}
