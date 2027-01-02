import {
  lcodeProtocolMethods,
  lcodeSessionRuntimePreferencesResultSchema,
  worktreeBindingFaultSchema,
  LCODE_SESSION_RUNTIME_PREFERENCES_REQUEST_TIMEOUT_MS,
  type ProjectContextSnapshot,
  type LCodeWorkspaceRef,
} from "@lcode/shared";
import { ProtocolRequestError, type LCodeProtocolAgentServerContext } from "./server-types.js";
import { PROTOCOL_PREPARATION_REQUEST_TIMEOUT_MS } from "./protocol-request-deadlines.js";

/** CLI admission 调用 Host 项目 owner；结果只随该 input 固定，不保存在 renderer 或第二个接受队列。 */
export async function resolveAdmissionProjectContext(
  context: LCodeProtocolAgentServerContext,
  sessionId: string,
): Promise<ProjectContextSnapshot | undefined> {
  const record = context.sessions.get(sessionId);
  if (!record) throw new Error("Project context requires an existing session record");
  return requestProjectContextForWorkspace(
    context,
    record.workspace,
    sessionId,
    record.traceContext.traceId,
  );
}
export async function requestProjectContextForWorkspace(
  context: Pick<LCodeProtocolAgentServerContext, "requestClient">,
  workspace: LCodeWorkspaceRef,
  sessionId: string,
  traceId?: string,
): Promise<ProjectContextSnapshot | undefined> {
  const response = await context
    .requestClient(
      lcodeProtocolMethods.sessionRequestRuntimePreferences,
      {
        sessionId,
        scope: "project-admission",
        projectContext: { version: 1, workspace },
      },
      lcodeSessionRuntimePreferencesResultSchema,
      {
        // 工作集新增成员需要真实 checkout/setup；使用已有准备截止时间，普通偏好读取仍维持原边界。
        timeoutMs: workspace.executionSetRef
          ? PROTOCOL_PREPARATION_REQUEST_TIMEOUT_MS
          : LCODE_SESSION_RUNTIME_PREFERENCES_REQUEST_TIMEOUT_MS,
        ...(traceId ? { trace: { traceId } } : {}),
      },
    )
    .catch((cause: unknown) => {
      // 反向 RPC 的领域码在 data 中，V4 命令回执只读取顶层 reasonCode。只提升已校验的单树故障。
      if (
        workspace.executionBindingId &&
        !workspace.executionSetRef &&
        cause instanceof ProtocolRequestError
      ) {
        const fault = worktreeBindingFaultSchema.safeParse(cause.data);
        if (fault.success)
          throw Object.assign(new Error(fault.data.message, { cause }), {
            reasonCode: fault.data.reasonCode,
          });
      }
      throw cause;
    });
  if (response.projectContext === undefined)
    throw new Error(
      "This Host does not support project collaboration context. Update the Host before sending.",
    );
  return response.projectContext ?? undefined;
}
