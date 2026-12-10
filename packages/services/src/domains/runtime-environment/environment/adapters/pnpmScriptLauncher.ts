import { chmod, readFile } from "node:fs/promises";
import { join } from "node:path";
import { atomicWritePrivateTextFile, withFileLock } from "@lcode/shared/node";

/** 启动器不包含项目路径；同一 Host 的并发进程从自己的冻结环境读取参数。 */
export function createPnpmScriptLauncher(dataDir: string) {
  const dir = join(dataDir, "command-launchers", "v1");
  async function publish(name: string, source: string) {
    const path = join(dir, name);
    const read = () =>
      readFile(path, "utf8").catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return undefined;
        throw error;
      });
    if ((await read()) !== source) {
      await withFileLock(path, async () => {
        if ((await read()) !== source) await atomicWritePrivateTextFile(path, source);
      });
    }
    // 原子文本发布是 0600；每个返回的 POSIX 启动器均须在交付前具备执行位。
    if (process.platform !== "win32") await chmod(path, 0o700);
  }
  return async () => {
    await publish("pnpm", '#!/bin/sh\nexec "$LCODE_FROZEN_NODE" "$LCODE_FROZEN_PNPM" "$@"\n');
    if (process.platform === "win32")
      await publish(
        "pnpm.cmd",
        '@echo off\r\nsetlocal DisableDelayedExpansion\r\n"%LCODE_FROZEN_NODE%" "%LCODE_FROZEN_PNPM%" %*\r\nexit /b %errorlevel%\r\n',
      );
    return dir;
  };
}
