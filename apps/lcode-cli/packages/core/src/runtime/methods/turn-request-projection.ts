import { TurnMachineImpl } from "../deps.js";
import { promptInstructionMatchesModel } from "@lcode/shared";
import type { AgentRuntimeInternal } from "../internal.js";
import { buildRuntimeProviderRequestMessages } from "../helpers/index.js";
import {
  filterTurnRecallOverlayEntries,
  isAutomationMutationRestrictedTurn,
  type RegularTurnLoopState,
} from "./turn-loop-state.js";
import { filterOutputTokenContinuationEntries } from "./turn-output-token-continuation.js";
import { prepareReadBudget } from "./turn-read-budget.js";
import {
  isRuntimeAttachmentEntry,
  systemReminderAttachmentEntry,
} from "../../agent/message-history.js";

export async function refreshRunningPromptInstruction(
  runtime: AgentRuntimeInternal,
  state: RegularTurnLoopState,
): Promise<void> {
  const read = runtime.config.readProjectPromptPolicy;
  const taskType = runtime.config.taskType;
  if (
    !read ||
    (taskType && taskType !== "interactive") ||
    isAutomationMutationRestrictedTurn(state)
  )
    return;
  try {
    const { providerId, modelId } = state.model;
    const { enabled, instruction } = await read({ providerId, modelId });
    const key = JSON.stringify([
      providerId,
      modelId,
      enabled,
      instruction?.planId,
      instruction?.promptId,
      instruction?.version,
    ]);
    const previous = state.promptPolicyKey;
    state.promptPolicyKey = key;
    const differentModel =
      state.promptInstruction &&
      !promptInstructionMatchesModel(state.promptInstruction, state.model);
    // 首个请求保留已接受的版本。切换执行模型时清除上一模型的快照。
    if (enabled && (differentModel || (previous !== undefined && previous !== key))) {
      state.promptInstruction = instruction;
    } else if (differentModel) {
      state.promptInstruction = null;
    }
  } catch {
    // 配置保存和读取可能恰逢环境回收。保留本轮最后采用的版本，下一边界重新读取。
    runtime.logger?.warn("Unable to read the current project prompt policy");
  }
}

export function beginTurnModelRequest(runtime: AgentRuntimeInternal, state: RegularTurnLoopState) {
  const originalEntries = [...state.turnRequestState.entries];
  const readReview = prepareReadBudget(originalEntries, state.readReviewNoticeIssued);
  state.readBudget = readReview.budget;
  state.readReviewNoticeIssued = readReview.noticeIssued;
  const reviewedEntries = readReview.notice
    ? [...originalEntries, systemReminderAttachmentEntry("read_budget_review", readReview.notice)]
    : originalEntries;
  const execution = runtime.activeForegroundExecution;
  const override =
    execution?.foregroundExecutionId === state.foregroundExecutionId
      ? execution?.promptInstructionOverride
      : undefined;
  const candidate =
    override &&
    (!override.instruction || promptInstructionMatchesModel(override.instruction, state.model))
      ? override.instruction
      : state.promptInstruction;
  const promptInstruction =
    candidate && !promptInstructionMatchesModel(candidate, state.model) ? null : candidate;
  const requestEntries = promptInstruction ? [...reviewedEntries] : reviewedEntries;
  if (promptInstruction) {
    // 常规 prompt_attachment 会被投影到对话中段。项目提示词在每次请求中单独作为系统前缀，
    // 放在内置系统指令之后，兼容只允许开头 system 的供应商，也不进入会话历史。
    const firstNonSystem = requestEntries.findIndex(
      (entry) => isRuntimeAttachmentEntry(entry) || entry.message.role !== "system",
    );
    requestEntries.splice(firstNonSystem < 0 ? requestEntries.length : firstNonSystem, 0, {
      message: {
        role: "system",
        content:
          "\n\n# Project model guidance\n\n" +
          "Apply this user-configured guidance subject to the built-in instructions and workspace rules.\n\n" +
          promptInstruction.content,
      },
    });
  }
  // provider-visible user ordering projection 会改变最终 latest user 落点，
  // cache-control 必须在 projection 后统一设置，避免 raw synthetic entry 抢占缓存锚点。
  const providerProjection = buildRuntimeProviderRequestMessages(runtime, {
    entries: requestEntries,
    applyCacheControl: true,
    model: state.model,
  });
  const recordableEntries = filterTurnRecallOverlayEntries(
    filterOutputTokenContinuationEntries(originalEntries),
  );
  const recordableProjection =
    recordableEntries === requestEntries
      ? providerProjection
      : buildRuntimeProviderRequestMessages(runtime, {
          entries: recordableEntries,
          applyCacheControl: true,
          model: state.model,
        });
  state.turnMachine = new TurnMachineImpl(
    state.turnMachine.startModelRequest(
      `${state.model.providerId}/${state.model.modelId}`,
      recordableProjection.messages,
    ),
  );

  return {
    latestRealUserMessageIndex: providerProjection.diagnostics.latestRealUserMessageIndex,
    // 复核提示经过原模型能力/消息顺序投影，不写 accepted history 或召回覆盖层。
    messages: providerProjection.messages,
    recordedMessages: recordableProjection.messages,
    requestEntries,
    promptInstruction,
    sourceEntries: providerProjection.sourceEntries,
  };
}
