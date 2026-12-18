import type { ChromeBrowserDataImportError } from "@lcode/shared";

/**
 * 识别 Windows/SQLite 浏览器 Cookie/Profile 文件被运行中浏览器进程占用的锁错误，
 * 映射为稳定的 `chrome_profile_locked` 错误码，引导用户关闭浏览器后重试。
 */
export function isProfileFileLockError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const code = "code" in error && typeof error.code === "string" ? error.code : "";
  if (["EBUSY", "EACCES", "EPERM", "SQLITE_BUSY", "SQLITE_LOCKED"].includes(code)) return true;
  return /database is locked|EBUSY|SQLITE_BUSY|SQLITE_LOCKED|being used by another process/i.test(
    error.message,
  );
}

export function mapBrowserDataImportFailure(error: unknown): ChromeBrowserDataImportError {
  return isProfileFileLockError(error) ? "chrome_profile_locked" : "chrome_data_import_failed";
}
