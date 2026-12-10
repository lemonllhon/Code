import {
  bashOutputDisplaySchema,
  executionOutputPreviewSchema,
} from "@lcode/shared/lcode-protocol-v4";
import { ExecuteOutput } from "./ExecuteOutput.js";
import { SquareTerminalIcon } from "lucide-react";
import { useCallback, useMemo } from "react";
import { useRunningToolElapsedLabel } from "@/features/tool-calls/hooks/useRunningToolElapsedLabel.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { ToolSnapshotFieldNotice } from "@/features/tool-calls/core/ToolSnapshotFieldNotice.js";
import { TerminalCommandCard } from "./TerminalCommandCard.js";
import { ToolLayout } from "@/features/tool-calls/core/ToolLayout.js";
import type { ToolCallBlockRenderContext } from "@/features/tool-calls/core/shared.js";
import {
  extractExecuteResultText,
  getExecuteContentParts,
  getExecuteSecondaryText,
  isPlainRecord,
} from "./executeInput.js";

export { getExecuteSecondaryText };

const EXECUTE_TOOL_ICON = <SquareTerminalIcon className="size-4 shrink-0 text-foreground-subtle" />;

export function ExecuteToolCallBlock(context: ToolCallBlockRenderContext) {
  const { intl } = useLCodeIntl();
  const { toolCallNode, isRunning, statusLabel, errorText, isOfficeMode = false } = context;
  const { toolCall } = toolCallNode;
  const secondaryText = getExecuteSecondaryText(toolCall.input);
  const contentParts = getExecuteContentParts(toolCall.input);
  const outputText = extractExecuteResultText(toolCall.output);
  const rawOutputText = isPlainRecord(toolCall.raw)
    ? extractExecuteResultText(toolCall.raw.rawOutput)
    : null;
  const outputDisplay = useMemo(() => {
    if (!isPlainRecord(toolCall.raw)) return undefined;
    const parsed = bashOutputDisplaySchema.safeParse(toolCall.raw.display);
    return parsed.success ? parsed.data : undefined;
  }, [toolCall.raw]);
  const resultText = outputDisplay?.output ?? outputText ?? rawOutputText;
  const outputPreview = useMemo(() => {
    if (!isRunning || !isPlainRecord(toolCall.raw)) return undefined;
    const parsed = executionOutputPreviewSchema.safeParse(toolCall.raw.outputPreview);
    return parsed.success ? parsed.data : undefined;
  }, [isRunning, toolCall.raw]);
  const runningElapsedLabel = useRunningToolElapsedLabel({
    active: isRunning,
    startedAt: toolCall.startedAt,
  });
  const failureVisibleText =
    toolCall.status === "failed" ? (errorText ?? resultText ?? undefined) : undefined;
  const secondaryTextNode = useMemo(
    // 收起态 command 属于摘要正文，使用 UI sans 与同一行文案保持一致；
    // 展开后的完整命令仍保留 font-mono，便于阅读和复制技术内容。
    () => <code className="truncate font-sans text-chat-tool-target">{secondaryText}</code>,
    [secondaryText],
  );
  const isFailed = toolCall.status === "failed";
  const renderContent = useCallback(
    () => (
      <TerminalCommandCard
        command={contentParts.executionCommand}
        commandLabel={intl.formatMessage({ id: "chat.toolCall.execute.command" })}
        copyLabel={intl.formatMessage({ id: "chat.toolCall.execute.copyCommand" })}
        tone={isFailed ? "error" : "default"}
        commandTestId="tool-command-code"
      >
        {outputPreview || failureVisibleText || resultText ? (
          <ExecuteOutput
            text={outputPreview?.fullText ?? failureVisibleText ?? resultText ?? ""}
            running={isRunning}
            tone={isFailed ? "error" : "default"}
          />
        ) : isRunning ? (
          <p
            data-testid="bash-output-waiting"
            className="font-mono text-ui-sm text-foreground-subtlest"
          >
            {intl.formatMessage({ id: "chat.toolCall.execute.waitingForOutput" })}
          </p>
        ) : (
          <p className="font-mono text-ui-sm text-foreground-subtle">
            {intl.formatMessage({ id: "chat.toolCall.execute.noOutput" })}
          </p>
        )}
      </TerminalCommandCard>
    ),
    [
      contentParts.executionCommand,
      failureVisibleText,
      intl,
      isFailed,
      isRunning,
      resultText,
      outputPreview,
    ],
  );

  return (
    <>
      <ToolLayout
        toolId={toolCall.toolId}
        icon={EXECUTE_TOOL_ICON}
        showIcon={context.showIcon !== false}
        canToggle={!isOfficeMode && (context.canToggle ?? true)}
        forceOpen={!isOfficeMode && (context.forceOpen ?? false)}
        hideSecondaryTextWhenOpen
        kindLabel={
          (isOfficeMode
            ? intl.formatMessage({
                id: isRunning
                  ? "chat.toolCall.execute.running"
                  : "chat.toolCall.execute.conciseCompleted",
              })
            : context.kindLabelOverride) ??
          intl.formatMessage({
            id: isRunning ? "chat.toolCall.execute.running" : "chat.toolCall.kind.terminal",
          })
        }
        sourceLabel={context.sourceLabel}
        primaryText={
          isOfficeMode || secondaryText
            ? null
            : (toolCall.title ??
              toolCall.kind ??
              intl.formatMessage({ id: "chat.toolCall.execute.execute" }))
        }
        secondaryText={isOfficeMode ? undefined : secondaryTextNode}
        statusLabel={
          isRunning && runningElapsedLabel ? (
            <span data-testid="execute-tool-elapsed" className="tabular-nums text-chat-meta">
              {runningElapsedLabel}
            </span>
          ) : (
            statusLabel
          )
        }
        showStatusLabel={Boolean(isRunning && runningElapsedLabel)}
        statusTooltip={isOfficeMode ? undefined : failureVisibleText}
        showFailureStatus={toolCall.status === "failed"}
        isRunning={isRunning}
        title={isOfficeMode ? undefined : toolCall.title}
        renderContent={renderContent}
      />
      {!isOfficeMode ? (
        <ToolSnapshotFieldNotice
          refs={toolCall.snapshotRefs ?? []}
          onLoadFullToolCallFields={
            context.onLoadFullToolCallFields
              ? () => context.onLoadFullToolCallFields?.(toolCall.toolId)
              : undefined
          }
        />
      ) : null}
    </>
  );
}
