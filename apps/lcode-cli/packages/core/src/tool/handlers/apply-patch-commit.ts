import {
  EditErrorCode,
  isFileSystemPortError,
  type ApplyPatchFileChange,
  type ApplyPatchOutput,
  type FileSystemReadTextResult,
  type FileSystemTextEncoding,
} from "@lcode/contracts";
import { stampMemoryOriginSessionId } from "../../memory/origin-session.js";
import { createStructuredPatch } from "../diff.js";
import { normalizeLineEndings } from "../edit-matchers.js";
import {
  createReadFileStateKey,
  findLatestReadFileState,
  invalidateReadFileState,
  normalizeReadFileStateMtimeMs,
} from "../read-file-state.js";
import type { ReadFileStateMap, ToolExecutionContext, ToolHandlerFailure } from "../types.js";
import {
  createEditTrace,
  getEditableReadStateFailure,
  statEditableFile,
} from "./edit-file-access.js";

const MAX_PATCH_FILE_SIZE_BYTES = 1024 * 1024 * 1024;

import { projectPathApi } from "../project-routing.js";
export interface SimulatedFileEntry {
  currentLfContent: string | null;
  encoding?: FileSystemTextEncoding;
  exists: boolean;
  lineEndings: "LF" | "CRLF";
  movedFrom?: string;
  originalContent: string | null;
  path: string;
  rawRead?: FileSystemReadTextResult;
  touched: boolean;
}

export type LoadSimulatedResult =
  | { entry: SimulatedFileEntry; ok: true }
  | { failure: ToolHandlerFailure; ok: false };

export function patchFailure(
  errorCode: number,
  message: string,
  modelMessage?: string,
): ToolHandlerFailure {
  return {
    errorCode,
    message,
    result: false,
    ...(modelMessage ? { modelMessage } : {}),
  };
}

function updateReadStateAfterPatchWrite(
  readFileState: ReadFileStateMap | undefined,
  filePath: string,
  lfContent: string,
  revision: FileSystemReadTextResult["revision"] | undefined,
): void {
  if (!readFileState) return;
  const previous = findLatestReadFileState(readFileState, filePath);
  readFileState.set(createReadFileStateKey(filePath, 1, undefined), {
    content: lfContent,
    contentToolCallId: previous?.contentToolCallId,
    isPartialView: false,
    limit: undefined,
    mtimeMs: normalizeReadFileStateMtimeMs(revision?.mtimeMs),
    needsContentReplay: false,
    offset: undefined,
    path: filePath,
    readAt: new Date(),
    revisionId: revision?.id,
    sizeBytes: revision?.sizeBytes ?? Buffer.byteLength(lfContent, "utf8"),
    sourceTool: "Edit",
  });
}

export async function loadInitialSimulatedFile(
  filePath: string,
  states: Map<string, SimulatedFileEntry>,
  context: ToolExecutionContext,
  semantic: boolean,
): Promise<LoadSimulatedResult> {
  const cached = states.get(filePath);
  if (cached) return { entry: cached, ok: true };

  const stat = await statEditableFile(filePath, context);
  if (!stat || stat.kind === "missing") {
    const missing: SimulatedFileEntry = {
      currentLfContent: null,
      exists: false,
      lineEndings: "LF",
      originalContent: null,
      path: filePath,
      touched: false,
    };
    states.set(filePath, missing);
    return { entry: missing, ok: true };
  }

  if (stat.kind !== "file") {
    return {
      failure: patchFailure(
        EditErrorCode.INVALID_PATH,
        `Cannot patch "${filePath}": target is a ${stat.kind}, expected a regular file.`,
      ),
      ok: false,
    };
  }
  if (stat.sizeBytes > MAX_PATCH_FILE_SIZE_BYTES) {
    return {
      failure: patchFailure(
        EditErrorCode.FILE_TOO_LARGE,
        `File is too large to patch (1GB limit): "${filePath}".`,
      ),
      ok: false,
    };
  }

  let read;
  try {
    read = await context.fileSystemPort!.readTextFile(
      { path: filePath, trace: createEditTrace(context) },
      { signal: context.abortSignal },
    );
  } catch (error) {
    // 根因：FileSystemPort 对二进制文件在解码前即抛 unsupported，此前跳过下方 \0 判定直接泄漏裸异常。
    if (isFileSystemPortError(error) && error.code === "unsupported") {
      return {
        failure: patchFailure(
          EditErrorCode.INVALID_PATH,
          `Cannot patch binary file: "${filePath}".`,
        ),
        ok: false,
      };
    }
    throw error;
  }
  if (read.content.includes("\0")) {
    return {
      failure: patchFailure(EditErrorCode.INVALID_PATH, `Cannot patch binary file: "${filePath}".`),
      ok: false,
    };
  }

  // LSP 的 UTF-8 解码器移除一个 BOM，预览再把三种换行统一为 LF。
  // 只对语义补丁做相同转换，原始读取仍负责版本校验、回退和写回格式。
  const content = semantic
    ? read.content.replace(/^\uFEFF/u, "").replace(/\r\n?/gu, "\n")
    : read.content;
  const loaded: SimulatedFileEntry = {
    currentLfContent: normalizeLineEndings(content),
    encoding: read.encoding,
    exists: true,
    lineEndings: read.lineEndings ?? (read.content.includes("\r\n") ? "CRLF" : "LF"),
    originalContent: content,
    path: filePath,
    rawRead: read,
    touched: false,
  };
  states.set(filePath, loaded);
  return { entry: loaded, ok: true };
}

export function checkUntouchedExistingReadState(
  entry: SimulatedFileEntry,
  context: ToolExecutionContext,
): ToolHandlerFailure | undefined {
  if (entry.touched || !entry.rawRead) return undefined;
  const failure = getEditableReadStateFailure(entry.path, entry.rawRead, context.readFileState);
  if (!failure) return undefined;
  invalidateReadFileState(context.readFileState, entry.path);
  return patchFailure(
    failure.errorCode ?? EditErrorCode.FILE_NOT_READ,
    `${failure.message} (${entry.path})`,
  );
}

export async function commitSimulatedApplyPatch(params: {
  semantic?: boolean;
  appliedOperations: number;
  context: ToolExecutionContext;
  orderedTouchedPaths: readonly string[];
  states: ReadonlyMap<string, SimulatedFileEntry>;
}): Promise<ApplyPatchOutput | ToolHandlerFailure> {
  const { appliedOperations, context, orderedTouchedPaths, states } = params;
  const trace = createEditTrace(context);
  const committedFiles: ApplyPatchFileChange[] = [];

  for (const path of orderedTouchedPaths) {
    const entry = states.get(path)!;
    if (!entry.exists || entry.currentLfContent === null) {
      if (entry.originalContent === null) continue;
      await context.fileSystemPort!.removeFile(
        { missingOk: true, path, trace },
        { signal: context.abortSignal },
      );
      invalidateReadFileState(context.readFileState, path);
      context.recordFileMutation?.(path);
      committedFiles.push({
        content: null,
        filePath: path,
        kind: "delete",
        originalFile: entry.rawRead?.content ?? entry.originalContent,
        structuredPatch: createStructuredPatch({
          filePath: path,
          newContent: "",
          oldContent: entry.originalContent,
        }),
      });
      continue;
    }

    const stampedLf = stampMemoryOriginSessionId({
      content: entry.currentLfContent,
      filePath: path,
      memoryRoot: context.memoryRoot,
      sessionId: context.sessionId,
    });
    const original = entry.rawRead?.content ?? entry.originalContent;
    const crOnly = params.semantic && original?.includes("\r") && !original.includes("\n");
    const body = crOnly
      ? stampedLf.replaceAll("\n", "\r")
      : entry.lineEndings === "CRLF"
        ? stampedLf.replace(/\r?\n/gu, "\r\n")
        : stampedLf;
    const finalContent = params.semantic && original?.startsWith("\uFEFF") ? "\uFEFF" + body : body;

    try {
      if (
        params.semantic &&
        (!(await context.allowLspRead?.(path)) || stampedLf !== entry.currentLfContent)
      )
        throw new Error("Semantic edit invalidated");
      const writeResult = await context.fileSystemPort!.writeTextFile(
        {
          atomic: true,
          content: finalContent,
          createParents: true,
          encoding: entry.encoding,
          lineEndings: entry.lineEndings,
          path,
          ...(entry.originalContent !== null
            ? { expectedRevision: entry.rawRead?.revision }
            : { expectedMissing: true }),
          trace,
        },
        { signal: context.abortSignal },
      );
      updateReadStateAfterPatchWrite(
        context.readFileState,
        path,
        normalizeLineEndings(finalContent),
        writeResult.revision,
      );
      context.recordFileMutation?.(path);
    } catch (error) {
      if (!params.semantic) throw error;
      const relative = (name: string) =>
        projectPathApi(context.workspaceRoot).relative(context.workspaceRoot, name);
      return patchFailure(
        EditErrorCode.INVALID_PATH,
        JSON.stringify({
          committed: committedFiles.map((file) => relative(file.filePath)),
          failed: relative(path),
          pending: orderedTouchedPaths.slice(committedFiles.length + 1).map(relative),
        }),
      );
    }

    committedFiles.push({
      content: finalContent,
      filePath: path,
      kind: entry.movedFrom ? "move" : entry.originalContent === null ? "add" : "update",
      ...(entry.movedFrom ? { movedFrom: entry.movedFrom } : {}),
      originalFile: original,
      structuredPatch: createStructuredPatch({
        filePath: path,
        newContent: finalContent,
        oldContent: original ?? "",
      }),
    });
  }

  if (committedFiles.length === 0) {
    return patchFailure(EditErrorCode.NO_CHANGE, "Patch produced no effective file changes.");
  }

  return {
    appliedOperations,
    files: committedFiles,
  };
}
