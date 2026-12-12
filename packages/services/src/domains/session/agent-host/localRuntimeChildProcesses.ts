import {
  LCODE_AGENT_PROVIDER,
  lcodeProcessChildProcessesResultSchema,
  lcodeProtocolMethods,
  type LCodeProcessChildProcess,
} from "@lcode/shared";
import type { LCodeAgentProcessManager } from "./lcodeAgentProcessManager.js";
import type { LCodeAgentLocalRuntimeChildProcesses } from "./lcodeAgent.js";

/** 资源管理器每秒刷新；子进程映射是纯内存请求，超时就当本轮无映射，不能拖慢采样节拍。 */
const CHILD_PROCESSES_REQUEST_TIMEOUT_MS = 800;

export async function collectLocalRuntimeChildProcesses(
  managers: LCodeAgentProcessManager[],
  signal?: AbortSignal,
): Promise<LCodeAgentLocalRuntimeChildProcesses[]> {
  const managed = managers
    .flatMap((manager) => manager.listManagedProcesses())
    .filter((runtime) => !runtime.client.isDisposed && !runtime.client.storageStartup.isWaiting);
  return Promise.all(
    managed.map(async (runtime) => {
      let children: LCodeProcessChildProcess[] = [];
      try {
        const result = await runtime.client.request(
          lcodeProtocolMethods.processChildProcesses,
          {},
          lcodeProcessChildProcessesResultSchema,
          { timeoutMs: CHILD_PROCESSES_REQUEST_TIMEOUT_MS, lifecycle: "observation", signal },
        );
        children = result.processes;
      } catch {
        // 旧 CLI 不认识该方法或 runtime 正忙：本轮该 Agent 的后代全部归 cli，不影响其它 runtime。
      }
      return {
        pid: runtime.pid,
        provider: LCODE_AGENT_PROVIDER,
        workspacePath: runtime.workspacePath,
        ...(runtime.lane ? { lane: runtime.lane } : {}),
        children,
      };
    }),
  );
}
