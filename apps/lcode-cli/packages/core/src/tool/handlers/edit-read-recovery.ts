import { EditErrorCode, type EditReplacement } from "@lcode/contracts";
import type { ToolExecutionContext, ToolHandlerFailure } from "../types.js";
import type { EditReadRecoveryReason } from "../read-file-state-invalidation.js";
import { findLatestReadFileState, invalidateReadFileState } from "../read-file-state.js";
import { normalizeLineEndings } from "../edit-matchers.js";

const RECOVERY_READ_LINES = 200;
const RECOVERY_CONTEXT_LINES = 20;
const MAX_ANCHOR_CHECKS = 4;
const MIN_ANCHOR_LENGTH = 12;
const REASON_DETAILS: Record<EditReadRecoveryReason, string> = {
  missing_read:
    "No usable read observation exists for this exact file_path in the current runtime. Search results and unrecognized shell output do not establish an editable observation.",
  partial_read: "The latest read was truncated; it is not an editable read observation.",
  stale_read: "The file changed after the read observation.",
  old_string_not_found: "The proposed old_string does not match the current file.",
  ambiguous_old_string: "The proposed old_string does not identify a unique replacement.",
};

export function recoverEditReadFailure<T extends ToolHandlerFailure & { failedEditIndex?: number }>(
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
  const readInstruction =
    reason === "old_string_not_found"
      ? describeMismatchRead(edit.content, edit.replacements, failure.failedEditIndex ?? 0)
      : reason === "stale_read" &&
          lastRead &&
          !lastRead.revisionId &&
          (edit.replacements.length > 1 || edit.replacements[0]?.replace_all)
        ? "Read the complete file before retrying the batch or replace_all on this file system."
        : `Next call Read for this same file_path with explicit offset ${Math.max(1, lastRead?.offset ?? 1)} and limit ${RECOVERY_READ_LINES}, or search for the affected symbol and Read its range.`;
  // additional_edits 共用一次原子提交，失败后仅重试其中一项会遗漏未提交的其他项。
  const batch = edit.replacements.length > 1;
  const writeOutcome = batch ? "The entire batch left the file unchanged." : "Nothing was written.";
  const retryInstruction = batch
    ? "Correct the replacements from the returned text and retry the whole failed batch. For each later old_string, account for the staged changes from earlier replacements."
    : "Rebuild old_string from the returned text without line-number prefixes and retry only this failed call.";
  return {
    ...failure,
    message: [
      failure.message,
      `Recovery [${reason}]: ${REASON_DETAILS[reason]}`,
      readInstruction,
      `${writeOutcome} Previous Reads for this file are invalid.`,
      `${retryInstruction} Do not replay successful separate calls.`,
    ].join("\n"),
  };
}

function describeMismatchRead(
  content: string,
  replacements: readonly EditReplacement[],
  failedIndex: number,
): string {
  const oldString = normalizeLineEndings(replacements[failedIndex]!.old_string);
  const originalIndex = failedIndex > 0 ? uniqueIndexOf(content, oldString) : undefined;
  if (originalIndex !== undefined) {
    const line = lineAt(content, originalIndex);
    return `Earlier replacements changed the staged text. This old_string exists in the original file at line ${line}. ${readNear(line)}`;
  }
  // 最后一次 Read 可能在另一段。只报告当前版本中可唯一核实的整行位置。
  const anchor = findExactAnchorLine(content, oldString);
  return anchor === undefined
    ? "Search this file for a stable identifier or nearby unchanged text. Next call Read for this same file_path around the verified match."
    : `A unique line from old_string still exists at line ${anchor}. ${readNear(anchor)}`;
}

function findExactAnchorLine(content: string, oldString: string): number | undefined {
  if (!oldString.includes("\n")) return undefined;
  const checked = new Set<string>();
  let anchor: number | undefined;
  for (const text of oldString.split("\n")) {
    if (text.trim().length < MIN_ANCHOR_LENGTH || checked.has(text)) continue;
    checked.add(text);
    const index = uniqueIndexOf(content, text, true);
    if (index !== undefined) {
      const line = lineAt(content, index);
      if (anchor !== undefined && Math.abs(line - anchor) > RECOVERY_CONTEXT_LINES)
        return undefined;
      anchor ??= line;
    }
    if (checked.size === MAX_ANCHOR_CHECKS) break;
  }
  return anchor;
}

function uniqueIndexOf(content: string, search: string, wholeLine = false): number | undefined {
  if (!search) return undefined;
  let found: number | undefined;
  for (
    let index = content.indexOf(search);
    index !== -1;
    index = content.indexOf(search, index + 1)
  ) {
    const end = index + search.length;
    if (
      wholeLine &&
      ((index > 0 && content[index - 1] !== "\n") ||
        (end < content.length && content[end] !== "\n"))
    )
      continue;
    if (found !== undefined) return undefined;
    found = index;
  }
  return found;
}

function lineAt(content: string, index: number): number {
  let line = 1;
  for (
    let next = content.indexOf("\n");
    next !== -1 && next < index;
    next = content.indexOf("\n", next + 1)
  ) {
    line++;
  }
  return line;
}

function readNear(line: number): string {
  return `Next call Read for this same file_path with explicit offset ${Math.max(1, line - RECOVERY_CONTEXT_LINES)} and limit ${RECOVERY_READ_LINES}.`;
}
