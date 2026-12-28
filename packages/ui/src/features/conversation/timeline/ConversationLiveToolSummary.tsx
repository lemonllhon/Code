import {
  FilePenLineIcon,
  GitBranchIcon,
  GlobeIcon,
  HistoryIcon,
  SearchIcon,
  SquareTerminalIcon,
  WrenchIcon,
} from "lucide-react";
import { getCompactToolCallStatusMessageId, getCompactToolCallSummary } from "@lcode/shared";
import type { ToolCallRow } from "@lcode/shared/lcode-protocol-v4";
import { ToolLayout } from "@/features/tool-calls/core/ToolLayout.js";
import {
  buildCuaSummaryPresentation,
  isCuaToolCall,
} from "@/features/tool-calls/renderers/CuaToolRenderer.js";
import { getLatestExploreChildSummary } from "@/features/tool-calls/renderers/ExploreToolRenderer.js";
import { useIsOfficeMode } from "@/shared/hooks/useInterfaceMode.js";
import { useRunningToolElapsedLabel } from "@/features/tool-calls/hooks/useRunningToolElapsedLabel.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { isExploreToolCall } from "@/features/tool-calls/model/exploreToolCall.js";
import { mapToolStatus } from "@/features/tool-calls/model/mapToolStatus.js";
import { resolveToolCallIdentity } from "@/features/tool-calls/model/toolIdentity.js";
import type { ConversationRowRenderContext } from "./conversationRowContext.js";
import {
  extractRunningBashTailLine,
  formatToolOperationTarget,
  resolveLiveToolSummarySecondaryText,
  resolveSemanticToolKindMessageId,
} from "./conversationToolLiveSummary.js";
import { toolCallRowToLegacyNode } from "./toolCallRowAdapter.js";
import { deferredToolActionId } from "./toolCallPresentationStatus.js";

function resolveLiveToolIcon(toolName: string, explore: boolean, shell: boolean, write: boolean) {
  if (explore) return SearchIcon;
  if (shell) return SquareTerminalIcon;
  if (write) return FilePenLineIcon;
  const normalized = toolName.toLowerCase();
  if (normalized === "git") return GitBranchIcon;
  if (normalized === "websearch" || normalized === "webfetch") return GlobeIcon;
  if (normalized === "readsessioncontext" || normalized === "sessionhistorysearch")
    return HistoryIcon;
  return WrenchIcon;
}

export function ConversationLiveToolSummary({
  row,
  context,
}: {
  row: ToolCallRow;
  context: ConversationRowRenderContext;
}) {
  const { intl } = useLCodeIntl();
  const office = useIsOfficeMode();
  const { toolCall } = toolCallRowToLegacyNode(row);
  // 根因：LiveToolSummary 此前未向 ToolLayout 透传 isRunning，导致折叠态运行中工具既无扫光动效也无单工具耗时，
  // 静默命令（如 tsc -b）连续数分钟呈静止灰字。修复依据：按行状态透传 isRunning，并在运行满 5s 后展示单工具耗时。
  const isToolRunning = row.status === "running" || row.status === "inputStreaming";
  const runningElapsedLabel = useRunningToolElapsedLabel({
    active: isToolRunning,
    startedAt: row.startedAt,
    fallbackStartedAt: row.createdAt,
  });
  const runningElapsedNode = runningElapsedLabel ? (
    <span data-testid="conversation-live-tool-elapsed" className="tabular-nums text-chat-meta">
      {runningElapsedLabel}
    </span>
  ) : null;
  if (toolCall.nonExecutionReason) {
    const label = intl.formatMessage(
      { id: deferredToolActionId(toolCall.nonExecutionReason) },
      { name: toolCall.title ?? row.toolName },
    );
    return (
      <ToolLayout
        toolId={row.toolCallId}
        icon={<WrenchIcon className="size-4 shrink-0 text-foreground-subtle" />}
        canToggle={false}
        kindLabel={row.toolName}
        primaryText={label}
        title={label}
      />
    );
  }
  if (isCuaToolCall(toolCall)) {
    const summary = buildCuaSummaryPresentation(toolCall, intl);
    const status = intl.formatMessage({
      id: summary.isFailed
        ? "chat.toolCall.status.failed"
        : getCompactToolCallStatusMessageId(mapToolStatus(toolCall.status), toolCall.status),
    });
    return (
      <ToolLayout
        toolId={row.toolCallId}
        icon={summary.icon}
        canToggle={false}
        isRunning={isToolRunning}
        kindLabel={summary.appName}
        primaryText={summary.primaryText}
        title={summary.title}
        statusLabel={
          runningElapsedNode ? (
            <span className="inline-flex items-center gap-1.5">
              <span>{status}</span>
              {runningElapsedNode}
            </span>
          ) : (
            status
          )
        }
        showStatusLabel
      />
    );
  }
  const { family } = resolveToolCallIdentity(toolCall);
  const explore = isExploreToolCall(toolCall);
  const shell = family === "shell";
  const write = family === "file-write";
  const Icon = resolveLiveToolIcon(row.toolName, explore, shell, write);
  const semanticKindId = resolveSemanticToolKindMessageId(row.toolName);
  const kindLabel = explore
    ? intl.formatMessage({ id: "chat.toolCall.explore.label" })
    : shell
      ? intl.formatMessage({ id: "chat.toolCall.kind.terminal" })
      : semanticKindId
        ? intl.formatMessage({ id: semanticKindId })
        : row.toolName;
  const status =
    toolCall.status === "deferred"
      ? intl.formatMessage({ id: "chat.history.toolDeferredForRules" }, { name: row.toolName })
      : intl.formatMessage({
          id: getCompactToolCallStatusMessageId(mapToolStatus(toolCall.status), toolCall.status),
        });
  // 折叠只挂载共享摘要行，不挂载工具结果、输入表单或会自行展开的完整工具卡。
  const summary =
    !office && (explore || shell || family === "todo")
      ? getLatestExploreChildSummary(intl, toolCall, context, {
          includeChildActionKindLabel: row.status === "running",
        })
      : undefined;
  const path = !office && write ? getCompactToolCallSummary(toolCall).secondaryText : undefined;
  const semanticTarget = !office ? formatToolOperationTarget(row) : undefined;
  const secondaryText = resolveLiveToolSummarySecondaryText(summary, path, semanticTarget);
  const bashTailLine = !office && shell ? extractRunningBashTailLine(row) : undefined;
  return (
    // 根因：bashTailLine 此前独占第二行渲染，导致命令有无实时输出时折叠态在 1 行与 2 行之间跳动。
    // 修复依据：将 bashTailLine 与 ToolLayout 放在同一单行（min-h-6）内联截断，全程零高度变化。
    <div className="flex min-h-6 min-w-0 items-center gap-2">
      <div className={bashTailLine ? "min-w-0 max-w-[62%] shrink" : "min-w-0 flex-1"}>
        <ToolLayout
          toolId={row.toolCallId}
          icon={<Icon className="size-4 shrink-0 text-chat-tool-kind" />}
          canToggle={false}
          isRunning={isToolRunning}
          kindLabel={kindLabel}
          summaryContentSeparator="·"
          primaryText={
            summary?.primaryText ?? (summary && row.status !== "running" ? undefined : status)
          }
          secondaryText={secondaryText}
          statusLabel={runningElapsedNode ?? status}
          showStatusLabel={Boolean(runningElapsedNode || (summary && row.status !== "running"))}
          title={summary?.title ?? path ?? semanticTarget}
        />
      </div>
      {bashTailLine && (
        <span
          data-testid="conversation-live-bash-tail"
          title={bashTailLine}
          className="min-w-0 flex-1 truncate font-mono text-ui-xs text-chat-meta"
        >
          {bashTailLine}
        </span>
      )}
    </div>
  );
}
