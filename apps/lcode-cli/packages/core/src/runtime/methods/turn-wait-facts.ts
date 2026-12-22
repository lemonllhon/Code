import { EditDiagnosticsSchema } from "@lcode/contracts";
import { projectPathApi } from "../../tool/project-routing.js";
import type { ToolExecutionResult } from "../deps.js";
import type { RegularTurnLoopState } from "./turn-loop-state.js";

const MAX_RECENT_READS = 8;
const MAX_BATCH_ITEMS = 128;

function recordFullRead(
  state: RegularTurnLoopState,
  result: ToolExecutionResult,
  workspaceKey: string,
) {
  const read = result.readFileStateMetadata;
  if (
    read?.tool !== "Read" ||
    typeof read.path !== "string" ||
    !workspaceKey ||
    read.workspaceKey !== workspaceKey ||
    read.isPartialView !== false ||
    read.needsContentReplay ||
    (read.offset ?? 1) !== 1 ||
    read.limit !== undefined ||
    result.serialization?.truncated ||
    !projectPathApi(read.path).isAbsolute(read.path)
  )
    return;
  // 读取凭据来自工具执行器，不能用模型参数推测已授权范围。大纲使用前还须核对活跃读缓存。
  const paths = (state.waitReadPaths ??= []);
  const index = paths.indexOf(read.path);
  if (index >= 0) paths.splice(index, 1);
  paths.unshift(read.path);
  if (paths.length > MAX_RECENT_READS) paths.pop();
}

export function recordTurnWaitBatch(
  state: RegularTurnLoopState,
  results: readonly ToolExecutionResult[],
  workspaceKey: string,
): void {
  state.waitEditDiagnostics = undefined;
  if (results.length > MAX_BATCH_ITEMS) return;
  const seen = new Set<string>();
  let comparedEdits = 0;
  let newDiagnostics = 0;
  let remaining = MAX_BATCH_ITEMS;
  for (const result of results) {
    if (!result.success || seen.has(result.toolCallId)) continue;
    seen.add(result.toolCallId);
    const { toolName, output } = result;
    if (toolName === "Read") {
      recordFullRead(state, result, workspaceKey);
      continue;
    }
    if (!output || typeof output !== "object") continue;
    const edits =
      toolName === "Edit" || toolName === "Write"
        ? [output]
        : toolName === "ApplyPatch" && "files" in output && Array.isArray(output.files)
          ? output.files
          : [];
    if (edits.length > remaining) return;
    remaining -= edits.length;
    for (const edit of edits) {
      if (!edit || typeof edit !== "object" || !("diagnostics" in edit)) continue;
      // 新增数来自前后对比的完整统计，不能用限量示例的长度或把无诊断能力当作零问题。
      const comparison = EditDiagnosticsSchema.safeParse(edit.diagnostics);
      if (!comparison.success || comparison.data.status !== "compared") continue;
      comparedEdits++;
      newDiagnostics += comparison.data.added.count;
    }
  }
  if (comparedEdits && Number.isSafeInteger(newDiagnostics))
    state.waitEditDiagnostics = { comparedEdits, newDiagnostics };
}

export function collectTurnWaitFacts(state: RegularTurnLoopState) {
  const { memoryRecallMatchCount, historyRecallMatchCount, waitEditDiagnostics } = state;
  return {
    ...(memoryRecallMatchCount ? { memoryMatches: memoryRecallMatchCount } : {}),
    ...(historyRecallMatchCount ? { historyMatches: historyRecallMatchCount } : {}),
    ...waitEditDiagnostics,
  };
}
