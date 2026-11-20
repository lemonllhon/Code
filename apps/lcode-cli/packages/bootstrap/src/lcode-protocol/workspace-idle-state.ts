import { lcodeWorkspaceReadIdleStateParamsSchema } from "@lcode/shared";
import type { ProtocolDispatchHost } from "./server-dispatch.js";
import { parseParams } from "./server-types.js";

export function readWorkspaceIdleState(host: ProtocolDispatchHost, rawParams: unknown) {
  parseParams(lcodeWorkspaceReadIdleStateParamsSchema, rawParams);
  return { idle: isWorkspaceIdle(host, 1) };
}

export function isWorkspaceIdle(host: ProtocolDispatchHost, activeOperationCount: 0 | 1): boolean {
  const { context } = host;
  // 根因：界面保温期结束只清理订阅，已预热的 OS 进程仍驻留。回收依据必须来自
  // CLI 的实时所有权；只接受空进程，已登记的会话与在途物化均阻止回收。
  return (
      context.sessionResidentPool?.isIdle(activeOperationCount) === true &&
      host.runtimeResources?.isIdle() === true &&
      context.sessions.size === 0 &&
      !context.sessionResumeFlights?.size &&
      !context.v4Interactions.hasPending() &&
      context.v4Gateway?.hasWorkKeepingAgentResident() === false &&
      host.postResponseOutbox.size === 0 &&
      host.pluginOperationControllers.size === 0 &&
      host.workspaceGenerateTextControllers.size === 0
  );
}
