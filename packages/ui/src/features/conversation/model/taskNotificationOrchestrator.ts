import type { TaskNotificationPayload } from "@lcode/shared";
import {
  isSessionWorkflowRunLive,
  type ConversationSnapshot,
  type PendingInteraction,
  type SessionSummary,
  type UserInputRequestPayload,
} from "@lcode/shared/lcode-protocol-v4";
import type { IntlInstance } from "@/shared/i18n/index.js";

type FormatMessage = IntlInstance["formatMessage"];
type TerminalStatus = Extract<
  TaskNotificationPayload["status"],
  "completed" | "interrupted" | "failed"
>;

function terminalStatusForSession(session: SessionSummary): TerminalStatus | null {
  const { phase } = session;
  if (phase === "completedSuccess") {
    // 父轮让出执行权时也会成功收口；待子任务结果汇总后才通知。旧帧仅能识别
    // 工作流，hasBackgroundWork 还包括常驻 Bash，不能用它阻止成功通知。
    const pending =
      session.completionPending ??
      session.workflowActivity?.runs.some((run) => isSessionWorkflowRunLive(run.status));
    return pending ? null : "completed";
  }
  // 中止并不代表成功。先保留原始终态，通知标题和提示音才能使用相同的分类。
  if (phase === "completedInterrupted") return "interrupted";
  if (phase === "error") return "failed";
  return null;
}

function taskTitleBody(
  title: string,
  fallbackMessageId: string,
  formatMessage: FormatMessage,
): string {
  const trimmedTitle = title.trim();
  if (trimmedTitle) {
    return formatMessage({ id: "notification.taskWithTitle" }, { title: trimmedTitle });
  }
  return formatMessage({ id: fallbackMessageId });
}

function terminalPayloadForSession(
  session: SessionSummary,
  status: TerminalStatus,
  formatMessage: FormatMessage,
): TaskNotificationPayload {
  if (status === "completed") {
    return {
      taskId: session.sessionId,
      status,
      title: formatMessage({ id: "notification.completed" }),
      body: taskTitleBody(session.title, "notification.completedBody", formatMessage),
    };
  }

  const messageId = status === "interrupted" ? "notification.interrupted" : "notification.error";
  return {
    taskId: session.sessionId,
    status,
    title: formatMessage({ id: messageId }),
    body: taskTitleBody(session.title, messageId, formatMessage),
  };
}

export function collectTerminalTaskNotificationPayloads(params: {
  previousBySessionId: ReadonlyMap<string, SessionSummary>;
  sessions: Iterable<SessionSummary>;
  formatMessage: FormatMessage;
}): TaskNotificationPayload[] {
  const payloads: TaskNotificationPayload[] = [];
  for (const session of params.sessions) {
    const previous = params.previousBySessionId.get(session.sessionId);
    if (!previous || previous === session) continue;

    const status = terminalStatusForSession(session);
    if (!status) continue;

    // 索引合并推送可能跳过汇总轮的 running，前后两帧 phase 均为成功。
    const previousStatus = terminalStatusForSession(previous);
    if (previousStatus === status) continue;

    payloads.push(terminalPayloadForSession(session, status, params.formatMessage));
  }
  return payloads;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPlanApprovalInteraction(payload: UserInputRequestPayload): boolean {
  if (payload.toolName === "ExitPlanMode") {
    return true;
  }
  if (!isPlainRecord(payload.schema)) {
    return false;
  }
  return (
    payload.schema.interaction === "plan_approval" || payload.schema.toolName === "ExitPlanMode"
  );
}

function pendingInteractionPayload(params: {
  snapshot: ConversationSnapshot;
  interaction: PendingInteraction;
  formatMessage: FormatMessage;
}): TaskNotificationPayload | null {
  const { snapshot, interaction, formatMessage } = params;
  const requestId = interaction.interactionId;
  const taskId = snapshot.sessionId;
  const taskTitle = snapshot.meta.title;

  // workspace Hook review 的唯一入口是 Settings；不得把它伪装成
  // permission/elicitation 系统通知。
  if (interaction.payload.kind === "workspaceHookReview") {
    return null;
  }

  if (interaction.payload.kind === "permission") {
    return {
      taskId,
      status: "permission_request",
      requestId,
      title: formatMessage({ id: "notification.permissionRequired" }),
      body:
        interaction.payload.summary.trim() ||
        taskTitleBody(taskTitle, "notification.permissionRequired", formatMessage),
    };
  }

  if (isPlanApprovalInteraction(interaction.payload)) {
    return {
      taskId,
      status: "plan_approval",
      requestId,
      title: formatMessage({ id: "notification.planApprovalRequired" }),
      body: formatMessage({ id: "notification.planApprovalBody" }),
    };
  }

  return {
    taskId,
    status: "elicitation_request",
    requestId,
    title: formatMessage({ id: "notification.inputRequired" }),
    body:
      interaction.payload.prompt.trim() ||
      taskTitleBody(taskTitle, "notification.inputRequired", formatMessage),
  };
}

export function collectPendingInteractionNotificationPayloads(params: {
  snapshot: ConversationSnapshot;
  seenRequestIds: ReadonlySet<string>;
  formatMessage: FormatMessage;
}): TaskNotificationPayload[] {
  return params.snapshot.pendingInteractions
    .filter((interaction) => !params.seenRequestIds.has(interaction.interactionId))
    .flatMap((interaction) => {
      const payload = pendingInteractionPayload({
        snapshot: params.snapshot,
        interaction,
        formatMessage: params.formatMessage,
      });
      return payload ? [payload] : [];
    });
}
