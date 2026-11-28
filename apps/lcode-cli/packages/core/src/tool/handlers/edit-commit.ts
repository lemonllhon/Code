import {
  CoreErrorType,
  createCoreError,
  type EditOutput,
  type FileSystemReadTextResult,
} from "@lcode/contracts";
import type { ReadFileStateEntry, ReadFileStateMap, ToolExecutionContext } from "../types.js";
import { createStructuredPatch } from "../diff.js";
import { stampMemoryOriginSessionId } from "../../memory/origin-session.js";
import {
  createReadFileStateKey,
  findLatestReadFileState,
  normalizeReadFileStateMtimeMs,
} from "../read-file-state.js";
import { createReadFileStateMetadataFromEntry } from "../read-file-state-metadata.js";
import {
  attachToolExecutionTelemetry,
  elapsedMsSince,
  fileByteCount,
  workspaceKind,
} from "./tool-perf.js";
import { createEditTrace } from "./edit-file-access.js";

export async function writeEditResult(input: {
  context: ToolExecutionContext;
  filePath: string;
  inputFilePath: string;
  originalFile: string;
  actualOldString: string;
  actualNewString: string;
  newContent: string;
  read?: FileSystemReadTextResult;
  replaceAll: boolean;
  fsReadMs: number;
  patchMatchMs: number;
  matchAttempts: number;
  matchStrategy?: string;
  matchCandidateCount?: number;
  appliedEdits?: number;
}): Promise<EditOutput> {
  const fileSystemPort = input.context.fileSystemPort;
  if (!fileSystemPort) {
    throw createCoreError(
      CoreErrorType.ConfigurationError,
      "FileSystemPort is not configured for Edit tool",
      {
        context: {
          toolCallId: input.context.toolCallId,
          toolName: "Edit",
        },
        recoverable: false,
      },
    );
  }

  const contentToWrite = stampMemoryOriginSessionId({
    content: input.newContent,
    filePath: input.filePath,
    memoryRoot: input.context.memoryRoot,
    sessionId: input.context.sessionId,
  });
  const writeStartedAt = Date.now();
  const writeResult = await fileSystemPort.writeTextFile(
    {
      path: input.filePath,
      content: contentToWrite,
      encoding: input.read?.encoding,
      lineEndings: input.read?.lineEndings ?? detectLineEndings(input.originalFile),
      createParents: true,
      atomic: true,
      // 新建分支只有缺失 stat，提交时仍须不存在，避免覆盖检查后由其他 writer 新建的文件。
      ...(input.read ? { expectedRevision: input.read.revision } : { expectedMissing: true }),
      trace: createEditTrace(input.context),
    },
    { signal: input.context.abortSignal },
  );
  input.context.recordFileMutation?.(input.filePath);
  const fsWriteMs = elapsedMsSince(writeStartedAt);

  const readFileStateEntry = updateReadFileStateAfterEdit(
    input.context.readFileState,
    input.filePath,
    contentToWrite,
    writeResult.revision,
  );
  recordReadFileStateMetadata(input.context, readFileStateEntry);

  const structuredPatch = createStructuredPatch({
    filePath: input.inputFilePath,
    oldContent: input.originalFile,
    newContent: contentToWrite,
  });
  // perf 里 totalBytes/maxFileBytes 语义相同，缓存结果避免大文件编辑时重复扫描新内容。
  const newContentBytes = fileByteCount(contentToWrite);

  return attachToolExecutionTelemetry(
    {
      ...(input.appliedEdits ? { appliedEdits: input.appliedEdits } : {}),
      filePath: input.inputFilePath,
      oldString: input.actualOldString,
      newString: input.actualNewString,
      originalFile: input.originalFile,
      structuredPatch,
      userModified: false,
      replaceAll: input.replaceAll,
      matchStrategy: input.matchStrategy,
      matchCandidateCount: input.matchCandidateCount,
    } satisfies EditOutput,
    {
      detail: {
        kind: "patch",
        filesystem: {
          readMs: input.fsReadMs,
          writeMs: fsWriteMs,
          fileCount: 1,
          totalBytes: newContentBytes,
          maxFileBytes: newContentBytes,
          workspaceKind: workspaceKind(input.context),
        },
        patch: {
          matchMs: input.patchMatchMs,
          hunkCount: structuredPatch.length,
          matchAttempts: input.matchAttempts,
        },
      },
    },
  );
}

function updateReadFileStateAfterEdit(
  readFileState: ReadFileStateMap | undefined,
  filePath: string,
  content: string,
  revision: FileSystemReadTextResult["revision"] | undefined,
): ReadFileStateEntry | undefined {
  if (!readFileState) return undefined;
  const previous = findLatestReadFileState(readFileState, filePath);
  const entry: ReadFileStateEntry = {
    path: filePath,
    content,
    offset: undefined,
    limit: undefined,
    isPartialView: false,
    readAt: new Date(),
    // Edit 只向模型回传提交结果；压缩前的正文仍需由下一次 Read 返回。
    contentToolCallId: previous?.contentToolCallId,
    needsContentReplay:
      !previous ||
      previous.needsContentReplay ||
      previous.isPartialView ||
      previous.sourceTool === "Bash" ||
      previous.limit !== undefined ||
      (previous.offset ?? 1) > 1,
    sourceTool: "Edit",
    revisionId: revision?.id,
    mtimeMs: normalizeReadFileStateMtimeMs(revision?.mtimeMs),
    sizeBytes: revision?.sizeBytes ?? Buffer.byteLength(content, "utf8"),
  };
  readFileState.set(createReadFileStateKey(filePath, 1, undefined), entry);
  return entry;
}

function recordReadFileStateMetadata(
  context: ToolExecutionContext,
  entry: ReadFileStateEntry | undefined,
): void {
  if (!context.recordReadFileStateMetadata) return;
  const metadata = createReadFileStateMetadataFromEntry({
    completedAt: entry?.readAt ?? new Date(),
    entry,
    toolName: "Edit",
  });
  if (metadata) context.recordReadFileStateMetadata(metadata);
}

function detectLineEndings(content: string): "LF" | "CRLF" {
  let crlfCount = 0;
  let lfCount = 0;
  for (let index = 0; index < content.length; index += 1) {
    if (content[index] !== "\n") continue;
    if (index > 0 && content[index - 1] === "\r") {
      crlfCount += 1;
    } else {
      lfCount += 1;
    }
  }
  return crlfCount > lfCount ? "CRLF" : "LF";
}
