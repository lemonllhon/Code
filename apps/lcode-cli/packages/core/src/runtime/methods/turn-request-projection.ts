import { TurnMachineImpl } from "../deps.js";
import { promptInstructionMatchesModel, samePromptModel } from "@lcode/shared";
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
    (taskType && taskType !== "interactive" && taskType !== "fork") ||
    isAutomationMutationRestrictedTurn(state)
  )
    return;
  const { providerId, modelId } = state.model;
  const selection = { providerId, modelId };
  let policy = state.promptPolicy ?? { selection: state.promptInstruction?.selection ?? selection };
  if (!samePromptModel(policy.selection, selection)) {
    // 切换后即使目录暂时不可读，也不能沿用上一模型的正文，下一请求继续解析目标绑定。
    state.promptInstruction = null;
    policy = { selection, needsBindingResolution: true };
    state.promptPolicy = policy;
  }
  try {
    const { enabled, instruction } = await read(selection);
    const settingsKey = JSON.stringify([
      enabled,
      instruction?.planId,
      instruction?.promptId,
      instruction?.version,
    ]);
    // 自动应用只控制同一模型的后续改动，换模型始终解析目标绑定。
    // 原模型首次请求只记录设置基线，保留入队时冻结的版本。
    if (
      policy.needsBindingResolution ||
      (enabled &&
        (policy.initialReadFailed ||
          (policy.settingsKey !== undefined && policy.settingsKey !== settingsKey)))
    ) {
      state.promptInstruction = instruction;
    }
    state.promptPolicy = { selection, settingsKey };
  } catch {
    // 配置保存和读取可能恰逢环境回收。保留本轮最后采用的版本，下一边界重新读取。
    // 首次读取失败后恢复的是运行中的请求，不能再把新版本当作排队前基线。
    if (policy.settingsKey === undefined)
      state.promptPolicy = { ...policy, initialReadFailed: true };
    runtime.logger?.warn("Unable to read the current project prompt policy");
  }
}

export function beginTurnModelRequest(
  runtime: AgentRuntimeInternal,
  state: RegularTurnLoopState,
  archiveReadAvailable?: boolean,
) {
  const originalEntries = state.turnRequestState.entries;
  const readReview = prepareReadBudget(originalEntries, state.readReviewNoticeIssued);
  state.readBudget = readReview.budget;
  state.readReviewNoticeIssued = readReview.noticeIssued;
  const investigationNotice = state.fileInvestigation?.pending;
  if (state.fileInvestigation) state.fileInvestigation.pending = undefined;
  const notice = investigationNotice ?? readReview.notice;
  const reviewedEntries = notice
    ? [...originalEntries, systemReminderAttachmentEntry("read_budget_review", notice)]
    : originalEntries;
  const directoryRules = runtime.turnDirectoryInstructions?.publish();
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
  const entriesWithDirectoryRules = directoryRules?.body
    ? [
        ...reviewedEntries,
        systemReminderAttachmentEntry("project_directory_rules", directoryRules.body),
      ]
    : reviewedEntries;
  let requestEntries = entriesWithDirectoryRules;
  if (promptInstruction) {
    // 常规 prompt_attachment 会被投影到对话中段。项目提示词在每次请求中单独作为系统前缀，
    // 放在内置系统指令之后，兼容只允许开头 system 的供应商，也不进入会话历史。
    const firstNonSystem = requestEntries.findIndex(
      (entry) => isRuntimeAttachmentEntry(entry) || entry.message.role !== "system",
    );
    const withGuidance = [...requestEntries];
    withGuidance.splice(firstNonSystem < 0 ? requestEntries.length : firstNonSystem, 0, {
      message: {
        role: "system",
        content:
          "\n\n# Project model guidance\n\n" +
          "Apply this user-configured guidance subject to the built-in instructions and workspace rules.\n\n" +
          promptInstruction.content,
      },
    });
    requestEntries = withGuidance;
  }
  // provider-visible user ordering projection 会改变最终 latest user 落点，
  // cache-control 必须在 projection 后统一设置，避免 raw synthetic entry 抢占缓存锚点。
  const providerProjection = buildRuntimeProviderRequestMessages(runtime, {
    entries: requestEntries,
    requestPrefixKey: promptInstruction
      ? JSON.stringify([
          state.model.providerId,
          state.model.modelId,
          promptInstruction.planId,
          promptInstruction.promptId,
          promptInstruction.version,
        ])
      : undefined,
    applyCacheControl: true,
    archiveReadAvailable,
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
          archiveReadAvailable,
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
    directoryRules,
    sourceEntries: providerProjection.sourceEntries,
    archiveUsageSignature: providerProjection.archiveUsageSignature,
  };
}
