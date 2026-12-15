// ============================================================
// Read Tool Handler
// ============================================================

import type {
  ReadFileStateEntry,
  ReadFileStateMap,
  ToolExecutionContext,
  ToolHandler,
  ToolEntry,
} from "../types.js";
import {
  CoreErrorType,
  READ_DEFAULT_MAX_LINES,
  READ_MAX_FILE_SIZE_BYTES,
  ReadInputJsonSchema,
  ReadInputSchema,
  ReadOutputJsonSchema,
  ReadOutputSchema,
  createCoreError,
  isFileSystemPortError,
  type ReadOutput,
  type ReadTextOutput,
  type FileSystemStatResult,
} from "@lcode/contracts";
import { resolveWorkspacePath } from "../path-policy.js";
import {
  createReadFileStateKey,
  findLatestReadFileState,
  normalizeReadFileStateMtimeMs,
} from "../read-file-state.js";
import { selectAdaptiveRead, READ_CONTEXT_BEFORE_LINES } from "./read-selection.js";
import { createReadTrace, createMissingReadFileMessage } from "./read-file-access.js";
import { readDirectoryTargetError, recoverDirectoryRead } from "./file-target-recovery.js";
import { createReadFileStateMetadata } from "../read-file-state-metadata.js";
import { inferImageMimeFromPath, readImageFile } from "./read-image.js";
import { inferVideoMimeFromPath } from "../../runtime/helpers/attachment-video.js";
import { readVideoFile } from "./read-video.js";
import { readTextFileForModel } from "./read-text.js";
import { formatReadModelContent } from "./read-model-content.js";
import { parseReadInput, validateReadInput } from "./read-input.js";
import {
  isPdfPath,
  READ_PDF_TOOL_TIMEOUT_MS,
  readPdfFile,
  resolveReadInputSchema,
  resolveReadProviderDescription,
  resolveReadTimeoutBudgetMs,
} from "./read-pdf.js";

export { addReadLineNumbers } from "./read-text.js";

const READ_PROVIDER_DESCRIPTION = [
  "Reads a file from the local filesystem.",
  "",
  "- `file_path` must be the absolute path to a specific file. Find files with Glob and search their contents with Grep.",
  `- Text without offset/limit uses adaptive context, not a fixed 200-line page. Small/coherent files can be read fully; use focus_line from a known search hit for larger files. read_mode full requests the whole text within safety budgets. Explicit offset/limit remains exact (${READ_DEFAULT_MAX_LINES} is a suggested continuation size).`,
  "- Search for the relevant symbol or heading, then use offset and limit to read that range. Read whole short files, or whole files when the full context is needed or explicitly requested.",
  "- For large unfamiliar source files (>250 lines), prefer calling `Outline` first to map symbol signatures and exact `startLine`–`endLine` ranges before calling `Read` with `offset` and `limit`.",
  "- Results are returned using cat -n format, with line numbers starting at 1",
  "- Reads images (PNG, JPG, …) and presents them visually.",
  "- Reads videos (MP4, MOV, WEBM, …) and presents them as video input (subject to LCode's video input limit).",
  "- Missing and empty files return an error or system reminder rather than content.",
  "- Do not re-read merely to verify a successful Edit/Write. After a formatter, generator, user or another writer changes it, Read the next edit's relevant range again; success only confirms that committed version.",
  "- When inspecting multiple known files or independent line ranges, emit those Read calls together in the same response.",
].join("\n");

const fallbackReadFileStates = new WeakMap<ToolExecutionContext, ReadFileStateMap>();

const readHandler: ToolHandler = async (input, context) => {
  const { file_path, offset, limit, pages, read_mode, focus_line } = parseReadInput(input);
  context.abortSignal?.throwIfAborted();
  const fileSystemPort = context.fileSystemPort;

  if (!fileSystemPort) {
    throw createCoreError(
      CoreErrorType.ConfigurationError,
      "FileSystemPort is not configured for Read tool",
      {
        context: {
          toolCallId: context.toolCallId,
          toolName: "Read",
        },
        recoverable: false,
      },
    );
  }

  const filePath = resolveWorkspacePath({
    inputPath: file_path,
    operation: "read",
    workingDirectory: context.workingDirectory,
    workspaceRoot: context.workspaceRoot,
  });

  try {
    const imageMime = inferImageMimeFromPath(filePath);
    if (imageMime) {
      return await readImageFile(filePath, imageMime, context);
    }

    const videoMime = inferVideoMimeFromPath(filePath);
    if (videoMime) {
      return await readVideoFile(filePath, videoMime, context);
    }

    // 所有 .pdf 统一进入 readPdfFile 边界，避免非原生 PDF 模型跌入文本读取抛出裸 FileSystemPortError。
    if (isPdfPath(filePath)) {
      return await readPdfFile({ filePath, pages }, context);
    }

    const trace = createReadTrace(context);
    const stat = await fileSystemPort.stat(
      { path: filePath, trace },
      { signal: context.abortSignal },
    );
    // 使用已有 stat 拦住目录误传，避免读正文或写入已读状态。
    if (stat.kind === "directory") throw readDirectoryTargetError(filePath);
    const readFileState = getReadFileState(context);
    const cacheOffset = normalizeCacheOffset(offset);
    const cacheKey = createReadFileStateKey(filePath, cacheOffset, limit);
    const cached = readFileState.get(cacheKey);
    if (cached && focus_line === undefined && isCachedReadFresh(cached, stat)) {
      const output = { type: "file_unchanged", filePath } satisfies ReadOutput;
      recordReadFileStateMetadata(context, {
        output,
        readFileState,
        toolInput: input,
      });
      return output;
    }

    let rangeReadRevision: FileSystemStatResult["revision"] | undefined;
    const automatic = offset === undefined && limit === undefined;
    const largeFocusedRead =
      automatic && focus_line !== undefined && stat.sizeBytes > READ_MAX_FILE_SIZE_BYTES;
    const output = await readTextFileForModel({
      abortSignal: context.abortSignal,
      filePath,
      fileSystemPort,
      limit: largeFocusedRead ? READ_DEFAULT_MAX_LINES : limit,
      onRead: (read) => {
        rangeReadRevision = read.revision;
      },
      offset: largeFocusedRead ? Math.max(1, focus_line - READ_CONTEXT_BEFORE_LINES) : offset,
      ...(automatic
        ? {
            selectRange: (read) =>
              selectAdaptiveRead({
                read,
                mode: read_mode,
                focusLine: focus_line,
                previous: findLatestReadFileState(readFileState, filePath),
                readCharacters: context.readBudget?.readCharacters,
              }),
          }
        : {}),
      trace,
    });
    const complete = output.selection?.reachedEOF === true && output.startLine === 1;
    const actualOffset = output.selection ? output.startLine : offset;
    const actualLimit = output.selection ? (complete ? undefined : output.numLines) : limit;
    updateReadFileState(
      readFileState,
      createReadFileStateKey(filePath, actualOffset, actualLimit),
      {
        output,
        path: filePath,
        stat,
        rangeReadRevision,
        toolCallId: context.toolCallId,
        offset: actualOffset,
        limit: actualLimit,
      },
    );
    recordReadFileStateMetadata(context, {
      output,
      readFileState,
      toolInput: input,
    });
    return output;
  } catch (error) {
    recoverDirectoryRead(error, filePath);
    if (isFileSystemPortError(error) && error.code === "not_found") {
      const message = await createMissingReadFileMessage(filePath, context);
      throw createCoreError(CoreErrorType.ToolExecutionFailed, message, {
        cause: error,
        context: {
          code: "read_file_not_found",
          filePath,
        },
        recoverable: true,
      });
    }
    if (isFileSystemPortError(error) && error.code === "too_large") {
      throw createCoreError(CoreErrorType.ToolExecutionFailed, error.message, {
        cause: error,
        context: {
          code: "read_file_too_large",
          filePath,
          maxBytes: READ_MAX_FILE_SIZE_BYTES,
        },
        recoverable: true,
      });
    }
    // 根因：.chm、Office/数据库等未在后缀预检表中的二进制文件会由 FileSystemPort 抛出 unsupported；
    // 此前未捕获导致裸异常冒泡，缺乏可执行指引。修复依据：归一化为可恢复结构化工具错误。
    if (isFileSystemPortError(error) && error.code === "unsupported") {
      throw createCoreError(
        CoreErrorType.ToolExecutionFailed,
        `Cannot read '${filePath}' as text because it appears to be a binary or unsupported-encoding file. Use Bash or specialized inspection tools for binary formats.`,
        {
          cause: error,
          context: {
            code: "read_unsupported_binary_file",
            filePath,
          },
          recoverable: true,
        },
      );
    }
    throw error;
  }
};

function getReadFileState(context: ToolExecutionContext): ReadFileStateMap {
  if (context.readFileState) return context.readFileState;
  const existing = fallbackReadFileStates.get(context);
  if (existing) return existing;
  const state: ReadFileStateMap = new Map();
  fallbackReadFileStates.set(context, state);
  return state;
}

function normalizeCacheOffset(offset: number | undefined): number {
  return offset === undefined ? 1 : offset;
}

function isCachedReadFresh(entry: ReadFileStateEntry, stat: FileSystemStatResult): boolean {
  // Bash 正文可支持写前校验。显式 Read 仍应交付带范围和行号的正文。
  if (entry.isPartialView || entry.needsContentReplay || entry.sourceTool === "Bash") return false;

  const revisionId = stat.revision?.id;
  // 端口提供的版本冲突优先于修改时间和大小，已知变更必须返回新正文。
  if (entry.revisionId && revisionId && entry.revisionId !== revisionId) return false;
  const mtimeMs = stat.revision?.mtimeMs ?? stat.mtimeMs;
  if (entry.mtimeMs !== undefined && mtimeMs !== undefined) {
    // 和写前 freshness 校验保持同一套策略，mtime 只比较整数毫秒。
    return (
      normalizeReadFileStateMtimeMs(entry.mtimeMs) === normalizeReadFileStateMtimeMs(mtimeMs) &&
      entry.sizeBytes === stat.sizeBytes
    );
  }

  // 文件大小不能证明等长内容未变。
  return Boolean(entry.revisionId && revisionId);
}

function updateReadFileState(
  state: ReadFileStateMap,
  key: string,
  input: {
    output: ReadTextOutput;
    path: string;
    stat: FileSystemStatResult;
    rangeReadRevision?: FileSystemStatResult["revision"];
    toolCallId?: string;
    offset?: number;
    limit?: number;
  },
): void {
  // stat 之后文件可能改变；模型实际收到的读取版本才是写前校验依据。
  const revision = input.rangeReadRevision ?? input.stat.revision;
  state.set(key, {
    path: input.path,
    content: input.output.content,
    contentToolCallId: input.toolCallId,
    offset: input.offset,
    limit: input.limit,
    // offset/limit 是 range view，不等价于 partial view。
    // partial view 只表示模型看到的内容被工具截断，Write/Edit 必须拒绝这种不完整视图。
    isPartialView: input.output.truncatedByTokenCap === true || input.output.truncated === true,
    readAt: new Date(),
    sourceTool: "Read",
    revisionId: revision?.id,
    mtimeMs: normalizeReadFileStateMtimeMs(revision?.mtimeMs ?? input.stat.mtimeMs),
    sizeBytes: input.output.sizeBytes ?? revision?.sizeBytes ?? input.stat.sizeBytes,
  });
}

function recordReadFileStateMetadata(
  context: ToolExecutionContext,
  input: {
    output: ReadOutput;
    readFileState: ReadFileStateMap;
    toolInput: unknown;
  },
): void {
  if (!context.recordReadFileStateMetadata) return;
  const metadata = createReadFileStateMetadata({
    completedAt: new Date(),
    output: input.output,
    readFileState: input.readFileState,
    toolInput: input.toolInput,
    toolName: "Read",
  });
  if (metadata) context.recordReadFileStateMetadata(metadata);
}

export const readToolEntry: ToolEntry = {
  capability:
    "Read text files and supported images from the file-system adapter without modifying files",
  metadata: {
    name: "Read",
    description: READ_PROVIDER_DESCRIPTION,
    readOnly: true,
    destructive: false,
    concurrentSafe: true,
    timeoutMs: 30000,
    maxOutputBytes: READ_MAX_FILE_SIZE_BYTES,
    sideEffectScope: "none",
    riskLevel: "low",
    needsApproval: false,
  },
  handler: readHandler,
  validateInput: validateReadInput,
  resolveModelContract: (context) => ({
    description: resolveReadProviderDescription(READ_PROVIDER_DESCRIPTION, context),
    inputSchema: resolveReadInputSchema(context),
  }),
  resolveTimeoutBudgetMs: resolveReadTimeoutBudgetMs,
  formatModelContent: formatReadModelContent,
  inputSchema: ReadInputJsonSchema,
  outputSchema: ReadOutputJsonSchema,
  runtimeInputSchema: ReadInputSchema,
  runtimeOutputSchema: ReadOutputSchema,
  permission: {
    permission: "read",
    reason: "Read only inspects file content and has no external side effects",
    riskLevel: "low",
    sideEffectScope: "none",
    needsApproval: false,
    patternSources: ["path"],
    alwaysAllowPatternSources: ["path"],
    denyPriority: "beforeAsk",
  },
  resultBudget: {
    maxInlineBytes: READ_MAX_FILE_SIZE_BYTES,
    maxModelBytes: READ_MAX_FILE_SIZE_BYTES,
    strategy: "truncate",
    preview: {
      maxBytes: READ_MAX_FILE_SIZE_BYTES,
      direction: "head",
    },
  },
  timeout: {
    defaultMs: 30000,
    maxMs: READ_PDF_TOOL_TIMEOUT_MS,
    allowCallOverride: false,
  },
  cancellation: {
    supported: true,
    cleanup: "required",
    userVisibleMessage: "Read was cancelled before file content was returned",
  },
  trace: {
    required: true,
    propagateToAdapters: true,
    recordInput: "summary",
    recordOutput: "summary",
  },
};
