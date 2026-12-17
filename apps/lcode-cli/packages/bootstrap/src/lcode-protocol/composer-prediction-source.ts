import {
  SessionEventType,
  type SessionEvent,
  type SessionId,
  type SessionInfo,
} from "@lcode/contracts";
import {
  COMPOSER_PREDICTION_QUERY_SOURCE,
  type LCodeWorkspaceGenerateTextParams,
  type LCodeWorkspaceRef,
} from "@lcode/shared";
import { isReadOnlyChildTaskType } from "./child-session-policy.js";
import {
  ConversationReadWorkspaceError,
  conversationReadScopeFault,
  resolveConversationReadWorkspace,
} from "./conversation-read-workspace.js";
import {
  ProtocolRequestError,
  type LCodeProtocolAgentServerContext,
  type LCodeProtocolSessionRecord,
} from "./server-types.js";

function isEligiblePersistedSession(session: SessionInfo): boolean {
  return (
    session.time.archived === undefined &&
    !session.parentID &&
    !isReadOnlyChildTaskType(session.taskType) &&
    (!session.taskType || session.taskType === "interactive" || session.taskType === "fork")
  );
}

/**
 * 绑定 composerPrediction 的精确目标会话：
 * - 自动请求仅允许已驻留 resident session，绝不冷启动；
 * - 手动 Tab 请求命中冷会话时，先校验非归档、非子会话/自动化及工作区/attachment 边界，再经单飞门激活精确会话。
 */
export async function resolveComposerPredictionSession(
  context: LCodeProtocolAgentServerContext,
  params: LCodeWorkspaceGenerateTextParams,
  activateColdSession: (sessionId: string, workspace: LCodeWorkspaceRef) => Promise<void>,
  abortSignal?: AbortSignal,
): Promise<LCodeProtocolSessionRecord> {
  const prediction = params.composerPrediction!;
  let active = context.sessions.get(prediction.sessionId);
  if (active) {
    if (conversationReadScopeFault(active.workspace, params.workspace)) {
      throw new ProtocolRequestError(-32010, "Composer prediction source is unavailable");
    }
    return active;
  }

  if (prediction.trigger !== "manual") {
    throw new ProtocolRequestError(-32010, "Composer prediction source is unavailable");
  }

  abortSignal?.throwIfAborted();
  const persisted = await context.deps.sessionStore?.getSession(prediction.sessionId as SessionId);
  if (!persisted || !isEligiblePersistedSession(persisted)) {
    throw new ProtocolRequestError(-32010, "Composer prediction source is unavailable");
  }

  try {
    await resolveConversationReadWorkspace(
      context,
      prediction.sessionId,
      persisted,
      params.workspace,
    );
  } catch (error) {
    if (error instanceof ConversationReadWorkspaceError) {
      throw new ProtocolRequestError(-32010, "Composer prediction source is unavailable");
    }
    throw error;
  }

  abortSignal?.throwIfAborted();
  const activatedByGateway =
    (await context.v4Gateway?.ensureSessionActivated(prediction.sessionId, params.workspace)) ??
    false;
  if (!activatedByGateway) {
    await activateColdSession(prediction.sessionId, params.workspace);
  }

  abortSignal?.throwIfAborted();
  active = context.sessions.get(prediction.sessionId);
  if (!active || conversationReadScopeFault(active.workspace, params.workspace)) {
    throw new ProtocolRequestError(-32010, "Composer prediction source is unavailable");
  }
  return active;
}

/** 输入建议属于无正文辅助请求，不代表用户消息活动，避免把历史会话顶到侧栏顶部。 */
export function isComposerPredictionNonActivityEvent(event: SessionEvent): boolean {
  return (
    (event.type === SessionEventType.ModelRequest ||
      event.type === SessionEventType.ModelComplete) &&
    typeof event.payload === "object" &&
    event.payload !== null &&
    "querySource" in event.payload &&
    event.payload.querySource === COMPOSER_PREDICTION_QUERY_SOURCE
  );
}
