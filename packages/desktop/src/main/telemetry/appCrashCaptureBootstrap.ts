import { app, crashReporter } from "electron";
import { LCODE_ARMS_RUM_ENDPOINT, LCODE_TELEMETRY_ENABLED } from "@lcode/shared";
import { logger } from "./logger.js";
import { initializeCrashCapture } from "./desktopCrashCapture.js";

// 必须先配置目录并归档。ARMS 在 ready 时会扫描和删除已处理的转储。
export const crashCapturePaths = initializeCrashCapture(logger);

function startLocalCrashReporter(): void {
  try {
    crashReporter.start({
      companyName: "",
      productName: app.name || app.getName(),
      submitURL: "https://lcode.invalid/local-crash-only",
      uploadToServer: false,
      compress: true,
    });
    logger.info("[crash-capture] local crashReporter started without remote upload");
  } catch (error) {
    logger.error("[crash-capture] local crashReporter start failed", error);
  }
}

/** 由主进程启动模块调用一次，返回远端 SDK 是否就绪。 */
export async function initializeCrashReporting(startArms: () => Promise<void>): Promise<boolean> {
  if (!LCODE_TELEMETRY_ENABLED || !LCODE_ARMS_RUM_ENDPOINT.trim()) {
    startLocalCrashReporter();
    return false;
  }

  // SDK 可能在启动 Crashpad 后才初始化失败。Electron 没有查询是否已启动的接口，
  // 仅在 SDK 初始化期间记录 start 成功，避免错误地再次启动或漏掉本地采集。
  const originalStart = crashReporter.start;
  let started = false;
  const observeStart: typeof originalStart = (options) => {
    originalStart.call(crashReporter, options);
    started = true;
  };
  try {
    crashReporter.start = observeStart;
    await startArms();
    return true;
  } catch (error) {
    logger.error("[arms] electron init failed", error);
    return false;
  } finally {
    if (crashReporter.start === observeStart) crashReporter.start = originalStart;
    if (!started) startLocalCrashReporter();
  }
}
