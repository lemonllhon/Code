import type { BackgroundExecutionSnapshot, TaskOutputTask } from "@lcode/contracts";
import type {
  RuntimeTaskSnapshot,
  TaskOutputReadCursorState,
} from "../../runtime-task/registry.js";
import type { ToolExecutionContext } from "../types.js";
import {
  TASK_OUTPUT_INCREMENTAL_CHUNK_BYTES,
  readIncrementalTaskOutputFile,
} from "./task-output-cursor.js";

export interface ProjectBashTaskOptions {
  readOutputFile: (path: string | undefined) => Promise<TaskOutputFileRead>;
  requestedCursor?: number;
  runningOutputChunkBytes?: number;
}

export interface TaskOutputFileRead {
  available: boolean;
  content: string;
  truncated: boolean;
}

interface BashOutputPart {
  available: boolean;
  content: string;
  cursorMeta?: {
    cursorStart: number;
    hasMore: boolean;
    lossyGapBytes: number;
    nextCursor: number;
    totalBytes: number;
  };
  path?: string;
}

export async function projectBashTask(
  task: RuntimeTaskSnapshot,
  context: ToolExecutionContext,
  options: ProjectBashTaskOptions,
): Promise<TaskOutputTask> {
  const snapshot = await context.executionPort?.getBackgroundTask?.(task.taskId);
  const savedCursor = context.runtimeTaskRegistry?.getTaskReadCursor?.(
    String(context.sessionId),
    task.taskId,
  );
  const useIncrementalCursor =
    task.status === "running" || options.requestedCursor !== undefined || savedCursor !== undefined;

  const projected = snapshot
    ? await projectBashSnapshot(snapshot, task, context, options, savedCursor, useIncrementalCursor)
    : await projectFallbackTaskFile(
        task,
        context,
        options,
        savedCursor,
        useIncrementalCursor,
      );

  if (projected.nextCursorState) {
    throwIfAborted(context.abortSignal);
    context.runtimeTaskRegistry?.setTaskReadCursor?.(
      String(context.sessionId),
      task.taskId,
      projected.nextCursorState,
    );
  }

  return {
    task_id: task.taskId,
    task_type: task.type,
    status: task.status,
    description: task.description,
    output: projected.output,
    exitCode: snapshot?.result?.exitCode ?? task.exitCode ?? null,
    ...(projected.outputFile ? { outputFile: projected.outputFile } : {}),
    ...(projected.cursorMeta
      ? {
          cursorStart: projected.cursorMeta.cursorStart,
          hasMore: projected.cursorMeta.hasMore,
          nextCursor: projected.cursorMeta.nextCursor,
          totalBytes: projected.cursorMeta.totalBytes,
          ...(projected.cursorMeta.lossyGapBytes > 0
            ? { lossyGapBytes: projected.cursorMeta.lossyGapBytes }
            : {}),
        }
      : {}),
  };
}

async function projectBashSnapshot(
  snapshot: BackgroundExecutionSnapshot,
  task: RuntimeTaskSnapshot,
  context: ToolExecutionContext,
  options: ProjectBashTaskOptions,
  savedCursor: TaskOutputReadCursorState | undefined,
  useIncrementalCursor: boolean,
): Promise<{
  cursorMeta?: BashOutputPart["cursorMeta"];
  nextCursorState?: TaskOutputReadCursorState;
  output: string;
  outputFile?: string;
}> {
  const stdoutPath =
    snapshot.outputPath ??
    task.outputFile ??
    snapshot.stdoutPersistedOutputPath ??
    snapshot.result?.stdout.artifactPath;
  const stderrPath = snapshot.stderrPersistedOutputPath ?? snapshot.result?.stderr.artifactPath;
  const maxChunkBytes = options.runningOutputChunkBytes ?? TASK_OUTPUT_INCREMENTAL_CHUNK_BYTES;

  const stdout = useIncrementalCursor
    ? await readIncrementalBashPart({
        fallback: snapshot.result?.stdout.text ?? snapshot.stdoutTail ?? "",
        maxChunkBytes,
        path: stdoutPath,
        requestedCursor: options.requestedCursor,
        savedOffset: savedCursor?.stdoutOffset,
        signal: context.abortSignal,
      })
    : await readSnapshotBashPart(
        stdoutPath,
        snapshot.result?.stdout.text ?? snapshot.stdoutTail ?? "",
        options.readOutputFile,
      );

  const sameStream = Boolean(stderrPath && stderrPath === stdout.path);
  const stderr: BashOutputPart = sameStream
    ? { available: true, content: "", path: stderrPath }
    : useIncrementalCursor
      ? await readIncrementalBashPart({
          fallback: snapshot.result?.stderr.text ?? snapshot.stderrTail ?? "",
          maxChunkBytes,
          path: stderrPath,
          requestedCursor: options.requestedCursor === 0 ? 0 : undefined,
          savedOffset: savedCursor?.stderrOffset,
          signal: context.abortSignal,
        })
      : await readSnapshotBashPart(
          stderrPath,
          snapshot.result?.stderr.text ?? snapshot.stderrTail ?? "",
          options.readOutputFile,
        );

  const output = [stdout.content, stderr.content].filter((part) => part.length > 0).join("\n");
  const outputFile =
    stdout.path && (!stderr.content || stderr.path === stdout.path)
      ? stdout.path
      : !stdout.content && stderr.path
        ? stderr.path
        : undefined;

  const cursorMeta = stdout.cursorMeta ?? stderr.cursorMeta;
  const nextCursorState =
    useIncrementalCursor && (stdout.cursorMeta || stderr.cursorMeta)
      ? {
          lifecycleId: task.lifecycleId,
          stderrOffset: stderr.cursorMeta?.nextCursor ?? savedCursor?.stderrOffset ?? 0,
          stdoutOffset: stdout.cursorMeta?.nextCursor ?? savedCursor?.stdoutOffset ?? 0,
        }
      : undefined;

  return {
    ...(cursorMeta ? { cursorMeta } : {}),
    ...(nextCursorState ? { nextCursorState } : {}),
    output,
    ...(outputFile ? { outputFile } : {}),
  };
}

async function readIncrementalBashPart(input: {
  fallback: string;
  maxChunkBytes: number;
  path: string | undefined;
  requestedCursor?: number;
  savedOffset?: number;
  signal: AbortSignal;
}): Promise<BashOutputPart> {
  const read = await readIncrementalTaskOutputFile({
    maxChunkBytes: input.maxChunkBytes,
    outputFile: input.path,
    requestedCursor: input.requestedCursor,
    savedOffset: input.savedOffset,
    signal: input.signal,
  });
  if (read.available) {
    return {
      available: true,
      content: read.content,
      cursorMeta: {
        cursorStart: read.cursorStart,
        hasMore: read.hasMore,
        lossyGapBytes: read.lossyGapBytes,
        nextCursor: read.nextCursor,
        totalBytes: read.totalBytes,
      },
      ...(input.path ? { path: input.path } : {}),
    };
  }
  return { available: false, content: input.fallback };
}

async function readSnapshotBashPart(
  path: string | undefined,
  fallback: string,
  readOutputFile: ProjectBashTaskOptions["readOutputFile"],
): Promise<BashOutputPart> {
  const read = await readOutputFile(path);
  if (read.available) {
    return {
      available: true,
      content: read.content,
      ...(path ? { path } : {}),
    };
  }
  return { available: false, content: fallback };
}

async function projectFallbackTaskFile(
  task: RuntimeTaskSnapshot,
  context: ToolExecutionContext,
  options: ProjectBashTaskOptions,
  savedCursor: TaskOutputReadCursorState | undefined,
  useIncrementalCursor: boolean,
): Promise<{
  cursorMeta?: BashOutputPart["cursorMeta"];
  nextCursorState?: TaskOutputReadCursorState;
  output: string;
  outputFile?: string;
}> {
  if (useIncrementalCursor) {
    const read = await readIncrementalTaskOutputFile({
      maxChunkBytes: options.runningOutputChunkBytes ?? TASK_OUTPUT_INCREMENTAL_CHUNK_BYTES,
      outputFile: task.outputFile,
      requestedCursor: options.requestedCursor,
      savedOffset: savedCursor?.stdoutOffset,
      signal: context.abortSignal,
    });
    if (read.available) {
      return {
        cursorMeta: {
          cursorStart: read.cursorStart,
          hasMore: read.hasMore,
          lossyGapBytes: read.lossyGapBytes,
          nextCursor: read.nextCursor,
          totalBytes: read.totalBytes,
        },
        nextCursorState: {
          lifecycleId: task.lifecycleId,
          stderrOffset: savedCursor?.stderrOffset ?? 0,
          stdoutOffset: read.nextCursor,
        },
        output: read.content,
        ...(task.outputFile ? { outputFile: task.outputFile } : {}),
      };
    }
  }
  const read = await options.readOutputFile(task.outputFile);
  return {
    output: read.content,
    ...(task.outputFile && read.available ? { outputFile: task.outputFile } : {}),
  };
}

function throwIfAborted(signal: AbortSignal): void {
  if (!signal.aborted) return;
  throw new DOMException("Task output wait aborted", "AbortError");
}
