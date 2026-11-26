import { EditErrorCode } from "@lcode/contracts";
import type { ToolExecutionContext, ToolHandlerFailure } from "../types.js";
import type { EditReadRecoveryReason } from "../read-file-state-invalidation.js";
import { findLatestReadFileState, invalidateReadFileState } from "../read-file-state.js";

const RECOVERY_READ_LINES = 200;
const REASON_DETAILS: Record<EditReadRecoveryReason, string> = {
  missing_read:
    "No usable read observation exists for this exact file_path in the current runtime. Search results and unrecognized shell output do not establish an editable observation.",
  partial_read: "The latest read was truncated; it is not an editable read observation.",
  stale_read: "The file changed after the read observation.",
  old_string_not_found: "The proposed old_string does not match the current file.",
  ambiguous_old_string: "The proposed old_string does not identify a unique replacement.",
};

export function recoverEditReadFailure<T extends ToolHandlerFailure>(
  failure: T,
  filePath: string,
  context: ToolExecutionContext,
): T {
  const lastRead = findLatestReadFileState(context.readFileState, filePath);
  const reason: EditReadRecoveryReason | undefined =
    failure.errorCode === EditErrorCode.FILE_NOT_READ
      ? lastRead?.isPartialView
        ? "partial_read"
        : "missing_read"
      : failure.errorCode === EditErrorCode.STALE_FILE
        ? "stale_read"
        : failure.errorCode === EditErrorCode.OLD_STRING_NOT_FOUND
          ? "old_string_not_found"
          : failure.errorCode === EditErrorCode.AMBIGUOUS_REPLACE
            ? "ambiguous_old_string"
            : undefined;
  if (!reason) return failure;
  context.abortSignal?.throwIfAborted();
  // 根因：错误补丁仍保留已读缓存，重读可能只得到 file_unchanged，模型无法重建补丁。
  // 只撤销当前路由同文件的观察；失败本身绝不回读授权或重放写入。
  const invalidatedEntries = invalidateReadFileState(context.readFileState, filePath);
  context.recordReadFileStateInvalidation?.({
    schemaVersion: 1,
    path: filePath,
    workspaceKey: context.workspaceIdentity?.trim() || context.workspaceRoot,
    reason,
    invalidatedEntries,
  });
  const offset = Math.max(1, lastRead?.offset ?? 1);
  return {
    ...failure,
    message: [
      failure.message,
      `Recovery [${reason}]: ${REASON_DETAILS[reason]}`,
      "No edit was applied; the entire edit batch left the file unchanged. Previous read observations for this file are now invalid.",
      `Next call Read for this same file_path with explicit offset ${offset} and limit ${RECOVERY_READ_LINES}, or search for the affected symbol and Read its range.`,
      "Rebuild old_string from the returned text (without line-number prefixes), then resubmit only the failed edit. Do not repeat the same patch or replay successful sibling edits.",
    ].join("\n"),
  };
}
