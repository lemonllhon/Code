import type { Logger } from "electron-updater";

interface AutoUpdaterLoggerSink {
  info: (...args: unknown[]) => void;
  warn: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
  debug: (...args: unknown[]) => void;
}

interface AutoUpdaterConfigurable {
  autoDownload: boolean;
  disableDifferentialDownload: boolean;
  disableWebInstaller?: boolean;
  autoInstallOnAppQuit: boolean;
  logger: Logger | null;
}

/**
 * 统一配置 electron-updater 运行期开关与日志门禁：
 * 1. Windows 安装包为完整 NSIS 安装器，显式 `disableWebInstaller = true` 消除启动更新告警；
 * 2. 默认屏蔽 electron-updater debug 级近千行 blockmap JSON 与 Range 日志，仅在 `LCODE_AUTO_UPDATE_DEBUG=1` 时透传。
 */
export function configureAutoUpdaterRuntimeDefaults(
  updater: AutoUpdaterConfigurable,
  sink: AutoUpdaterLoggerSink,
  platform: NodeJS.Platform = process.platform,
): void {
  updater.autoDownload = false;
  updater.disableDifferentialDownload = true;
  updater.disableWebInstaller = true;
  updater.autoInstallOnAppQuit = platform === "linux";
  updater.logger = {
    info: (message: unknown) => sink.info(message),
    warn: (message: unknown) => sink.warn(message),
    error: (message: unknown) => sink.error(message),
    debug: (message: string) => {
      if (process.env.LCODE_AUTO_UPDATE_DEBUG === "1") {
        sink.debug(message);
      }
    },
  };
}
