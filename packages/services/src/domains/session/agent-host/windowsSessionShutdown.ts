/** Windows 注销/关机时系统终止子进程常见的 DBG_TERMINATE_PROCESS 退出码 */
export const WINDOWS_DBG_TERMINATE_PROCESS_EXIT_CODE = 0x40010004;

/** Windows 工作站正在关闭导致新子进程初始化失败的 STATUS_DLL_INIT_FAILED_LOGOFF 退出码 */
export const WINDOWS_STATUS_DLL_INIT_FAILED_LOGOFF_EXIT_CODE = 0xc000026b;

export function isWindowsOsSessionShutdownExitCode(
  code: number | null | undefined,
  platform: NodeJS.Platform = process.platform,
): boolean {
  return (
    platform === "win32" &&
    (code === WINDOWS_DBG_TERMINATE_PROCESS_EXIT_CODE ||
      code === WINDOWS_STATUS_DLL_INIT_FAILED_LOGOFF_EXIT_CODE)
  );
}

export function isWindowsLogoffInitFailureExitCode(
  code: number | null | undefined,
  platform: NodeJS.Platform = process.platform,
): boolean {
  return platform === "win32" && code === WINDOWS_STATUS_DLL_INIT_FAILED_LOGOFF_EXIT_CODE;
}

export function resolveAgentExitTermination(params: {
  code: number | null;
  terminationIntent?: { kind: "expected" | "watchdog_recycle"; reason: string };
  firstCleanupReason?: string;
  platform?: NodeJS.Platform;
}): {
  terminationKind: "expected" | "unexpected" | "watchdog_recycle";
  terminationReason?: string;
} {
  if (params.terminationIntent) {
    return {
      terminationKind: params.terminationIntent.kind,
      terminationReason: params.terminationIntent.reason,
    };
  }
  // Windows 系统注销/关机时会先用 0x40010004 终止 Agent 进程（stdout EOF 早于 exit，
  // 导致 firstCleanupReason 记成 protocol-close），或以 0xC000026B 拒绝新拉起的子进程初始化。
  // 这两类退出码属于 OS 会话关闭而非 Agent 崩溃，应归类为 expected 避免误报 error 与 perf_agent_crash。
  if (isWindowsOsSessionShutdownExitCode(params.code, params.platform)) {
    return {
      terminationKind: "expected",
      terminationReason: "os-session-shutdown",
    };
  }
  return {
    terminationKind: "unexpected",
    terminationReason: params.firstCleanupReason,
  };
}
