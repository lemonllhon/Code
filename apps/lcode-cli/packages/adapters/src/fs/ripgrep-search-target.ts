import { stat } from "node:fs/promises";
import { createFileSystemError } from "@lcode/contracts";
import { getNodeErrorCode, throwIfAborted, toFileSystemError } from "./file-system-common.js";

function isMissingSearchTarget(error: unknown): boolean {
  const code = getNodeErrorCode(error);
  // 根因：Windows 上模型误把通配符或非法引号塞进 path 时 stat 返回 EINVAL（Win32 os error 123），此前落入不可恢复 io_error。
  return (
    code === "ENOENT" ||
    code === "ENOTDIR" ||
    (process.platform === "win32" && code === "EINVAL")
  );
}

const VANISHED_CHILD_LINE_PATTERN =
  /(?:\(os error (?:2|3)\)|no such file or directory|系统找不到指定的(?:文件|路径)[。.]?)\r?$/iu;

const WIN32_INVALID_NAME_PATTERN =
  /(?:\(os error 123\)|filename, directory name, or volume label syntax is incorrect|文件名、目录名或卷标语法不正确)/iu;

/**
 * 根因：扫描期间后台并发删除瞬态 `.lock` 文件会让 rg 返回退出码 2（os error 2/3），即使根目录完好也会把 Glob/Grep 炸成 io_error。
 * 修复依据：当 stderr 非空且所有诊断行均为子项消失、同时根目录 stat 仍可正常访问时，降级视为 partial_io 而非硬错误。
 */
export async function isRipgrepOnlyVanishedChildEntries(
  stderr: string,
  path: string,
  signal?: AbortSignal,
): Promise<boolean> {
  throwIfAborted(signal);
  const lines = stderr
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0 || !lines.every((line) => VANISHED_CHILD_LINE_PATTERN.test(line))) {
    return false;
  }
  try {
    await stat(path);
    throwIfAborted(signal);
    return true;
  } catch {
    throwIfAborted(signal);
    return false;
  }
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
  if (WIN32_INVALID_NAME_PATTERN.test(message)) {
    return createFileSystemError({ ...details, code: "not_found" });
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
