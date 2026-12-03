import { mkdir, stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";

const MAX_DIRECTORY_NAME_LENGTH = 255;
const WINDOWS_ILLEGAL_NAME_RE = /[<>:"|?*]/;
const WINDOWS_RESERVED_NAME_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

function createFileSystemError(code: string, message: string): NodeJS.ErrnoException {
  const error = new Error(message) as NodeJS.ErrnoException;
  error.code = code;
  return error;
}

function hasControlCharacters(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 32 || code === 127) {
      return true;
    }
  }
  return false;
}

export function validateCreateDirectoryName(
  name: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const trimmedName = name.trim();
  if (!trimmedName) {
    throw createFileSystemError("EINVAL", "Directory name is required.");
  }
  if (trimmedName.length > MAX_DIRECTORY_NAME_LENGTH) {
    throw createFileSystemError("ENAMETOOLONG", "Directory name is too long.");
  }
  if (trimmedName === "." || trimmedName === "..") {
    throw createFileSystemError("EINVAL", "Directory name cannot be '.' or '..'.");
  }
  if (/[\\/]/.test(trimmedName) || hasControlCharacters(trimmedName)) {
    throw createFileSystemError(
      "EINVAL",
      "Directory name cannot contain path separators or control characters.",
    );
  }
  if (platform === "win32") {
    if (
      WINDOWS_ILLEGAL_NAME_RE.test(trimmedName) ||
      trimmedName.endsWith(".") ||
      WINDOWS_RESERVED_NAME_RE.test(trimmedName)
    ) {
      throw createFileSystemError("EINVAL", "Directory name contains unsupported Windows syntax.");
    }
  }
  return trimmedName;
}

export async function createDirectoryAtParent(params: {
  parentPath: string;
  name: string;
}): Promise<{ path: string }> {
  const trimmedParent = params.parentPath.trim();
  if (!trimmedParent || hasControlCharacters(trimmedParent) || !isAbsolute(trimmedParent)) {
    throw createFileSystemError("EINVAL", "Parent path must be an absolute directory path.");
  }
  const directoryName = validateCreateDirectoryName(params.name);
  const parentStat = await stat(trimmedParent);
  if (!parentStat.isDirectory()) {
    throw createFileSystemError("ENOTDIR", `Parent path is not a directory: ${trimmedParent}`);
  }
  const targetPath = join(trimmedParent, directoryName);
  // 使用非递归 mkdir，让“目标已存在（含同名文件或目录）”和“父目录缺失”由文件系统原子裁决。
  await mkdir(targetPath);
  return { path: targetPath };
}
