import { SearchIcon } from "lucide-react";
import { useMemo } from "react";
import type { LspResult } from "@lcode/shared";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { ToolLayout } from "@/features/tool-calls/core/ToolLayout.js";
import { ToolSnapshotFieldNotice } from "@/features/tool-calls/core/ToolSnapshotFieldNotice.js";
import type { ToolCallBlockRenderContext } from "@/features/tool-calls/core/shared.js";
import {
  getLspOperationLabel,
  getLspSourceTarget,
  readLspResult,
} from "@/features/tool-calls/model/lspPresentation.js";

const LSP_ICON = <SearchIcon className="size-4 shrink-0 text-foreground-subtle" />;

type Intl = ReturnType<typeof useLCodeIntl>["intl"];

function resultNotice(intl: Intl, result: LspResult | undefined) {
  if (!result) return intl.formatMessage({ id: "chat.toolCall.lsp.unreadable" });
  if (result.status === "empty") return intl.formatMessage({ id: "chat.toolCall.lsp.empty" });
  const messages: string[] = [];
  if (result.reasons?.includes("scope_filtered")) {
    messages.push(intl.formatMessage({ id: "chat.toolCall.lsp.filtered" }));
  }
  if (result.omitted > 0) {
    messages.push(
      intl.formatMessage({ id: "chat.toolCall.lsp.omitted" }, { count: result.omitted }),
    );
  } else if (result.truncated) {
    messages.push(intl.formatMessage({ id: "chat.toolCall.lsp.clipped" }));
  }
  if (!messages.length && result.status === "partial") {
    return intl.formatMessage({ id: "chat.toolCall.lsp.partial" });
  }
  return messages.join(" · ");
}

function failureLabel(intl: Intl, error: string | undefined) {
  const code = error
    ?.match(/\b(?:lsp_)?(timeout|unavailable|permission_denied|unsupported_operation)\b/iu)?.[1]
    ?.toLowerCase();
  switch (code) {
    case "timeout":
      return intl.formatMessage({ id: "chat.toolCall.lsp.timeout" });
    case "unavailable":
      return intl.formatMessage({ id: "chat.toolCall.lsp.unavailable" });
    case "permission_denied":
      return intl.formatMessage({ id: "chat.toolCall.lsp.permissionDenied" });
    case "unsupported_operation":
      return intl.formatMessage({ id: "chat.toolCall.lsp.unsupported" });
    default:
      return error;
  }
}

export function LspToolCallBlock(context: ToolCallBlockRenderContext) {
  const { intl } = useLCodeIntl();
  const { toolCall } = context.toolCallNode;
  const { input, output, status } = toolCall;
  const operation = getLspOperationLabel(intl, input);
  const target = getLspSourceTarget(input);
  const source = getLspSourceTarget(input, true);
  const result = useMemo(
    () => (status === "completed" ? readLspResult(input, output) : undefined),
    [input, output, status],
  );
  const notice = status === "completed" ? resultNotice(intl, result) : undefined;
  const failure = status === "failed" ? failureLabel(intl, context.errorText) : undefined;
  const expanded = status === "completed" || status === "failed";
  return (
    <>
      <ToolLayout
        toolId={toolCall.toolId}
        icon={LSP_ICON}
        showIcon={context.showIcon !== false}
        canToggle={expanded && context.canToggle !== false}
        forceOpen={expanded && context.forceOpen}
        kindLabel="LSP"
        sourceLabel={context.sourceLabel}
        summaryContentSeparator="·"
        primaryText={operation}
        secondaryText={[target, notice].filter(Boolean).join(" · ")}
        title={source}
        isRunning={context.isRunning}
        statusLabel={context.statusLabel}
        showStatusLabel={status === "stopped" || context.isRunning}
        showFailureStatus={status === "failed"}
        statusTooltip={context.errorText}
        renderContent={() => (
          <div className="min-w-0 space-y-1 text-ui-sm text-foreground-subtle [overflow-wrap:anywhere]">
            {source && <div className="font-mono text-foreground-subtlest">{source}</div>}
            {failure && <p>{failure}</p>}
            {notice && <p>{notice}</p>}
            {result?.hover && (
              <pre className="max-h-80 overflow-auto whitespace-pre-wrap font-mono">
                {result.hover.text}
              </pre>
            )}
            {result?.locations?.length ? (
              <ul className="max-h-80 overflow-auto font-mono">
                {result.locations.map(({ file_path, range }) => {
                  const position = `${file_path}:${range.start.line}:${range.start.character}`;
                  // 会话工具行缺少可核对成员归属的 workspaceIdentity，不能按相对路径跳到当前设备。
                  return (
                    <li key={`${position}:${range.end.line}:${range.end.character}`}>{position}</li>
                  );
                })}
              </ul>
            ) : null}
          </div>
        )}
      />
      <ToolSnapshotFieldNotice
        refs={toolCall.snapshotRefs ?? []}
        onLoadFullToolCallFields={
          context.onLoadFullToolCallFields
            ? () => context.onLoadFullToolCallFields?.(toolCall.toolId)
            : undefined
        }
      />
    </>
  );
}
