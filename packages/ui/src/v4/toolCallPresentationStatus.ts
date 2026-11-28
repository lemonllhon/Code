import {
  canDeferForDirectoryInstructions,
  DIRECTORY_INSTRUCTIONS_DEFERRED,
  DIRECTORY_INSTRUCTIONS_DEFERRED_MESSAGE,
} from "@lcode/shared/instruction-file-contract";
import type { ToolCallRow } from "@lcode/shared/lcode-protocol-v4";

export function toolCallPresentationStatus(row: ToolCallRow) {
  if (row.status !== "error" || !row.error) return row.status;
  const { code, message } = row.error;
  // 旧实时事件和冷恢复记录只有通用错误码。只对可暂缓工具匹配完整的固定原因，保留真实执行错误。
  if (
    code === DIRECTORY_INSTRUCTIONS_DEFERRED ||
    (canDeferForDirectoryInstructions(row.toolName) &&
      (code === "tool_execution_failed" || code === "fault.runtime.toolFailed") &&
      message === DIRECTORY_INSTRUCTIONS_DEFERRED_MESSAGE)
  )
    return "deferred";
  return row.status;
}
