import { EditErrorCode, type EditReplacement } from "@lcode/contracts";
import type { ToolExecutionContext } from "../types.js";
import {
  shouldEvictReadAuthorization,
  type EditReadRecoveryReason,
} from "../read-file-state-invalidation.js";
import {
  findLatestReadFileState,
  invalidateReadFileState,
  markReadFileStateNeedsContentReplay,
} from "../read-file-state.js";
import { normalizeLineEndings } from "../edit-matchers.js";
import type { EditFailure } from "./edit-replacements.js";
import { locateMismatchInContent } from "./edit-recovery-locator.js";

const RECOVERY_READ_LINES = 200;
const RECOVERY_CONTEXT_LINES = 20;
const MAX_REPORTED_BATCH_FAILURES = 4;
const REASON_DETAILS: Record<EditReadRecoveryReason, string> = {
  missing_read:
    "No usable read observation exists for this exact file_path in the current runtime. Search results and unrecognized shell output do not establish an editable observation.",
  partial_read: "The latest read was truncated; it is not an editable read observation.",
  stale_read: "The file changed after the read observation.",
  old_string_not_found: "The proposed old_string does not match the current file.",
  ambiguous_old_string: "The proposed old_string does not identify a unique replacement.",
};

export function recoverEditReadFailure<T extends EditFailure>(
  failure: T,
  filePath: string,
  context: ToolExecutionContext,
  edit: { content: string; replacements: readonly EditReplacement[] },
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
  // 根因：stale/missing/partial 必须作废授权强制重读；old_string_not_found/ambiguous
  // 磁盘版本未变，保留同版本授权并仅置位 needsContentReplay，既允许模型直接修正重试，
  // 又能保证主动重读返回完整正文而非 file_unchanged。
  const evict = shouldEvictReadAuthorization(reason);
  const affectedEntries = evict
    ? invalidateReadFileState(context.readFileState, filePath)
    : markReadFileStateNeedsContentReplay(context.readFileState, filePath);
  context.recordReadFileStateInvalidation?.({
    schemaVersion: 1,
    path: filePath,
    workspaceKey: context.workspaceIdentity?.trim() || context.workspaceRoot,
    reason,
    invalidatedEntries: affectedEntries,
  });

  const location =
    reason === "old_string_not_found"
      ? locateMismatchInContent({
          originalContent: edit.content,
          stagedContent: failure.stagedContent,
          oldString: normalizeLineEndings(edit.replacements[failure.failedEditIndex ?? 0]!.old_string),
          failedIndex: failure.failedEditIndex ?? 0,
          includeSnippet: Boolean(lastRead && !lastRead.isPartialView),
        })
      : { kind: "none" as const };

  const readInstruction =
    reason === "old_string_not_found"
      ? formatMismatchInstruction(location)
      : reason === "stale_read" &&
          lastRead &&
          !lastRead.revisionId &&
          (edit.replacements.length > 1 || edit.replacements[0]?.replace_all)
        ? "Read the complete file before retrying the batch or replace_all on this file system."
        : `Next call Read for this same file_path with explicit offset ${Math.max(1, lastRead?.offset ?? 1)} and limit ${RECOVERY_READ_LINES}, or search for the affected symbol and Read its range.`;

  const batch = edit.replacements.length > 1;
  const writeOutcome = batch ? "The entire batch left the file unchanged." : "Nothing was written.";
  const stateOutcome = evict
    ? "Previous Reads for this file are invalid."
    : "Your Read observation for this unchanged file remains valid (any reread will return full text).";
  const retryInstruction = batch
    ? "Correct the replacements from the returned text and retry the whole failed batch. For each later old_string, account for the staged changes from earlier replacements."
    : location.kind !== "none" && location.snippet
      ? "Rebuild old_string directly from the snippet below without line-number prefixes and retry only this failed call (or call Read if you need wider context)."
      : "Rebuild old_string from the returned text without line-number prefixes and retry only this failed call.";

  const batchSummary = formatAdditionalBatchFailures(failure, edit.content, edit.replacements);
  const snippetBlock =
    location.kind !== "none" && location.snippet
      ? `Current file context near line ${location.line}:\n${location.snippet}`
      : undefined;

  // 保持 failure.message 简短无源码供 UI/日志展示；完整恢复指令与局部快照仅写入 modelMessage。
  const modelMessage = [
    failure.message,
    `Recovery [${reason}]: ${REASON_DETAILS[reason]}`,
    ...(batchSummary ? [batchSummary] : []),
    readInstruction,
    `${writeOutcome} ${stateOutcome}`,
    `${retryInstruction} Do not replay successful separate calls.`,
    ...(snippetBlock ? [snippetBlock] : []),
  ].join("\n");

  // 剥离 stagedContent / additionalFailures，避免源码正文进入 error.context 日志。
  const { stagedContent: _staged, additionalFailures: _extra, ...cleanFailure } = failure;
  return {
    ...cleanFailure,
    modelMessage,
  } as T;
}

function formatMismatchInstruction(
  location: ReturnType<typeof locateMismatchInContent>,
): string {
  if (location.kind === "staged_conflict") {
    return `Earlier replacements changed the staged text. This old_string exists in the original file at line ${location.line}. ${readNear(location.line)}`;
  }
  if (location.kind === "multiline_anchor") {
    return `A unique line from old_string still exists at line ${location.line}. ${readNear(location.line)}`;
  }
  if (location.kind === "singleline_close") {
    return `A close single-line match exists at line ${location.line}. ${readNear(location.line)}`;
  }
  return "Search this file for a stable identifier or nearby unchanged text. Next call Read for this same file_path around the verified match.";
}

function formatAdditionalBatchFailures(
  failure: EditFailure,
  content: string,
  replacements: readonly EditReplacement[],
): string | undefined {
  const extra = failure.additionalFailures;
  if (!extra || extra.length === 0) return undefined;
  const shown = extra.slice(0, MAX_REPORTED_BATCH_FAILURES).map((item) => {
    const loc =
      item.errorCode === EditErrorCode.OLD_STRING_NOT_FOUND
        ? locateMismatchInContent({
            originalContent: content,
            stagedContent: failure.stagedContent,
            oldString: normalizeLineEndings(replacements[item.index]!.old_string),
            failedIndex: item.index,
            includeSnippet: false,
          })
        : { kind: "none" as const };
    const lineNote = loc.kind !== "none" ? ` (near line ${loc.line})` : "";
    return `- ${item.message}${lineNote}`;
  });
  const overflow =
    extra.length > MAX_REPORTED_BATCH_FAILURES
      ? `\n- ...and ${extra.length - MAX_REPORTED_BATCH_FAILURES} more failing edits in this batch.`
      : "";
  return `Additional batch failures (${extra.length}):\n${shown.join("\n")}${overflow}`;
}

function readNear(line: number): string {
  return `Next call Read for this same file_path with explicit offset ${Math.max(1, line - RECOVERY_CONTEXT_LINES)} and limit ${RECOVERY_READ_LINES}.`;
}
