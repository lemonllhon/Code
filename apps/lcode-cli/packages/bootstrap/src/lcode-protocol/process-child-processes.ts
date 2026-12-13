import type { McpTrackedProcess } from "@lcode/adapters";
import type { ExecdTrackedChildProcess } from "@lcode/adapters/exec";
import type { LCodeProcessChildProcessesResult } from "@lcode/shared";
import { resolveOfficialPluginNameByHostMcpServerName } from "../app/official-plugin-definitions.js";

/**
 * `process/childProcesses`：把 MCP 进程注册表与 lcode-execd 守护进程内存映射整理成协议结果。
 * 只做内存归属补齐，不做任何 I/O；CPU/内存采样由桌面 Host 完成。
 */
export function listChildProcesses(
  trackedMcp: readonly McpTrackedProcess[],
  trackedExecd: readonly ExecdTrackedChildProcess[] = [],
): LCodeProcessChildProcessesResult {
  const mcpProcesses = trackedMcp.map((process) => {
    const pluginName =
      process.pluginName ??
      (process.mcpSource === "builtin"
        ? resolveOfficialPluginNameByHostMcpServerName(process.serverName)
        : undefined);
    return {
      pid: process.pid,
      serverName: process.serverName,
      mcpSource: process.mcpSource,
      ...(pluginName ? { pluginName } : {}),
    };
  });
  const execdProcesses = trackedExecd.map((proc) => ({
    pid: proc.pid,
    kind: "execd" as const,
    serverName: "lcode-execd",
    mcpSource: "builtin" as const,
    ownerKind: proc.ownerKind,
    lifecycleState: proc.lifecycleState,
  }));
  return {
    processes: [...mcpProcesses, ...execdProcesses],
  };
}
