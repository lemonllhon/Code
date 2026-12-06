import { createMessageId, SessionEventType, traceContextToLogContext } from "../deps.js";
import type { MessageId, TraceContext } from "../deps.js";
import type {
  BackgroundResultOriginMeta,
  BackgroundTaskResultConsumedPayload,
} from "@lcode/contracts";
import { createRuntimeCommandId, type TaskNotificationRuntimeCommand } from "../command-queue.js";
import { runtimeInputMetadata } from "../../agent/runtime-input-presentation.js";
import type { AgentRuntimeInternal } from "../internal.js";
import type { SealBackgroundTaskNotificationsInput } from "../types.js";
import { shouldSuppressSealedSubagentBashNotification } from "../../runtime-task/notification-policy.js";

export function enqueueBackgroundTaskNotification(
  this: AgentRuntimeInternal,
  notification: {
    originMeta?: BackgroundResultOriginMeta;
    taskId?: string;
    text: string;
    toolName?: string;
    traceContext: TraceContext;
  },
): void {
  if (this.shuttingDown) {
    // 防御直接调用路径：session teardown 期间只允许任务状态收口，不能再启动模型轮次。
    this.logger?.info?.("Dropped background task notification during runtime shutdown", {
      ...traceContextToLogContext(notification.traceContext),
      event: "runtime.background_task_notification.shutdown_dropped",
      module: "core.runtime",
      taskId: notification.taskId,
      toolName: notification.toolName,
    });
    return;
  }
  const task = notification.taskId ? this.runtimeTaskRegistry.get(notification.taskId) : undefined;
  const branchGeneration = task?.branchGeneration ?? this.branchGeneration;
  if (branchGeneration !== this.branchGeneration) {
    this.logger?.debug("Dropped stale-branch background task notification", {
      ...traceContextToLogContext(notification.traceContext),
      branchGeneration,
      currentBranchGeneration: this.branchGeneration,
      event: "runtime.background_task_notification.stale_branch_dropped",
      module: "core.runtime",
      taskId: notification.taskId,
    });
    return;
  }
  const commandId = createRuntimeCommandId();
  // wake 入账本（admitted）。runtime 命令队列是纯内存的，账本是唯一
  // durable 痕迹——崩溃重启后后台子进程已死、通知不可恢复，resume 会把残留
  // admitted 收口为 discarded(session_resumed)（留痕不静默，同一语义）。
  const saveAdmission = () =>
    this.sessionStore?.saveSessionInput?.({
      id: String(commandId),
      sessionID: this.sessionId,
      kind: "backgroundNotification",
      delivery: "queue",
      payload: {
        text: notification.text,
        ...(notification.taskId ? { taskId: notification.taskId } : {}),
        ...(notification.originMeta ? { originMeta: notification.originMeta } : {}),
      },
    });
  const pending = saveAdmission();
  let admitted = !pending;
  const admission =
    pending &&
    this.trackResidencyBlockingWork(pending).then(
      () => {
        admitted = true;
      },
      () => {},
    );
  const ensureAdmitted = async () => {
    await admission;
    if (!admitted) {
      await saveAdmission();
      admitted = true;
    }
  };
  const waveId = task?.type === "local_agent" ? task.waveId : undefined;
  const immediateWake =
    task?.type === "local_agent" && waveId !== undefined ? task.status !== "completed" : true;
  this.enqueueRuntimeCommand({
    branchGeneration,
    ensureAdmitted,
    createdAt: new Date(),
    id: commandId,
    mode: "task-notification",
    priority: "next",
    source: "background_task",
    originMeta: notification.originMeta,
    taskId: notification.taskId,
    taskLifecycleId: task?.lifecycleId,
    ...(waveId ? { waveId } : {}),
    immediateWake,
    text: notification.text,
    toolName: notification.toolName,
    traceContext: notification.traceContext,
  });
}

export function sealBackgroundTaskNotifications(
  this: AgentRuntimeInternal,
  input: SealBackgroundTaskNotificationsInput,
): void {
  if (this.config.taskType !== "subagent_child") return;
  this.backgroundTaskNotificationsSealed = true;
  this.backgroundTaskNotificationSealReason = input.reason;
  this.logger?.info?.("Subagent runtime background task notifications sealed", {
    ...traceContextToLogContext(input.traceContext ?? this.rootTraceContext),
    event: "runtime.background_task_notifications.sealed",
    module: "core.runtime",
    reason: input.reason,
  });
}

export async function persistBackgroundTaskNotificationCommand(
  this: AgentRuntimeInternal,
  command: TaskNotificationRuntimeCommand,
): Promise<MessageId> {
  const persisted = await persistBackgroundTaskNotificationBatch.call(this, [command], true);
  return persisted.messageId;
}

interface PersistedBackgroundTaskNotificationBatch {
  /** 仅整批来源一致时存在；混合/缺失来源不能从代表任务推断。 */
  backgroundSource?: BackgroundResultOriginMeta["backgroundSource"];
  messageId: MessageId;
  originMeta?: BackgroundResultOriginMeta;
  text: string;
}

const MAX_BACKGROUND_RESULT_TITLES = 3;

function resolveBackgroundTaskNotificationSource(
  commands: readonly [TaskNotificationRuntimeCommand, ...TaskNotificationRuntimeCommand[]],
): BackgroundResultOriginMeta["backgroundSource"] | undefined {
  const source = commands[0].originMeta?.backgroundSource;
  if (!source || commands.some((command) => command.originMeta?.backgroundSource !== source)) {
    // 展示 metadata 只保留代表任务，不能把首项来源当作整批因果来源；
    // 混合或缺失来源留空，避免 notification 到达顺序改变 message_source。
    return undefined;
  }
  return source;
}

function resolveBackgroundTaskNotificationOriginMeta(
  commands: readonly [TaskNotificationRuntimeCommand, ...TaskNotificationRuntimeCommand[]],
): BackgroundResultOriginMeta | undefined {
  // 单条：originMeta 整体透传，workflowNotification 载荷免费搭车（manifest 渲染的唯一数据源）。
  if (commands.length === 1) return commands[0].originMeta;

  const originMetas: BackgroundResultOriginMeta[] = [];
  for (const command of commands) {
    const originMeta = command.originMeta;
    if (!originMeta?.workId.trim() || !originMeta.title.trim()) return undefined;
    originMetas.push(originMeta);
  }

  const representative = originMetas[0];
  if (!representative) return undefined;
  const visibleTitles = originMetas
    .slice(0, MAX_BACKGROUND_RESULT_TITLES)
    .map((originMeta) => originMeta.title.trim());
  const remainingCount = originMetas.length - visibleTitles.length;
  const title = [...visibleTitles, ...(remainingCount > 0 ? [`+${remainingCount}`] : [])].join(
    " · ",
  );

  // 多 notification 共用一个 turn 后若直接丢弃 originMeta，后台结果会退化为
  // 普通 assistant 渲染。这里复用首个任务的展示锚点并只合成 title，不引入 batch schema。
  //
  // workflowNotification 载荷**刻意不合成**：manifest 是「一轮 ↔ 一张」的对应，批量下这条关系不成立——谎报第一条的
  // 载荷比整轮退化成裸标题行更坏。只保留 {backgroundSource, title, workId} 三个基字段，
  // 整轮据此退回现状标题行。
  return {
    backgroundSource: representative.backgroundSource,
    title,
    workId: representative.workId,
  };
}

export async function persistBackgroundTaskNotificationBatch(
  this: AgentRuntimeInternal,
  commands: readonly [TaskNotificationRuntimeCommand, ...TaskNotificationRuntimeCommand[]],
  midTurn = false,
): Promise<PersistedBackgroundTaskNotificationBatch> {
  const firstCommand = commands[0];
  const backgroundSource = resolveBackgroundTaskNotificationSource(commands);
  const originMeta = resolveBackgroundTaskNotificationOriginMeta(commands);
  const text = commands.map((command) => command.text).join("\n\n");
  const messageID = createMessageId(String(firstCommand.id));
  const inputPresentation = midTurn ? "task_notification_steer" : "task_notification";
  const ids: [string, ...string[]] = [
    firstCommand.id,
    ...commands.slice(1).map((command) => command.id),
  ];
  const persist = async () => {
    await this.ensureContextInitialized(firstCommand.traceContext);
    await Promise.all(commands.map((command) => command.ensureAdmitted?.()));
    if (
      firstCommand.branchGeneration !== this.branchGeneration ||
      this.activeForegroundExecution?.controller.signal.aborted ||
      this.shuttingDown
    )
      throw new Error("Background notification delivery is no longer active");
    await this.persistSyntheticUserNoticeForSession({
      notificationInputIds: ids,
      messageID,
      metadata: {
        inputPresentation,
        ...(originMeta ? { originMeta } : {}),
        visibility: "model-only",
      },
      sessionId: this.sessionId,
      source: "background_task",
      text,
      traceContext: firstCommand.traceContext,
      visibility: "model-only",
    });
  };
  // 同批、同 ID 重试一次。持续失败交回队列，前台轮仍可继续。
  try {
    await persist();
  } catch {
    try {
      await persist();
    } catch (error) {
      throw new BackgroundNotificationPersistenceError(error);
    }
  }
  this.messageHistory.addUser(text, runtimeInputMetadata(inputPresentation));
  // outer drain 过去逐条持久化并逐条启动模型轮，pending 数量会线性放大
  // request 数。整批只写一条 synthetic message，同时仍逐项结算 ledger 身份。
  for (const command of commands) {
    // 根因：active-loop 不发 TurnStarted，旧 V4 只更新通知对应的工具行，
    // 已进入父任务的结果会永久残留 resultPending。单条/批量在此共用消费事实，
    // 只在通知持久化成功后发射，并使用入队时固定的代次保护 resume 的新工作。
    const workId = command.taskId ?? command.originMeta?.workId;
    if (workId && command.taskLifecycleId) {
      const payload: BackgroundTaskResultConsumedPayload = {
        workId,
        lifecycleId: command.taskLifecycleId,
        messageId: String(messageID),
        sourceCommandId: String(command.id),
        delivery: midTurn ? "activeLoop" : "continuation",
      };
      const event = this.createEvent(
        SessionEventType.BackgroundTaskResultConsumed,
        payload,
        command.traceContext,
      );
      try {
        await this.appendEvent(event, command.traceContext);
      } catch {
        // 正文和账本已提交。事件写入重试只使用原消费身份，不能重投正文或中断父会话。
        try {
          await this.appendEvent(event, command.traceContext);
        } catch (error) {
          this.logger?.warn("Background notification consumption event could not be published", {
            event: "background_task.notification.consumption_publish_failed",
            commandId: command.id,
            messageId: messageID,
            errorMessage: error instanceof Error ? error.message : String(error),
          });
        }
      }
    }
  }
  return {
    ...(backgroundSource ? { backgroundSource } : {}),
    messageId: messageID,
    ...(originMeta ? { originMeta } : {}),
    text,
  };
}

export class BackgroundNotificationPersistenceError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : "Notification persistence failed", { cause });
  }
}

export function shouldSuppressTaskNotificationRuntimeCommand(
  this: AgentRuntimeInternal,
  command: TaskNotificationRuntimeCommand,
): boolean {
  const registryTask = command.taskId ? this.runtimeTaskRegistry.get(command.taskId) : undefined;
  if (
    !shouldSuppressSealedSubagentBashNotification({
      isSubagentChildRuntime: this.config.taskType === "subagent_child",
      notificationSealed: this.backgroundTaskNotificationsSealed,
      registryTask,
      toolName: command.toolName,
    })
  ) {
    return false;
  }

  this.logger?.info?.("Suppressed sealed subagent background Bash notification", {
    ...traceContextToLogContext(command.traceContext),
    commandId: command.id,
    event: "runtime.background_task_notification.suppressed",
    module: "core.runtime",
    reason: this.backgroundTaskNotificationSealReason,
    taskId: command.taskId,
    toolName: command.toolName,
  });
  return true;
}
