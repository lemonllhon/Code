import { homedir } from "node:os";
import {
  copyDataDirectory,
  getDataBaseDir,
  validateDataBaseDirTarget,
} from "#src/foundation/paths.js";
import type { ISettingService } from "./setting.js";

/** 目录命令仍通过同一个设置 owner 提交，不另行写设置文件。 */
export function settingDirectoryCommands(
  update: ISettingService["update"],
): Pick<ISettingService, "updateDataBaseDir"> {
  let migrationInProgress = false;
  return {
    async updateDataBaseDir(newDir) {
      // 复制与设置提交属于同一次目录变更；并发请求不能在复制途中切换下一次目标。
      if (migrationInProgress) throw new Error("Data directory migration already in progress");
      migrationInProgress = true;
      try {
        const currentBaseDir = getDataBaseDir();
        const targetBaseDir = newDir?.trim() || homedir();
        const validation = validateDataBaseDirTarget(targetBaseDir);
        if (!validation.ok) {
          // 中文依据：安装器管理的目录不能保存应用数据，否则升级可能覆盖数据。
          throw Object.assign(new Error(`${validation.code}: ${validation.forbiddenDir}`), {
            code: validation.code,
          });
        }
        if (currentBaseDir !== targetBaseDir)
          await copyDataDirectory(currentBaseDir, targetBaseDir);
        await update({ dataBaseDir: newDir });
      } finally {
        migrationInProgress = false;
      }
    },
  };
}
