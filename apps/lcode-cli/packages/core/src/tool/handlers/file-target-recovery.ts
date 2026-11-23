import { CoreErrorType, createCoreError, type FileSystemErrorCode } from "@lcode/contracts";

function matchesFileTargetError(error: unknown, code: FileSystemErrorCode): error is Error {
  // 跨设备 RPC 保留错误名和错误码，原型会在传输时丢失。
  return (
    error instanceof Error &&
    error.name === "FileSystemPortError" &&
    "code" in error &&
    error.code === code
  );
}

const KEEP_PROJECT_MEMBER = "Keep the same projectMemberId if one was supplied.";

function targetError(
  code: "read_target_is_directory" | "search_target_not_found",
  message: string,
  cause?: Error,
) {
  // 原始端口异常仍供诊断使用，模型和界面展示可执行的恢复提示。
  const error = createCoreError(CoreErrorType.ToolExecutionFailed, message, {
    cause,
    context: { code },
    recoverable: true,
  });
  error.code = code;
  return error;
}

export function readDirectoryTargetError(path: string, cause?: Error) {
  return targetError(
    "read_target_is_directory",
    [
      `Read expected a file; ${JSON.stringify(path)} is a directory.`,
      "Use Glob, when available, with this directory as path to find candidate files, or Grep to search their contents. Then use Read on a specific file.",
      KEEP_PROJECT_MEMBER,
    ].join(" "),
    cause,
  );
}

export function recoverDirectoryRead(error: unknown, path: string): void {
  if (matchesFileTargetError(error, "is_directory")) throw readDirectoryTargetError(path, error);
}

export function recoverMissingSearchTarget(
  error: unknown,
  tool: "Glob" | "Grep",
  path: string,
): void {
  if (!matchesFileTargetError(error, "not_found")) return;
  const nextStep =
    tool === "Grep"
      ? "Find the file by name with Glob from a confirmed parent directory, or run Grep on an existing directory."
      : "Run Glob from a confirmed parent directory and narrow the pattern after you find the target.";
  throw targetError(
    "search_target_not_found",
    [
      `${tool} could not find the search target ${JSON.stringify(path)}.`,
      nextStep,
      KEEP_PROJECT_MEMBER,
    ].join(" "),
    error,
  );
}
