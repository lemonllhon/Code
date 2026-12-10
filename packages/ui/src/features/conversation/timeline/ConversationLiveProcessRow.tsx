import type { ReasoningRow, TimelineMarkerRow, ToolCallRow } from "@lcode/shared/lcode-protocol-v4";
import { ConversationLiveToolSummary } from "./ConversationLiveToolSummary.js";
import { ConversationTurnRow } from "./ConversationTurnRow.js";
import type { ConversationRowRenderContext } from "./conversationRowContext.js";
export { ConversationSessionActivityRow } from "./RunningCompactMarkerLabel.js";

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
        <ConversationLiveToolSummary key={row.toolCallId} row={row} context={context} />
      )}
    </div>
  );
}
