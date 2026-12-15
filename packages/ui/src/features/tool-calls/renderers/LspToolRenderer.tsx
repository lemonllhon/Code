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
  if (result.status === "empty" && !result.workspace)
    return intl.formatMessage({
      id:
        result.operation === "diagnostics" ? "chat.toolCall.lsp.clean" : "chat.toolCall.lsp.empty",
    });
  const messages: string[] = [];
  if (result.reasons?.includes("rust_workspace_incomplete")) {
    messages.push(intl.formatMessage({ id: "chat.toolCall.lsp.rustIncomplete" }));
  }
  if (result.reasons?.includes("workspace_incomplete")) {
    messages.push(intl.formatMessage({ id: "chat.toolCall.lsp.workspaceIncomplete" }));
  }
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

function ResultDetails({ result, intl }: { result: LspResult; intl: Intl }) {
  const notice = resultNotice(intl, result);
  const locations = result.locations;
  const diagnostics = result.workspace?.items ?? result.diagnostics;
  return (
    <>
      {notice && <p>{notice}</p>}
      {result.preview && (
        <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words font-mono">
          {[result.preview.text, result.preview.patch].filter(Boolean).join("\n")}
        </pre>
      )}
      {result.workspace && (
        <>
          <p>
            {intl.formatMessage(
              { id: "chat.toolCall.lsp.coverage" },
              {
                scope: result.workspace.scope,
                count: result.workspace.files.length,
                issues: result.workspace.items.length,
              },
            )}
          </p>
          {result.workspace.comparison && (
            <p>
              {intl.formatMessage(
                { id: "chat.toolCall.lsp.comparison" },
                { ...result.workspace.comparison },
              )}
            </p>
          )}
          <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words font-mono">
            {result.workspace.files.join("\n")}
          </pre>
        </>
      )}
      {result.hover && (
        <pre className="max-h-80 overflow-auto whitespace-pre-wrap font-mono">
          {result.hover.text}
        </pre>
      )}
      {diagnostics?.length ? (
        <ul className="max-h-80 space-y-1 overflow-auto">
          {diagnostics.map(({ range, severity, code, source, message }, i) => (
            <li key={i}>
              <span className="font-mono">
                {result.workspace?.items[i]?.file_path &&
                  result.workspace.items[i]!.file_path + ":"}
                {range.start.line}:{range.start.character}
              </span>{" "}
              <span className={severity === 1 ? "text-destructive" : "text-foreground"}>
                {intl.formatMessage({ id: "chat.toolCall.lsp.severity." + severity })}
              </span>{" "}
              {[source, code, message].filter(Boolean).join(" · ")}
            </li>
          ))}
        </ul>
      ) : null}
      {locations?.length ? (
        <>
          {result.operation === "impact" && (
            <p>
              {intl.formatMessage(
                { id: "chat.toolCall.lsp.files" },
                { count: new Set(locations.map((item) => item.file_path)).size },
              )}
            </p>
          )}
          <ul className="max-h-80 overflow-auto font-mono">
            {locations.map(({ file_path, range, name, kind: symbolKind, relation }) => {
              const position = range
                ? [file_path, range.start.line, range.start.character].join(":")
                : file_path;
              const kind =
                relation === "implementation" || relation === "reference"
                  ? intl.formatMessage({ id: "chat.toolCall.lsp." + relation })
                  : symbolKind;
              // 历史行没有可验证的成员身份，不把相对位置链接到当前设备。
              return (
                <li
                  key={[
                    position,
                    range?.end.line ?? "",
                    range?.end.character ?? "",
                    relation ?? "",
                    name ?? "",
                    symbolKind ?? "",
                  ].join(":")}
                >
                  {[name, position, kind].filter(Boolean).join(" · ")}
                </li>
              );
            })}
          </ul>
        </>
      ) : null}
    </>
  );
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
            {result ? <ResultDetails result={result} intl={intl} /> : notice && <p>{notice}</p>}
            {result?.additionalResults?.map((item, i) => (
              <div key={i} className="space-y-1 pt-1">
                <div className="font-medium text-foreground">
                  {getLspOperationLabel(intl, item)}
                </div>
                {"error" in item ? (
                  <p>{failureLabel(intl, item.error)}</p>
                ) : (
                  <ResultDetails result={item} intl={intl} />
                )}
              </div>
            ))}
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
