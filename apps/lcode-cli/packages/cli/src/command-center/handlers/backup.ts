import type { TuiSubmitPromptResult } from "@lcode/tui";
import type { CommandCenterDeps } from "../types.js";

// 独立 TUI 未连接目标 Host 的备份服务，旧子命令引导到实际管理计划和凭据的设置页。
export function handleBackupCommand(_args: string, deps: CommandCenterDeps): TuiSubmitPromptResult {
  return {
    mode: deps.getMode?.(),
    response: deps.getLocale?.()?.startsWith("zh")
      ? "请打开 LCode 设置 → 数据与统计 → 自动备份。在「Git 备份」中查看状态、启停计划或立即备份，在「管理」中配置本地目录、OSS、MinIO 和恢复密钥。"
      : "Open LCode Settings → Data & Statistics → Automatic Backup. Use Git backup to view status, change the schedule or run a backup. Open Manage to configure local storage, OSS, MinIO and recovery keys.",
  };
}
