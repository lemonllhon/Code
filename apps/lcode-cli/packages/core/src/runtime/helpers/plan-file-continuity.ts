import { join } from "node:path";
import {
  CoreErrorType,
  PLAN_MODE_MAX_PLAN_CHARS,
  createCoreError,
  isFileSystemPortError,
  traceContextToLogContext,
  type FileSystemErrorCode,
  type FileSystemPort,
  type Logger,
  type SessionId,
  type TraceContext,
} from "@lcode/contracts";
import {
  systemReminderAttachmentEntry,
  type RuntimeMessageEntry,
} from "../../agent/message-history.js";

const PLAN_FILE_REFERENCE_MAX_BYTES = PLAN_MODE_MAX_PLAN_CHARS * 4 + 1024;
const OPTIONAL_PLAN_READ_FAILURES = new Set<FileSystemErrorCode>([
  "permission_denied",
  "is_directory",
  "not_file",
  "too_large",
  "unsupported",
  "io_error",
]);

function resolveApprovedPlanFilePath(input: {
  sessionId: SessionId | string;
  workspaceRoot: string;
}): string {
  return join(
    input.workspaceRoot,
    ".lcode",
    "plans",
    `plan-${sanitizePlanFileSessionId(input.sessionId)}.md`,
  );
}

export async function writeApprovedPlanFile(input: {
  abortSignal?: AbortSignal;
  fileSystemPort: FileSystemPort;
  plan: string;
  sessionId: SessionId | string;
  traceContext?: TraceContext;
  workspaceRoot: string;
}): Promise<{ path: string }> {
  if (!input.plan.trim()) {
    throw createCoreError(CoreErrorType.InvalidInput, "ExitPlanMode plan cannot be empty", {
      recoverable: true,
    });
  }

  const path = resolveApprovedPlanFilePath(input);
  await input.fileSystemPort.writeTextFile(
    {
      atomic: true,
      content: input.plan,
      createParents: true,
      encoding: "utf8",
      path,
      trace: input.traceContext,
    },
    { signal: input.abortSignal },
  );
  return { path };
}

export async function readApprovedPlanFileReferenceEntry(input: {
  abortSignal?: AbortSignal;
  fileSystemPort: FileSystemPort;
  logger?: Logger;
  sessionId: SessionId | string;
  traceContext?: TraceContext;
  workspaceRoot: string;
}): Promise<RuntimeMessageEntry | undefined> {
  const path = resolveApprovedPlanFilePath(input);
  let unavailable: FileSystemErrorCode | "truncated";
  try {
    const read = await input.fileSystemPort.readTextFile(
      {
        maxBytes: PLAN_FILE_REFERENCE_MAX_BYTES,
        path,
        trace: input.traceContext,
      },
      { signal: input.abortSignal },
    );
    if (!read.truncated) {
      return read.content.trim()
        ? systemReminderAttachmentEntry(
            "plan_file_reference",
            formatPlanFileReference({ planContent: read.content, planFilePath: path }),
          )
        : undefined;
    }
    unavailable = "truncated";
  } catch (error) {
    if (input.abortSignal?.aborted || !isFileSystemPortError(error)) throw error;
    if (error.code === "not_found") return undefined;
    if (!OPTIONAL_PLAN_READ_FAILURES.has(error.code)) throw error;
    unavailable = error.code;
  }
  // 计划文件是可选附件，读取失败曾阻塞已生成摘要的提交；截断文本同样不能代表完整审批内容。
  input.logger?.warn("Approved plan file omitted from compacted context", {
    ...(input.traceContext ? traceContextToLogContext(input.traceContext) : {}),
    event: "compact.plan_file.unavailable",
    module: "core.runtime",
    reason: unavailable,
  });
  return undefined;
}

function formatPlanFileReference(input: { planContent: string; planFilePath: string }): string {
  return [
    `A plan file exists from plan mode at: ${input.planFilePath}`,
    "",
    "Plan contents:",
    "",
    input.planContent,
    "",
    "If this plan is relevant to the current work and not already complete, continue working on it.",
  ].join("\n");
}

function sanitizePlanFileSessionId(sessionId: SessionId | string): string {
  const sanitized = String(sessionId)
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!sanitized) {
    throw createCoreError(
      CoreErrorType.InvalidInput,
      "Session id cannot produce a plan file name",
      {
        recoverable: false,
      },
    );
  }
  return sanitized;
}
