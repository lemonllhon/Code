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
import type { ReasoningRow, TimelineMarkerRow, ToolCallRow } from "@lcode/shared/lcode-protocol-v4";
import { ToolLayout } from "@/ToolCallBlocks/ToolLayout.js";
import { buildCuaSummaryPresentation, isCuaToolCall } from "@/ToolCallBlocks/renderers/cua.js";
import { getLatestExploreChildSummary } from "@/ToolCallBlocks/renderers/explore.js";
import { useIsOfficeMode } from "@/hooks/useInterfaceMode.js";
import { useLCodeIntl } from "@/i18n/IntlProvider.js";
import { isExploreToolCall } from "@/lib/exploreToolCall.js";
import { mapToolStatus } from "@/lib/mapToolStatus.js";
import { resolveToolCallIdentity } from "@/lib/toolIdentity.js";
import { ConversationTurnRow } from "./ConversationTurnRow.js";
import type { ConversationRowRenderContext } from "./conversationRowContext.js";
import {
  extractRunningBashTailLine,
  formatToolOperationTarget,
  resolveLiveToolSummarySecondaryText,
  resolveSemanticToolKindMessageId,
} from "./conversationToolLiveSummary.js";
import { toolCallRowToLegacyNode } from "./toolCallRowAdapter.js";
export { ConversationSessionActivityRow } from "./RunningCompactMarkerLabel.js";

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

function LiveToolSummary({
  row,
  context,
}: {
  row: ToolCallRow;
  context: ConversationRowRenderContext;
}) {
  const { intl } = useLCodeIntl();
  const office = useIsOfficeMode();
  const { toolCall } = toolCallRowToLegacyNode(row);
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
        kindLabel={summary.appName}
        primaryText={summary.primaryText}
        title={summary.title}
        statusLabel={status}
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
    <div className="min-w-0">
      <ToolLayout
        toolId={row.toolCallId}
        icon={<Icon className="size-4 shrink-0 text-foreground-subtle" />}
        canToggle={false}
        kindLabel={kindLabel}
        summaryContentSeparator="·"
        primaryText={
          summary?.primaryText ?? (summary && row.status !== "running" ? undefined : status)
        }
        secondaryText={secondaryText}
        statusLabel={status}
        showStatusLabel={Boolean(summary && row.status !== "running")}
        title={summary?.title ?? path ?? semanticTarget}
      />
      {bashTailLine && (
        <div
          data-testid="conversation-live-bash-tail"
          title={bashTailLine}
          className="mt-1 truncate ps-6 font-mono text-ui-xs text-foreground-subtlest"
        >
          {bashTailLine}
        </div>
      )}
    </div>
  );
}

export function ConversationLiveProcessRow({
  row,
  context,
}: {
  row: ReasoningRow | ToolCallRow | TimelineMarkerRow;
  context: ConversationRowRenderContext;
}) {
  // 统一单行实时状态基高 min-h-6，与等待模型/思考/工具摘要切换时零纵向跳动。
  return (
    <div data-testid="conversation-live-work-status" className="min-h-6 min-w-0">
      {row.kind === "reasoning" || row.kind === "timelineMarker" ? (
        <ConversationTurnRow key={row.entityId ?? row.rowId} row={row} context={context} />
      ) : (
        <LiveToolSummary key={row.toolCallId} row={row} context={context} />
      )}
    </div>
  );
}
