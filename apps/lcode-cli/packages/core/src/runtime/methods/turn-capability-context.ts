import type { AgentRuntimeInternal } from "../internal.js";
import type { RegularTurnLoopState } from "./turn-loop-state.js";

const RECENT_ENTRY_LIMIT = 32;

/** Reads existing owners only; no provider classification, journal queries or second state owner. */
export function turnCapabilityContextTools(
  runtime: AgentRuntimeInternal,
  state: RegularTurnLoopState,
): string[] {
  const tools = new Set<string>();
  if (runtime.getPlanEnabled()) tools.add("ExitPlanMode");
  for (const task of Object.values(runtime.runtimeTaskRegistry.all())) {
    if (task.branchGeneration !== undefined && task.branchGeneration !== runtime.branchGeneration)
      continue;
    // 已通知不代表结果已消费；只要原注册表还保留条目，就保留读取/停止入口。
    tools.add("TaskOutput");
    if (task.type === "local_dynamic_workflow" || task.type === "local_workflow")
      tools.add("GetWorkflowRun");
  }
  for (const entry of state.turnRequestState.entries.slice(-RECENT_ENTRY_LIMIT)) {
    if (entry.kind === "attachment") continue;
    // 仅声明或越界失败的调用不能自行展开下一请求；只读已成功执行的结果名称。
    if (entry.message.role === "tool" && !entry.message.isError && entry.message.toolName)
      tools.add(entry.message.toolName);
  }
  return [...tools];
}
