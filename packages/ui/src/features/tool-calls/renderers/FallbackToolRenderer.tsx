import { ChevronRightIcon, WrenchIcon } from "lucide-react";
import { useCallback, type ReactNode } from "react";
import { ToolCallBody } from "@/features/tool-calls/core/ToolCallBody.js";
import { ToolSnapshotFieldNotice } from "@/features/tool-calls/core/ToolSnapshotFieldNotice.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { Button } from "@/components/ui/button.js";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible.js";
import { ToolCodeDetails } from "./ToolCodeDetails.js";
import { ToolLayout } from "@/features/tool-calls/core/ToolLayout.js";
import type { ToolCallBlockRenderContext } from "@/features/tool-calls/core/shared.js";

const FALLBACK_TOOL_ICON = <WrenchIcon className="size-4 shrink-0 text-foreground-subtle" />;

interface FallbackToolCallBlockProps extends ToolCallBlockRenderContext {
  iconOverride?: ReactNode;
  hideRawFallback?: boolean;
  summaryOnly?: boolean;
  summaryTextOverride?: ReactNode;
}

export function FallbackToolCallBlock(context: FallbackToolCallBlockProps) {
  const { intl } = useLCodeIntl();
  const {
    toolCallNode,
    isRunning,
    statusLabel,
    errorText,
    hideRawFallback,
    childToolList,
    displayModel,
    workspacePath,
    theme,
    codePreviewSettings,
    onOpenCodeViewer,
    onOpenFileLink,
    onOpenBrowserUrl,
  } = context;
  const { toolCall } = toolCallNode;
  const kindLabel =
    toolCall.kind.length > 0
      ? toolCall.kind[0]!.toUpperCase() + toolCall.kind.slice(1)
      : toolCall.kind;
  const hasInlinePreview = displayModel.inlinePreview.type !== "none";
  const rawLabel = intl.formatMessage({ id: "chat.toolCall.cua.details.raw" });
  const failure = toolCall.status === "failed" ? (errorText ?? toolCall.error) : undefined;
  const handleLoadFullToolCallFields = context.onLoadFullToolCallFields;
  const renderContent = useCallback(
    () => (
      <div className="mb-2 space-y-2.5 py-0.5">
        {failure && (!displayModel.showOutput || !toolCall.error) && (
          <p className="min-w-0 rounded-xl border border-destructive/20 bg-destructive/[0.06] px-3.5 py-2.5 whitespace-pre-wrap text-ui-sm text-destructive [overflow-wrap:anywhere]">
            {failure}
          </p>
        )}
        <ToolCallBody
          childToolList={childToolList}
          displayModel={displayModel}
          toolCall={toolCall}
          workspacePath={workspacePath}
          theme={theme}
          codePreviewSettings={codePreviewSettings}
          onOpenCodeViewer={onOpenCodeViewer}
          onOpenFileLink={onOpenFileLink}
          onOpenBrowserUrl={onOpenBrowserUrl}
        />
        <ToolSnapshotFieldNotice
          refs={toolCall.snapshotRefs ?? []}
          onLoadFullToolCallFields={
            handleLoadFullToolCallFields
              ? () => handleLoadFullToolCallFields(toolCall.toolId)
              : undefined
          }
        />
        {!hasInlinePreview && !hideRawFallback ? (
          <Collapsible>
            <CollapsibleTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="group -ml-2 text-foreground-subtlest hover:bg-transparent hover:text-foreground"
              >
                <ChevronRightIcon
                  aria-hidden
                  className="size-3.5 transition-transform group-aria-expanded:rotate-90"
                />
                {rawLabel}
              </Button>
            </CollapsibleTrigger>
            <CollapsibleContent className="pt-1.5">
              <RawToolCodeDetails toolCall={toolCall} />
            </CollapsibleContent>
          </Collapsible>
        ) : null}
      </div>
    ),
    [
      childToolList,
      codePreviewSettings,
      displayModel,
      failure,
      handleLoadFullToolCallFields,
      hasInlinePreview,
      hideRawFallback,
      onOpenBrowserUrl,
      onOpenCodeViewer,
      onOpenFileLink,
      rawLabel,
      theme,
      toolCall,
      workspacePath,
    ],
  );

  return (
    <ToolLayout
      toolId={toolCall.toolId}
      icon={context.iconOverride ?? FALLBACK_TOOL_ICON}
      showIcon={context.showIcon !== false}
      canToggle={context.canToggle ?? true}
      forceOpen={context.forceOpen ?? false}
      kindLabel={context.summaryOnly ? null : (context.kindLabelOverride ?? kindLabel)}
      sourceLabel={context.sourceLabel}
      primaryText={
        context.summaryOnly
          ? (context.summaryTextOverride ?? null)
          : (toolCall.title ?? intl.formatMessage({ id: "chat.toolCall.toolCall" }))
      }
      secondaryText={context.summaryOnly || toolCall.status === "failed" ? undefined : statusLabel}
      statusLabel={toolCall.status === "failed" ? statusLabel : undefined}
      statusTooltip={toolCall.status === "failed" ? errorText : undefined}
      showFailureStatus={toolCall.status === "failed"}
      isRunning={isRunning}
      title={
        context.summaryOnly && typeof context.summaryTextOverride === "string"
          ? context.summaryTextOverride
          : toolCall.title
      }
      renderContent={renderContent}
    />
  );
}

function RawToolCodeDetails({
  toolCall,
}: {
  toolCall: ToolCallBlockRenderContext["toolCallNode"]["toolCall"];
}) {
  // 原始数据区域挂载时才序列化，查看普通失败原因无需遍历整份工具快照。
  return (
    <ToolCodeDetails
      code={JSON.stringify(toolCall, null, 2)}
      language="json"
      label="JSON"
      testId="tool-fallback-json"
    />
  );
}
