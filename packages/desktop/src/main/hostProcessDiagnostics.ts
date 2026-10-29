import type { UtilityProcess } from "electron";
import { createHostFatalErrorDiagnostic } from "./hostFatalErrorDiagnostic.js";
import { createHostLogRelay } from "./hostLogRelay.js";

/** 每个 child 只有这个入口拥有管道解码和致命报告，退出恢复仍归窗口生命周期。 */
export function bindHostProcessDiagnostics(
  child: UtilityProcess,
  label: string,
  hostId: string,
  logger: Parameters<typeof createHostLogRelay>[1],
): ReturnType<typeof createHostLogRelay> {
  // Electron 在 exit 后会清空 child.pid；保留已观察到的 PID 供迟到的管道尾部关联旧代。
  let pid = child.pid ?? null;
  child.once("spawn", () => {
    pid = child.pid ?? pid;
  });
  let exited = false;
  const context = () => ({ hostId, pid });
  const relay = createHostLogRelay(label, {
    info: (...args) => logger.info(...args, context()),
    warn: (...args) => logger.warn(...args, context()),
    error: (...args) => logger.error(...args, context()),
  });
  child.stderr?.on("data", (data: Buffer) => {
    relay.onStderr(data);
    // Utility 管道的 end/close 可能不再到达；已退出 child 的迟到尾部按 data 冲刷，不能等计时器。
    if (exited) relay.flushRawLogs();
  });
  child.stderr?.once("end", () => relay.flushStderr());
  child.stderr?.once("close", () => relay.flushStderr());
  child.stdout?.on("data", (data: Buffer) => {
    relay.onStdout(data);
    if (exited) relay.flushStdout();
  });
  child.stdout?.once("end", () => relay.flushStdout());
  child.once("exit", () => {
    exited = true;
    relay.flushRawLogs();
  });
  child.on("error", (type, location, report) => {
    try {
      // FatalError 可绕过 Host 的 JS 日志；由仍存活的 Main 留存 hostId/PID 与报告投影。
      logger.error(`[host-fatal-error] (${label}):`, {
        ...context(),
        observedAt: new Date().toISOString(),
        ...createHostFatalErrorDiagnostic(type, location, report),
      });
    } catch {
      // 不能让报告解析或日志 sink 故障阻断后续 exit 清理及有界恢复。
    }
  });
  return relay;
}
