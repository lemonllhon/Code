import { getCompactToolCallSummary } from "@lcode/shared";
import type { ToolCallRow, TurnHeaderRow } from "@lcode/shared/lcode-protocol-v4";
import type { ConversationStoreState } from "@/features/conversation/timeline/conversationProjectionStore.js";
import { currentSessionPetActivity } from "./currentSessionPetActivity.js";
import type { PetExpression } from "./PetSprite.js";

export interface PetRecentAction {
  key: number;
  kind: "tool" | "thinking";
  label?: string;
  detail?: string;
  running: boolean;
}
export type PetTaskStage = PetExpression | "preparing" | "thinking" | "tool" | "replying";
export interface PetSessionSummary {
  status: PetExpression;
  details: {
    title: string;
    provider: string;
    model: string;
    turn?: TurnHeaderRow;
    visibleStepCount: number;
    recent: PetRecentAction[];
    stage: PetTaskStage;
    plan?: { completed: number; total: number };
  } | null;
}

const short = (text: string, limit = 160) => text.replace(/\s+/g, " ").trim().slice(0, limit);
function toolSummary(row: ToolCallRow): PetRecentAction {
  const source = row.input && typeof row.input === "object" ? row.input : {};
  // 桌面气泡只展示路径/命令摘要，不能把工具 prompt、输出或原始输入 JSON 暴露在桌面。
  const input = Object.fromEntries(
    ["command", "path", "file_path", "filePath"].flatMap((key) => {
      const value = (source as Record<string, unknown>)[key];
      return typeof value === "string" ? [[key, short(value)]] : [];
    }),
  );
  const summary = getCompactToolCallSummary({
    title: short(row.toolName, 64),
    kind: row.toolName,
    input,
  });
  return {
    key: row.rowId,
    kind: "tool",
    label: summary.primaryText,
    detail: summary.secondaryText,
    running: row.status === "running" || row.status === "inputStreaming",
  };
}

/** 从当前 pane 的同一快照派生有界摘要，不重新查询任务或订阅历史。 */
export function currentSessionPetSummary(
  sessionId: string | null,
  projection: Pick<ConversationStoreState, "status" | "snapshot">,
): PetSessionSummary {
  const status = currentSessionPetActivity(sessionId, projection);
  const snapshot = projection.snapshot;
  if (!sessionId || snapshot?.sessionId !== sessionId || projection.status !== "live")
    return { status, details: null };
  const rows = snapshot.rows.window;
  const latestTurn = rows.findLast((row): row is TurnHeaderRow => row.kind === "turnHeader");
  // A 区已进入新运行轮、B 区尚未到达新 header 时，不能将上一轮完成行当作当前操作。
  const awaitingTurn =
    status === "running" && latestTurn !== undefined && latestTurn.state !== "running";
  const turn = awaitingTurn ? undefined : latestTurn;
  const turnId = turn?.turnId ?? rows.at(-1)?.turnId;
  const currentRows = awaitingTurn ? [] : rows.filter((row) => row.turnId === turnId);
  const recent: PetRecentAction[] = [];
  let visibleStepCount = 0;
  for (const row of currentRows) {
    if (row.kind === "toolCall") {
      recent.push(toolSummary(row));
      visibleStepCount++;
    }
    if (row.kind === "reasoning")
      recent.push({ key: row.rowId, kind: "thinking", running: row.state === "streaming" });
  }
  let stage: PetTaskStage = status;
  if (status === "running") {
    const latest = currentRows.findLast(
      (row) => row.kind === "reasoning" || row.kind === "assistantText",
    );
    if (recent.some((row) => row.kind === "tool" && row.running)) stage = "tool";
    else if (latest?.kind === "assistantText" && latest.state === "streaming") stage = "replying";
    else if (latest?.kind === "reasoning" && latest.state === "streaming") stage = "thinking";
    else if (snapshot.control.phase === "prewarming") stage = "preparing";
  }
  const plan = snapshot.plan?.items;
  return {
    status,
    details: {
      title: short(snapshot.meta.title, 200),
      provider: short(snapshot.config.provider, 64),
      model: short(snapshot.config.model, 100),
      turn,
      visibleStepCount,
      recent: recent.slice(-3),
      stage,
      plan: plan?.length
        ? {
            completed: plan.filter((item) => item.status === "completed").length,
            total: plan.length,
          }
        : undefined,
    },
  };
}
