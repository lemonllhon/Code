import { directoryCorrection } from "@lcode/shared";
import type { AgentRuntimeInternal } from "../internal.js";
import type { ExecuteTurnOptions } from "../types.js";

export async function collectDirectoryCorrection(
  runtime: AgentRuntimeInternal,
  options: ExecuteTurnOptions | undefined,
  displayInput: string,
) {
  const intent = options?.intent;
  if (
    intent?.kind !== "sendText" ||
    intent.provenance ||
    options?.inputSource ||
    options?.skipInputRecord ||
    (options?.inputPresentation && options.inputPresentation !== "user_steer") ||
    runtime.config.subagentContext ||
    (runtime.config.taskType && runtime.config.taskType !== "interactive")
  )
    return;
  const project = runtime.projectContextForTools;
  // 多成员只接受明确点名的成员，重名、导入、重试和后台消息都不能累积独立证据。
  const raw = (intent.text ?? displayInput).trim();
  if (raw.length > 640) return;
  const named = /^@([^\s]+)\s+(.+)$/u.exec(raw);
  const members = named
    ? project?.members.filter((m) => [m.memberId, m.label, m.workspacePath].includes(named[1]!))
    : project?.members;
  if ((named && !project) || (project && members?.length !== 1)) return;
  const text = directoryCorrection(named?.[2] ?? raw);
  if (!text) return;
  const member = members?.[0];
  const directory = member?.workspacePath ?? runtime.workspaceRoot;
  await runtime.contextSourcePort?.recordDirectoryCorrection?.(
    {
      directory,
      deviceId: member?.source?.kind === "remote" ? member.source.deviceId : undefined,
      workspaceIdentity: member ? member.workspaceIdentity : runtime.config.workspaceIdentity,
      projectId: project?.projectId,
    },
    text,
    runtime.sessionId,
    intent.sourceCommandId,
  );
}
