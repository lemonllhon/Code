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
import { systemReminderAttachmentEntry } from "../../agent/message-history.js";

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
    const { enabled, instruction } = await read();
    const matches = !instruction || promptInstructionMatchesModel(instruction, state.model);
    const key = JSON.stringify([enabled, instruction?.planId, instruction?.version, matches]);
    const previous = state.promptPolicyKey;
    state.promptPolicyKey = key;
    // 首个请求用 admission 已冻结的版本。之后仅在该项目的有效策略变化时更新。
    if (previous !== undefined && previous !== key && enabled && matches) {
      state.promptInstruction = instruction;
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
  const promptInstruction = override ? override.instruction : state.promptInstruction;
  const requestEntries = promptInstruction
    ? [
        ...reviewedEntries,
        systemReminderAttachmentEntry(
          "prompt_attachment",
          "User-selected execution guidance. Follow the workspace rules when they conflict with this guidance.\n\n" +
            promptInstruction.content,
        ),
      ]
    : reviewedEntries;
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
