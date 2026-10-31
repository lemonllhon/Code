import { access, copyFile, mkdir } from "node:fs/promises";
import { join, dirname } from "node:path";
import { constants } from "node:fs";
import {
  settingsSyncAgentsFileRequestSchema,
  settingsSyncAgentsFileCopyRequestSchema,
  type SettingsSyncAgentsFileRequest,
  type SettingsSyncAgentsFileCopyRequest,
  type SettingsSyncAgentsFileMigrationStatus,
  type SettingsSyncAgentsFileCopyResult,
} from "@lcode/shared";

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/** 同一入口解析显示与实际复制路径，不能把 Codex 的缺失源回退到 Claude。 */
export function createAgentsFileMigration(resolveHome: () => string) {
  const paths = (provider: "claude" | "codex") => {
    const home = resolveHome();
    return {
      provider,
      sourcePath:
        provider === "codex"
          ? join(process.env.CODEX_HOME?.trim() || join(home, ".codex"), "AGENTS.md")
          : join(home, ".claude", "CLAUDE.md"),
      targetPath: join(home, ".lcode", "AGENTS.md"),
    };
  };
  return {
    async getAgentsFileMigrationStatus(
      input: SettingsSyncAgentsFileRequest,
    ): Promise<SettingsSyncAgentsFileMigrationStatus> {
      const request = settingsSyncAgentsFileRequestSchema.parse(input);
      const resolved = paths(request.provider);
      const [sourceExists, targetExists] = await Promise.all([
        exists(resolved.sourcePath),
        exists(resolved.targetPath),
      ]);
      return {
        ...resolved,
        sourceExists,
        targetExists,
        supported: sourceExists,
        ...(sourceExists ? {} : { unavailableReason: "missingSource" as const }),
      };
    },
    async copyAgentsFileToLcodeAgentsFile(
      input: SettingsSyncAgentsFileCopyRequest,
    ): Promise<SettingsSyncAgentsFileCopyResult> {
      const request = settingsSyncAgentsFileCopyRequestSchema.parse(input);
      const resolved = paths(request.provider);
      const [sourceExists, targetExists] = await Promise.all([
        exists(resolved.sourcePath),
        exists(resolved.targetPath),
      ]);
      if (!sourceExists || (targetExists && request.overwrite !== true))
        return {
          ...resolved,
          status: "skipped",
          overwritten: false,
          skippedReason: !sourceExists ? "missingSource" : "targetExists",
        };
      await mkdir(dirname(resolved.targetPath), { recursive: true });
      try {
        // 检测与复制之间可能有另一个窗口先写目标；未确认覆盖时必须由文件系统排他保护。
        await copyFile(
          resolved.sourcePath,
          resolved.targetPath,
          request.overwrite ? 0 : constants.COPYFILE_EXCL,
        );
      } catch (error) {
        if (!request.overwrite && (error as NodeJS.ErrnoException).code === "EEXIST")
          return {
            ...resolved,
            status: "skipped",
            overwritten: false,
            skippedReason: "targetExists",
          };
        throw error;
      }
      return { ...resolved, status: "copied", overwritten: targetExists };
    },
  };
}
