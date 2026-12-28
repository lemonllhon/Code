import { DIRECTORY_INSTRUCTIONS_DEFERRED } from "../extensions/instructionFileContract.js";

/** 本次响应只开放待办更新。其他工具在派发前被拒绝，不表示已经排队。 */
export const TODO_REVIEW_REQUIRED = "todo_review_required";

/** 冷恢复只认可执行器已确认的未执行原因，不能任意透传旧工具的 metadata。 */
export function isPreservedToolDeferral(
  type: unknown,
): type is typeof DIRECTORY_INSTRUCTIONS_DEFERRED | typeof TODO_REVIEW_REQUIRED {
  return type === DIRECTORY_INSTRUCTIONS_DEFERRED || type === TODO_REVIEW_REQUIRED;
}

// 旧版本将本次准入拒绝记成通用工具错误，冷恢复还会丢失原错误码。
// 只认可旧执行器的完整固定诊断，无法从它推断是待办检查还是其他工具限制。
const legacyNotExposed =
  "Tool is not exposed in this request. Call ToolSearch first, then use the tool in the next model request.";

export function toolNonExecutionReason(
  error: { code: string; message: string } | undefined,
): "todoReview" | "unavailable" | undefined {
  if (!error) return;
  if (error.code === TODO_REVIEW_REQUIRED) return "todoReview";
  if (
    (error.code === "tool_not_found" || error.code === "fault.runtime.toolFailed") &&
    error.message === legacyNotExposed
  )
    return "unavailable";
}
