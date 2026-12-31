import { spawn } from "node:child_process";
import { realpath, stat } from "node:fs/promises";
import { join, win32 } from "node:path";
import { BrowserWindow, dialog, ipcMain } from "electron";
import { getAppConfigDir, readLocalWorktreeOrigin } from "@lcode/services/desktop-main";
import { PlatformChannels, type Locale } from "@lcode/shared";
import { createWorkspaceExecutableRunner } from "./workspaceExecutable.js";

export function registerWorkspaceExecutableIpc(options: {
  windowWorkspaceMap: Map<number, Set<string>>;
  currentApplicationLocale(): Locale;
}) {
  if (process.platform !== "win32") return;
  const run = createWorkspaceExecutableRunner({
    platform: process.platform,
    currentRoots: (id) =>
      BrowserWindow.fromId(id) ? options.windowWorkspaceMap.get(id) : undefined,
    worktreeOrigin: (root) => readLocalWorktreeOrigin(join(getAppConfigDir(), "worktrees"), root),
    realpath,
    async fileIdentity(path) {
      const file = await stat(path, { bigint: true });
      return file.isFile()
        ? [file.dev, file.ino, file.size, file.mtimeNs, file.ctimeNs].join(":")
        : null;
    },
    async confirm(id, path) {
      const win = BrowserWindow.fromId(id);
      if (!win) return false;
      const zh = options.currentApplicationLocale().startsWith("zh");
      const result = await dialog.showMessageBox(win, {
        type: "warning",
        message: zh ? "运行此程序？" : "Run this program?",
        detail:
          path +
          "\n\n" +
          (zh
            ? "此程序将使用你的本机权限运行。请仅运行来源可信的程序。"
            : "This program will run with your local permissions. Only run programs you trust."),
        buttons: zh ? ["取消", "运行"] : ["Cancel", "Run"],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      return result.response === 1;
    },
    launch: (file) =>
      new Promise<void>((resolve, reject) => {
        // 不把文件名交给命令解释器。启动成功即返回，用户启动的程序独立于 LCode 生命周期。
        const child = spawn(file, [], {
          cwd: win32.dirname(file),
          shell: false,
          stdio: "ignore",
          detached: true,
        });
        child.once("error", reject);
        child.once("spawn", () => {
          child.unref();
          resolve();
        });
      }),
  });
  ipcMain.handle(PlatformChannels.RunWorkspaceExecutable, (event, payload: unknown) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.webContents !== event.sender || event.senderFrame !== event.sender.mainFrame) {
      return "failed";
    }
    return run(win.id, payload);
  });
}
