import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * Windows 下 Chrome++（常在 chrome.exe 同目录投放 version.dll / chrome++.ini 劫持进程启动与远程调试）
 * 容易导致无头调试端口异常或 Profile 行为偏移；自动发现时识别并降权，优先选用干净的 Chrome / Edge。
 */
export function hasChromePlusSidecar(
  executablePath: string,
  platform: NodeJS.Platform | string = process.platform,
  pathExists: (path: string) => boolean = existsSync,
): boolean {
  if (platform !== "win32") return false;
  const dir = dirname(executablePath);
  return pathExists(join(dir, "version.dll")) || pathExists(join(dir, "chrome++.ini"));
}
