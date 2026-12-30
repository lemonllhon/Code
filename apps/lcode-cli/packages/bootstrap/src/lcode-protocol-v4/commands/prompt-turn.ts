// 原生 prompt turn 运行器。
//
// Core admission 只负责接受输入并建立 session-scoped reservation；本文件不再拥有
// activeAbortController，也不等待 projection commit。这样 TurnStarted 之后的任意 Core
// starting/active 状态都会继续挡住同一 session 的第二次 start。
import {
  CoreErrorType,
  isCoreError,
  type TurnBackgroundAttribution,
  type TurnInputIntentMetadata,
} from "@lcode/contracts";
import type { TurnAttachment } from "@lcode/core";
import type { SendInputOptions, SendInputResult } from "../../app/types.js";
import { runWithSessionResidencyFinalization } from "../../lcode-protocol/session-residency.js";
import { SessionEventType } from "@lcode/core";
import { queueItemIdForCommand } from "../command-inbox.js";
import { observeCheckoutInput, type CheckoutInputRecovery } from "./checkout-input-recovery.js";
import { observeCuaGuide } from "./handlers/cua-takeover.js";
import type { V4CommandCoreHost, V4SessionRecordView } from "./types.js";

interface StartPromptTurnParamsBase {
  content: string;
  localCuaGuideSession?: string | null;
  /** v4 锚点：inputId=queryId=commandId（权威数据 sourceCommandId 对账）。 */
  inputId: string;
  inputPresentation?: SendInputOptions["inputPresentation"];
  /** 附件命令面：AttachmentRef 已在 handler 层映射为 core TurnAttachment。 */
  attachments?: TurnAttachment[];
  browserAmbientContext?: SendInputOptions["browserAmbientContext"];
  intent?: TurnInputIntentMetadata;
  /** 标准 Selection 的单次执行约束；不会改写 Session Selection。 */
  modelExecution?: SendInputOptions["modelExecution"];
  sharedContextRefs?: SendInputOptions["sharedContextRefs"];
  contextCapsuleRefs?: SendInputOptions["contextCapsuleRefs"];
  toolDisallowlist?: readonly string[];
  /** sendQueuedNow 已持有 Core promotion lease，要求这次 admission 只能占用空闲位。 */
  requireIdle?: boolean;
  checkoutRecovery?: CheckoutInputRecovery;
}

type StartPromptTurnParams = StartPromptTurnParamsBase & TurnBackgroundAttribution;

interface PromptTurnStartResult {
  /** Core admission 已完成；不等待 TurnStarted 或 projection commit。 */
  turnStarted: Promise<void>;
  /** Core 真实完成 promise，仅供生命周期清理使用，不属于 ACK 边界。 */
  completion?: Promise<unknown>;
  admission: SendInputResult;
  /** 兼容旧调用方；初始 ACK 不再依赖 messageId。 */
  messageId?: string;
}

export class V4PromptRejectedError extends Error {
  readonly turnStartUncertain = false;

  constructor(
    readonly reasonCode: "restoreWarning" | "activePrompt",
    message: string,
  ) {
    super(message);
    this.name = "V4PromptRejectedError";
  }
}

/**
 * 入口只做模型/持久化前置校验，然后调用 app -> Core admission。Core 返回 started 时，
 * 后台生命周期等待 completion 清理 turn 归因和广播状态；RPC 本身立即返回 admission receipt。
 */
export async function startPromptTurn(
  host: V4CommandCoreHost,
  record: V4SessionRecordView,
  params: StartPromptTurnParams,
): Promise<PromptTurnStartResult> {
  const usesExecutionSelection = params.modelExecution?.selectionScope === "execution";
  const activeAutomationId = resolveTurnAutomationId(params);
  const onCuaGuide =
    params.localCuaGuideSession &&
    params.intent?.requestedDelivery === "guide" &&
    !activeAutomationId
      ? observeCuaGuide(host, record, params.localCuaGuideSession, params.inputId)
      : undefined;
  if (!usesExecutionSelection && record.restoreWarning) {
    // app 重启后冷恢复可能跑在 provider registry 推送
    // 之前，record 创建时判「模型不可解析」挂上告警；registry 随后到达时 runtime
    // 早已可服务，但这个一次性标志没人回来清——发送被永久拒（用户只能手动切模型
    // 解锁）。闸前经宿主能力重评：已有可用目标则清除过期告警，随后仍由
    // ensureModelReady 校验当前选择；不能在这里兜底换模型或清空持久选择。
    // 仍无可用模型/宿主不支持 → 维持拒绝。
    if (host.hasUsableRuntimeModelTarget?.(record) === true) {
      host.logger?.info?.("v4 restoreWarning cleared by model catalog recovery", {
        event: "v4.prompt.restore_warning_cleared",
        sessionId: record.app.sessionId,
        warningType: record.restoreWarning.type,
      });
      record.restoreWarning = undefined;
    }
  }
  if (!usesExecutionSelection && record.restoreWarning) {
    throw new V4PromptRejectedError("restoreWarning", record.restoreWarning.message);
  }
  if (!usesExecutionSelection) {
    await host.ensureModelReady?.(record);
  }
  if (record.persistence === "deferred") record.persistence = "immediate";

  const previousAutomationId = record.activeAutomationId;
  const turnToolDisallowlist = buildTurnToolDisallowlist(params, activeAutomationId);
  const recovery =
    params.checkoutRecovery &&
    params.intent?.kind === "sendText" &&
    ((!activeAutomationId && !params.modelExecution) || params.checkoutRecovery !== "defer")
      ? observeCheckoutInput(record, params.checkoutRecovery, params.intent, params)
      : undefined;
  if (activeAutomationId) record.activeAutomationId = activeAutomationId;
  let admission: SendInputResult;
  try {
    admission = await record.app.sendInput(
      {
        text: params.content,
        ...(params.attachments ? { attachments: params.attachments } : {}),
      },
      {
        // Bootstrap controller 曾经被当成 Core busy 真相，并由 projection watchdog
        // 清理它；现在 Core admission 自己持有 reservation，Stop 也直接调用 Core execution。
        delivery: "start_turn",
        ...(onCuaGuide
          ? {
              onEvent: (event) => {
                onCuaGuide(event);
                return recovery?.onEvent(event);
              },
            }
          : recovery
            ? { onEvent: recovery.onEvent }
            : {}),
        ...(params.intent?.requestedDelivery === "guide"
          ? { queueDelivery: "guide" as const }
          : {}),
        ...(params.browserAmbientContext
          ? { browserAmbientContext: params.browserAmbientContext }
          : {}),
        inputId: params.inputId,
        ...(params.inputPresentation ? { inputPresentation: params.inputPresentation } : {}),
        ...turnBackgroundAttributionOf({
          automationId: activeAutomationId,
          // 归因用解析后的 id：resume 段仅靠 inputId 前缀兜底时也要进 core loop state。
        }),
        intent: params.intent,
        ...(params.modelExecution ? { modelExecution: params.modelExecution } : {}),
        ...(params.sharedContextRefs ? { sharedContextRefs: params.sharedContextRefs } : {}),
        ...(params.contextCapsuleRefs ? { contextCapsuleRefs: params.contextCapsuleRefs } : {}),
        ...(turnToolDisallowlist ? { toolDisallowlist: turnToolDisallowlist } : {}),
        ...(params.requireIdle ? { requireIdle: true } : {}),
        queryId: params.inputId as SendInputOptions["queryId"],
      },
    );
  } catch (error) {
    clearPromptRecordState(record, previousAutomationId);
    await host.afterLegacyStateMutation?.(record, "prompt_failed");
    throw error;
  }

  if (admission.kind === "rejected") {
    clearPromptRecordState(record, previousAutomationId);
    throw new V4PromptRejectedError(
      "activePrompt",
      `Core prompt admission rejected: ${admission.reason}`,
    );
  }

  if (admission.kind === "queued") {
    clearPromptRecordState(record, previousAutomationId);
    return { admission, turnStarted: Promise.resolve() };
  }

  const completion = runWithSessionResidencyFinalization(record, async () => {
    let mutationReason = "prompt_completed";
    try {
      const turn = await admission.completion;
      await recovery?.remove();
      await host.settlePreparationRepair?.(
        record.app.sessionId,
        turn.events.some(
          (event) =>
            event.type === SessionEventType.TurnComplete &&
            (event.payload as { resultType?: string }).resultType === "success",
        ),
      );
    } catch (error) {
      mutationReason = "prompt_failed";
      await host.settlePreparationRepair?.(record.app.sessionId, false);
      // 原因：Core 主动取消已按正常终态收尾，命令层不能再次把编辑/切模型抢占报为后台故障。
      const cancelled = isCoreError(error) && error.type === CoreErrorType.TurnCancelled;
      const held = !cancelled && !activeAutomationId && (await recovery?.hold(admission.turnId));
      if (held) {
        host.logger?.warn?.("v4 input paused before checkout execution", {
          event: "v4.prompt.checkout_held",
          code: held,
          inputId: params.inputId,
          sessionId: record.app.sessionId,
          turnId: admission.turnId,
        });
        return;
      }
      await recovery?.remove();
      // 原因：准备期在 TurnStarted/persistUserPrompt 之前失败或取消时，SQLite session_input 仍滞留
      // status='admitted'；重启会被误标为 inputDiscardedOnRestart 并弹出虚假重发横幅。
      // 修复依据：复用的 cancelInputCommand 受 WHERE status='admitted' 保护，已 promoted 的轮次为安全 no-op，
      // 未推广输入则精准收口并归还 reserved shared_context_import。
      const queueItemId = params.intent?.queueItemId ?? queueItemIdForCommand(params.inputId);
      try {
        await host.cancelInputCommand?.(
          record.app.sessionId,
          queueItemId,
          cancelled
            ? "fault.command.turnCancelledBeforeStart"
            : "fault.command.turnFailedBeforeStart",
        );
      } catch (cancelError) {
        host.logger?.warn?.("v4 background turn failed to settle unpromoted session input", {
          cancelError: cancelError instanceof Error ? cancelError.message : String(cancelError),
          event: "v4.prompt.unpromoted_input_settle_failed",
          inputId: params.inputId,
          queueItemId,
          sessionId: record.app.sessionId,
        });
      }
      host.logger?.[cancelled ? "info" : "warn"]?.(
        cancelled ? "v4 background turn cancelled" : "v4 background turn failed",
        {
          ...(cancelled
            ? { event: "v4.prompt.cancelled", status: "cancelled" }
            : {
                error: error instanceof Error ? error.message : String(error),
                event: "v4.prompt.failed",
                status: "failed",
              }),
          inputId: params.inputId,
          sessionId: record.app.sessionId,
        },
      );
    } finally {
      clearPromptRecordState(record, previousAutomationId);
      await host.afterLegacyStateMutation?.(record, mutationReason);
    }
  });
  void completion.catch(() => undefined);
  host.logger?.info?.("v4 prompt admitted", {
    attachmentCount: params.attachments?.length ?? 0,
    event: "v4.prompt.admitted",
    inputId: params.inputId,
    sessionId: record.app.sessionId,
    textLength: params.content.length,
  });
  return { admission, completion, turnStarted: Promise.resolve() };
}

function clearPromptRecordState(
  record: V4SessionRecordView,
  previousAutomationId: string | undefined,
): void {
  record.activeAutomationId = previousAutomationId;
}

function buildTurnToolDisallowlist(
  params: Pick<StartPromptTurnParams, "automationId" | "toolDisallowlist">,
  activeAutomationId = params.automationId,
): readonly string[] | undefined {
  const tools = new Set(params.toolDisallowlist ?? []);
  if (activeAutomationId) {
    // automation 派发漏传身份时，后续 model step 会重新暴露 Cron 写工具。
    for (const toolName of AUTOMATION_MUTATION_TOOL_NAMES) tools.add(toolName);
  }
  return tools.size > 0 ? [...tools] : undefined;
}

export function resolveTurnAutomationId(
  params: Pick<StartPromptTurnParams, "automationId" | "inputId">,
): string | undefined {
  const explicit = params.automationId?.trim();
  if (explicit) return explicit;
  const inputId = params.inputId.trim();
  if (!inputId.startsWith(AUTOMATION_INPUT_ID_PREFIX)) return undefined;
  const separatorIndex = inputId.indexOf(":");
  const automationId = separatorIndex >= 0 ? inputId.slice(0, separatorIndex) : inputId;
  return automationId.length > AUTOMATION_INPUT_ID_PREFIX.length ? automationId : undefined;
}

export function turnBackgroundAttributionOf(params: {
  automationId?: string;
}): TurnBackgroundAttribution {
  if (params.automationId) return { automationId: params.automationId };
  return {};
}

const AUTOMATION_INPUT_ID_PREFIX = "automation-";
// 自删除需要向模型暴露；handler/port 按本轮 automationId 限制目标，创建和修改仍隐藏。
const AUTOMATION_MUTATION_TOOL_NAMES = ["CronCreate", "CronUpdate"] as const;
