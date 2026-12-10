import { BookOpenIcon } from "lucide-react";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { ToolInput } from "@/features/conversation/markdown-elements/tool.js";
import { ToolLayout } from "@/features/tool-calls/core/ToolLayout.js";
import type { ToolCallBlockRenderContext } from "@/features/tool-calls/core/shared.js";

export function DirectoryRulesDeferredToolCall({
  toolCallNode,
  showIcon,
  sourceLabel,
}: ToolCallBlockRenderContext) {
  const { intl } = useLCodeIntl();
  const { toolCall } = toolCallNode;
  return (
    <ToolLayout
      toolId={toolCall.toolId}
      icon={<BookOpenIcon className="size-4 shrink-0 text-foreground-subtle" />}
      showIcon={showIcon}
      sourceLabel={sourceLabel}
      kindLabel={toolCall.toolName ?? toolCall.kind}
      primaryText={intl.formatMessage({ id: "chat.toolCall.directoryRulesDeferred" })}
      canToggle={toolCall.input !== undefined}
      renderContent={() => <ToolInput input={toolCall.input} />}
    />
  );
}
