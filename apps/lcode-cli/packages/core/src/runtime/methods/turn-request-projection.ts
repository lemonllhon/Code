import { TurnMachineImpl } from "../deps.js";
import type { AgentRuntimeInternal } from "../internal.js";
import { buildRuntimeProviderRequestMessages } from "../helpers/index.js";
import { filterTurnRecallOverlayEntries, type RegularTurnLoopState } from "./turn-loop-state.js";
import { filterOutputTokenContinuationEntries } from "./turn-output-token-continuation.js";
import { prepareReadBudget } from "./turn-read-budget.js";
import { systemReminderAttachmentEntry } from "../../agent/message-history.js";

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
