import type { FileEntry } from "@lcode/shared";
import { isAbsoluteFilePath } from "@/shared/lib/path.js";

const MAX_DIRECTORY_NAME_LENGTH = 255;
const WINDOWS_PATH_RE = /^(?:[a-zA-Z]:[\\/]|\\\\)/;
const WINDOWS_ILLEGAL_NAME_RE = /[<>:"|?*]/;
const WINDOWS_RESERVED_NAME_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

export function isDirectoryPathInput(value: string): boolean {
  return (
    isAbsoluteFilePath(value) ||
    value === "~" ||
    /^~[\\/]/.test(value) ||
    /^\.{1,2}(?:[\\/]|$)/.test(value)
  );
}

export function getDirectoryRoot(path: string): string {
  const root = path.match(/^(?:[a-zA-Z]:[\\/]|\\\\[^\\]+\\[^\\]+(?:\\|$)|\/)/)?.[0] || "/";
  return root.startsWith("\\\\") && !root.endsWith("\\") ? `${root}\\` : root;
}

export function isWindowsDirectoryPath(path: string): boolean {
  return WINDOWS_PATH_RE.test(path.trim());
}

export function createDirectoryBrowserReadParams(
  path: string,
  showHiddenDirectories: boolean,
): { path: string; includeHidden?: boolean } {
  return showHiddenDirectories ? { path, includeHidden: true } : { path };
}

export function filterDirectoryBrowserEntries(entries: FileEntry[]): FileEntry[] {
  return entries.filter((e) => e.type === "directory");
}

// 远程目录条目已经携带 isSymbolicLink，这里只替换展示图标，不改变进入和选择目录的路径语义。
export function getDirectoryBrowserEntryIconKind(
  entry: Pick<FileEntry, "isSymbolicLink" | "type">,
): "folder" | "folder-symlink" {
  return entry.type === "directory" && entry.isSymbolicLink === true ? "folder-symlink" : "folder";
}

export function createDirectoryBrowserRequestGuard(): {
  begin: () => number;
  isCurrent: (requestId: number) => boolean;
} {
  let latestRequestId = 0;

  return {
    begin: () => {
      latestRequestId += 1;
      return latestRequestId;
    },
    isCurrent: (requestId: number) => requestId === latestRequestId,
  };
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

export function validateNewDirectoryName(
  name: string,
  parentPath: string,
): { ok: true; name: string } | { ok: false; reason: "empty" | "invalid" } {
  const trimmedName = name.trim();
  if (!trimmedName) {
    return { ok: false, reason: "empty" };
  }
  if (
    trimmedName.length > MAX_DIRECTORY_NAME_LENGTH ||
    trimmedName === "." ||
    trimmedName === ".." ||
    /[\\/]/.test(trimmedName) ||
    hasControlCharacters(trimmedName)
  ) {
    return { ok: false, reason: "invalid" };
  }
  // 按目标设备路径格式判断 Windows 规则，避免 Windows 桌面连 Linux 远端时误伤合法 POSIX 目录名。
  if (
    isWindowsDirectoryPath(parentPath) &&
    (WINDOWS_ILLEGAL_NAME_RE.test(trimmedName) ||
      trimmedName.endsWith(".") ||
      WINDOWS_RESERVED_NAME_RE.test(trimmedName))
  ) {
    return { ok: false, reason: "invalid" };
  }
  return { ok: true, name: trimmedName };
}

export type CreateDirectoryErrorKind =
  | "unsupported"
  | "exists"
  | "permission"
  | "parentMissing"
  | "invalidName"
  | "generic";

export function resolveCreateDirectoryErrorKind(error: unknown): CreateDirectoryErrorKind {
  const message = error instanceof Error ? error.message : String(error);
  if (message.includes("Method not found: createDirectory")) {
    return "unsupported";
  }
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? String((error as { code?: unknown }).code ?? "")
      : "";
  if (code === "EEXIST" || /\bEEXIST\b/.test(message)) {
    return "exists";
  }
  if (
    code === "EACCES" ||
    code === "EPERM" ||
    code === "EROFS" ||
    /\b(?:EACCES|EPERM|EROFS)\b/.test(message)
  ) {
    return "permission";
  }
  if (code === "ENOENT" || code === "ENOTDIR" || /\b(?:ENOENT|ENOTDIR)\b/.test(message)) {
    return "parentMissing";
  }
  if (code === "EINVAL" || code === "ENAMETOOLONG" || /\b(?:EINVAL|ENAMETOOLONG)\b/.test(message)) {
    return "invalidName";
  }
  return "generic";
}

export function formatCreateDirectoryErrorMessage(
  error: unknown,
  formatMessage: (descriptor: { id: string }, values?: Record<string, string>) => string,
): string {
  const kind = resolveCreateDirectoryErrorKind(error);
  switch (kind) {
    case "unsupported":
      return formatMessage({ id: "directoryBrowser.errorCreateFolderUnsupported" });
    case "exists":
      return formatMessage({ id: "directoryBrowser.errorCreateFolderExists" });
    case "permission":
      return formatMessage({ id: "directoryBrowser.errorCreateFolderPermission" });
    case "parentMissing":
      return formatMessage({ id: "directoryBrowser.errorCreateFolderParentMissing" });
    case "invalidName":
      return formatMessage({ id: "directoryBrowser.errorCreateFolderInvalidName" });
    case "generic":
      return formatMessage(
        { id: "directoryBrowser.errorCreateFolder" },
        { error: error instanceof Error ? error.message : String(error) },
      );
  }
}
