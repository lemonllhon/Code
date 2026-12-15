import {
  CoreErrorType,
  EditInputJsonSchema,
  EditInputSchema,
  EditOutputJsonSchema,
  EditOutputSchema,
  EditErrorCode,
  createCoreError,
  isFileSystemPortError,
  type EditReplacement,
} from "@lcode/contracts";
import type { ToolHandler, ToolEntry } from "../types.js";
import { normalizeLineEndings } from "../edit-matchers.js";
import { resolveWorkspacePath } from "../path-policy.js";
import { elapsedMsSince } from "./tool-perf.js";
import {
  createEditTrace,
  statEditableFile,
  createMissingEditFileMessage,
  getEditableReadStateFailure,
} from "./edit-file-access.js";
import { editFailure, planEditReplacements } from "./edit-replacements.js";
import { writeEditResult } from "./edit-commit.js";
import { COMMITTED_FILE_READ_NOTICE } from "../file-freshness-guidance.js";
import { recoverEditReadFailure } from "./edit-read-recovery.js";
import { editModelPath, formatEditDiagnostics } from "./edit-diagnostics.js";
const MAX_EDIT_FILE_SIZE_BYTES = 1024 * 1024 * 1024;
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
const EDIT_PROVIDER_DESCRIPTION = [
  "Performs exact string replacement in a file.",
  "",
  "- Read the target file before editing its existing contents. Use search matches, including PowerShell Select-String, to locate the lines to Read.",
  "- `old_string` must match the file exactly, including indentation, and be unique — the edit fails otherwise. Strip the Read line prefix (line number + tab) before matching. For single-line edits, include 1-2 stable surrounding lines when practical.",
  "- `replace_all: true` replaces every occurrence instead.",
  "- Group known changes to this file in one call: put the first replacement in old_string/new_string and up to 31 more in additional_edits. Each later old_string must match the text after earlier replacements. Any failure rolls back the whole batch. The file is written once with its original version check.",
].join("\n");
function formatEditModelContent(output: unknown): string {
  const filePath = isRecord(output) ? editModelPath(output) : "the file";
  const userModified = isRecord(output) && output.userModified === true;
  const replaceAll = isRecord(output) && output.replaceAll === true;
  const modifiedNote = userModified
    ? ".  The user modified your proposed changes before accepting them. "
    : "";
  const freshnessSuffix =
    (userModified ? "" : COMMITTED_FILE_READ_NOTICE) +
    formatEditDiagnostics(isRecord(output) ? output.diagnostics : undefined);
  if (isRecord(output) && typeof output.appliedEdits === "number") {
    return `The file ${filePath} has been updated successfully in one atomic edit (${output.appliedEdits} replacements).${freshnessSuffix}`;
  }

  if (replaceAll) {
    return `The file ${filePath} has been updated${modifiedNote}. All occurrences were successfully replaced.${freshnessSuffix}`;
  }

  return `The file ${filePath} has been updated successfully${modifiedNote}.${freshnessSuffix}`;
}

const editHandler: ToolHandler = async (input, context) => {
  const parsed = EditInputSchema.parse(input);
  const { file_path, old_string, new_string, replace_all, additional_edits } = parsed;
  const replacements: EditReplacement[] = [parsed, ...(additional_edits ?? [])];
  const fileSystemPort = context.fileSystemPort;
  if (!fileSystemPort)
    throw createCoreError(
      CoreErrorType.ConfigurationError,
      "FileSystemPort is not configured for Edit tool",
      { context: { toolCallId: context.toolCallId, toolName: "Edit" }, recoverable: false },
    );
  if (old_string === new_string)
    return editFailure(
      EditErrorCode.NO_CHANGE,
      "No changes to make: old_string and new_string are exactly the same.",
      0,
      replacements.length,
    );
  // 空路径必须保持 Edit 的稳定业务错误，不能交给 path-policy 抛出未归一化异常。
  if (!file_path) return editFailure(EditErrorCode.INVALID_PATH, "Tool path must not be empty");
  context.abortSignal?.throwIfAborted();
  const filePath = resolveWorkspacePath({
    inputPath: file_path,
    operation: "write",
    workingDirectory: context.workingDirectory,
    workspaceRoot: context.workspaceRoot,
  });
  const stat = await statEditableFile(filePath, context);
  if (!stat && old_string !== "")
    return editFailure(
      EditErrorCode.FILE_NOT_EXIST,
      await createMissingEditFileMessage(filePath, context),
    );
  if (stat && stat.sizeBytes > MAX_EDIT_FILE_SIZE_BYTES)
    return editFailure(
      EditErrorCode.FILE_TOO_LARGE,
      "File is too large to edit (1GB). Maximum editable file size is 1GB.",
    );
  const readStartedAt = Date.now();
  let read;
  if (stat) {
    try {
      read = await fileSystemPort.readTextFile(
        { path: filePath, trace: createEditTrace(context) },
        { signal: context.abortSignal },
      );
    } catch (error) {
      if (isFileSystemPortError(error) && error.code === "unsupported") {
        throw createCoreError(
          CoreErrorType.ToolExecutionFailed,
          `Cannot edit '${filePath}' because it appears to be a binary or unsupported-encoding file. Edit only supports UTF-8/text files.`,
          {
            cause: error,
            context: { code: "edit_unsupported_binary_file", filePath },
            recoverable: true,
          },
        );
      }
      throw error;
    }
  }
  const fsReadMs = read ? elapsedMsSince(readStartedAt) : 0;
  const content = normalizeLineEndings(read?.content ?? "");
  if (old_string === "" && content.trim() !== "")
    return editFailure(
      EditErrorCode.FILE_EXISTS_NO_OLD_STRING,
      "Cannot create new file - file already exists.",
      0,
      replacements.length,
    );
  if (old_string !== "" && filePath.endsWith(".ipynb"))
    return editFailure(
      EditErrorCode.NOTEBOOK_FILE,
      "File is a Jupyter Notebook. Use the NotebookEdit to edit this file.",
    );
  if (read) {
    const failure = getEditableReadStateFailure(
      filePath,
      read,
      context.readFileState,
      replacements.length === 1 && !replace_all ? old_string : undefined,
    );
    if (failure)
      return recoverEditReadFailure(failure, filePath, context, { content, replacements });
  }
  const matchStartedAt = Date.now();
  const planned = planEditReplacements(content, replacements);
  if (!planned.result)
    return recoverEditReadFailure(planned, filePath, context, { content, replacements });
  const patchMatchMs = elapsedMsSince(matchStartedAt);
  await context.prepareEditDiagnostics?.(
    filePath,
    read?.content ?? null,
    planned.newContent,
    read?.lineEndings ?? "LF",
  );
  context.abortSignal?.throwIfAborted();
  return writeEditResult({
    context,
    filePath,
    inputFilePath: file_path,
    originalFile: content,
    ...planned,
    read,
    replaceAll: replace_all,
    fsReadMs,
    patchMatchMs,
    ...(additional_edits ? { appliedEdits: replacements.length } : {}),
  });
};
export const editToolEntry: ToolEntry = {
  capability: "Replace exact text in a file through the file-system adapter",
  metadata: {
    name: "Edit",
    description: EDIT_PROVIDER_DESCRIPTION,
    readOnly: false,
    destructive: false,
    concurrentSafe: false,
    timeoutMs: 30000,
    maxOutputBytes: 1_000_000,
    sideEffectScope: "workspace",
    riskLevel: "medium",
    needsApproval: true,
  },
  handler: editHandler,
  formatModelContent: formatEditModelContent,
  inputSchema: EditInputJsonSchema,
  outputSchema: EditOutputJsonSchema,
  runtimeInputSchema: EditInputSchema,
  runtimeOutputSchema: EditOutputSchema,
  permission: {
    permission: "edit",
    reason: "Edit modifies file contents through the file-system adapter",
    riskLevel: "medium",
    sideEffectScope: "workspace",
    needsApproval: true,
    patternSources: ["path"],
    alwaysAllowPatternSources: ["path"],
    denyPriority: "beforeAsk",
  },
  resultBudget: {
    maxInlineBytes: 1_000_000,
    maxModelBytes: 100_000,
    strategy: "truncate",
    preview: {
      maxBytes: 100_000,
      direction: "head",
    },
  },
  timeout: {
    defaultMs: 30000,
    maxMs: 30000,
    allowCallOverride: false,
  },
  cancellation: {
    supported: true,
    cleanup: "bestEffort",
    userVisibleMessage: "Edit was cancelled before the file operation completed",
  },
  trace: {
    required: true,
    propagateToAdapters: true,
    recordInput: "summary",
    recordOutput: "summary",
  },
};
