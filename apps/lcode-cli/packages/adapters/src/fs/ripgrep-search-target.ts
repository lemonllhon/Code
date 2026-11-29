import { stat } from "node:fs/promises";
import { createFileSystemError } from "@lcode/contracts";
import { getNodeErrorCode, throwIfAborted, toFileSystemError } from "./file-system-common.js";

function isMissingSearchTarget(error: unknown): boolean {
  const code = getNodeErrorCode(error);
  return code === "ENOENT" || code === "ENOTDIR";
}

export async function statRipgrepSearchTarget(path: string, signal?: AbortSignal) {
  throwIfAborted(signal);
  try {
    const info = await stat(path);
    throwIfAborted(signal);
    return info;
  } catch (error) {
    throwIfAborted(signal);
    // POSIX 路径中间遇到普通文件时会返回 ENOTDIR，和 Windows 的 ENOENT 一样无法到达搜索目标。
    if (isMissingSearchTarget(error)) {
      throw createFileSystemError({
        code: "not_found",
        path,
        message: `Search target not found: ${path}`,
        cause: error,
      });
    }
    throw toFileSystemError(error, path);
  }
}

export async function toRipgrepScanError(stderr: string, path: string, signal?: AbortSignal) {
  throwIfAborted(signal);
  const message = stderr.trim() || `ripgrep failed while searching ${path}`;
  const details = { path, message };
  if (
    /(?:\(os error 13\)|(?:^|:\s+)(?:permission denied|access is denied)\.?)\r?$/im.test(message) ||
    (process.platform === "win32" && /\(os error 5\)\r?$/im.test(message))
  ) {
    return createFileSystemError({ ...details, code: "permission_denied" });
  }

  // rg 的缺失诊断也可能来自被删除的子项，只有同一目标的实际 stat 才能确认目标缺失。
  if (
    /(?:\(os error (?:2|3|20)\)|(?:^|:\s+)(?:no such file or directory|not a directory)\.?)\r?$/im.test(
      message,
    )
  ) {
    try {
      await stat(path);
    } catch (error) {
      throwIfAborted(signal);
      if (isMissingSearchTarget(error)) {
        return createFileSystemError({ ...details, code: "not_found", cause: error });
      }
    }
    throwIfAborted(signal);
  }
  return createFileSystemError({ ...details, code: "io_error" });
}
