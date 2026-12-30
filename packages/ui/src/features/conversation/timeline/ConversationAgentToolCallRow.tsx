import { OrchestrationRecovery } from "./OrchestrationControls.js";
import { SubagentStopButton } from "./SubagentStopButton.js";
import { useCallback, useMemo } from "react";
import { TID_V4_ROW, TID_V4_SUBAGENT_OPEN_SIDE_PANE, testId } from "@lcode/shared";
import { ToolCallBlock } from "@/features/tool-calls/ToolCallBlocks.js";
import { getAgentPrimaryText } from "@/features/tool-calls/renderers/agentHelpers.js";
import type { ConversationAssistantWorkRenderItem } from "./conversationAssistantWorkItems.js";
import type { ConversationRowRenderContext } from "./conversationRowContext.js";
import { adaptToolCallRow } from "./toolCallRowAdapter.js";
import { runUserAction } from "@/shared/lib/userActionTelemetry.js";

function openSubagentSessionFromSummary({
  backgrounded: _backgrounded = false,
  childSessionId,
  context,
  subagentType,
  title,
}: {
  backgrounded?: boolean;
  childSessionId?: string;
  context: ConversationRowRenderContext;
  subagentType: string;
  title: string;
}): boolean {
  const parentSessionId = context.sessionId;
  const onOpenSubagentSession = context.onOpenSubagentSession;
  if (!childSessionId || !parentSessionId || !onOpenSubagentSession) {
    return false;
  }

  onOpenSubagentSession({
    rootSessionId: context.rootSessionId ?? parentSessionId,
    parentSessionId,
    childSessionId,
    subagentType,
    title,
  });
  return true;
}

export function ConversationAgentToolCallRow({
  item,
  context,
  nested = false,
}: {
  item: Extract<ConversationAssistantWorkRenderItem, { kind: "agentToolCall" }>;
  context: ConversationRowRenderContext;
  /** 嵌套在 ConversationAgentWaveGroup 展开区时由外层持有行锚点与药丸主入口 testId，避免 DOM 重复。 */
  nested?: boolean;
}) {
  const toolCallNode = useMemo(
    () => adaptToolCallRow(item.row, item.subagentRow),
    [item.row, item.subagentRow],
  );
  const childSessionId = item.subagentRow.childSessionId;
  const subagentType = item.subagentRow.subagentType;
  // 与 Agent 摘要行复用同一 title resolver，保证右侧 tab 和用户点击的可见标题逐字一致。
  const title = getAgentPrimaryText(toolCallNode.toolCall, "");
  const canOpenChildSession = Boolean(
    childSessionId && context.sessionId && context.onOpenSubagentSession,
  );
  const handleOpenChildSession = useCallback(() => {
    runUserAction({
      input: { featureId: "conversation.subagent", action: "open_side_pane", trigger: "button" },
      operation: () =>
        openSubagentSessionFromSummary({ childSessionId, context, subagentType, title }),
      completed: { resultSource: "local_commit" },
      failureStage: "subagent_open",
    });
  }, [childSessionId, context, subagentType, title]);
  const agentSummaryAction = useMemo(
    () =>
      canOpenChildSession && childSessionId
        ? {
            onActivate: handleOpenChildSession,
            // 根因：Wave 展开态内联药丸已持有规范的 TID_V4_SUBAGENT_OPEN_SIDE_PANE，
            // 嵌套明细行复用同一 testId 会在 DOM 中产生重复锚点，破坏严格选择器。
            // 修复依据：nested 模式附加 `-detail` 后缀，保留药丸为主入口锚点。
            testId: nested
              ? `${testId(TID_V4_SUBAGENT_OPEN_SIDE_PANE, childSessionId)}-detail`
              : testId(TID_V4_SUBAGENT_OPEN_SIDE_PANE, childSessionId),
          }
        : undefined,
    [canOpenChildSession, childSessionId, handleOpenChildSession, nested],
  );

  const block = (
    <>
      <ToolCallBlock
        toolCallNode={toolCallNode}
        workspacePath={context.workspacePath}
        theme={context.theme}
        codePreviewSettings={context.codePreviewSettings}
        showTodoToolCalls={context.messageStreamShowTodos === true}
        onOpenCodeViewer={context.onOpenCodeViewer}
        onOpenFileLink={context.onOpenFileLink}
        onOpenBrowserUrl={context.onOpenBrowserUrl}
        onOpenAutomationsMain={context.onOpenAutomationsMain}
        agentSummaryAction={agentSummaryAction}
        authoritativeAgentType={subagentType}
      />
      {!item.subagentRow.orchestration &&
        item.subagentRow.status === "running" &&
        item.row.status !== "cancelled" &&
        item.row.status !== "error" && (
          <SubagentStopButton
            workId={item.subagentRow.agentId}
            expectedAttempt={item.subagentRow.stopAttempt}
            title={title || subagentType}
            onStopSubagentAttempt={context.onStopSubagentAttempt}
          />
        )}
      {item.subagentRow.orchestration && (
        <OrchestrationRecovery
          row={item.subagentRow}
          context={context}
          key={item.subagentRow.orchestration.attempt}
        />
      )}
    </>
  );

  // 根因：Wave 组根节点已锚定首成员的 data-row-id 与 TID_V4_ROW；若展开态子行再次输出
  // 同值属性，会破坏 Timeline 选区归属与 `[data-row-id]` 唯一定位。
  // 修复依据：nested 模式仅保留内部成员标识，由外层容器唯一持有行级锚点。
  if (nested) {
    return <div data-wave-member-row-id={item.row.rowId}>{block}</div>;
  }

  // Agent 工具行和普通工具行同属工作流，不能在配对壳上额外加 px-4，
  // 否则会和未配对 toolCall 行产生左右缩进差异。
  return (
    <div
      data-row-id={item.row.rowId}
      data-conversation-selectable="true"
      data-testid={testId(TID_V4_ROW, String(item.row.rowId))}
    >
      {block}
    </div>
  );
}
