import { TurnMachineImpl } from "../deps.js";
import { promptInstructionMatchesModel, samePromptModel } from "@lcode/shared";
import type { AgentRuntimeInternal } from "../internal.js";
import { buildRuntimeProviderRequestMessages } from "../helpers/index.js";
import {
  filterTurnRecallOverlayEntries,
  isAutomationMutationRestrictedTurn,
  type RegularTurnLoopState,
} from "./turn-loop-state.js";
import {
  appendTurnRequestEntries,
  commitTurnRequestEntries,
  filterOutputTokenContinuationEntries,
} from "./turn-output-token-continuation.js";
import { prepareReadBudget } from "./turn-read-budget.js";
import { projectTaskGuidance } from "./turn-task-guidance.js";
import { nativeModelScope } from "./compact-native-context.js";
import {
  isRuntimeAttachmentEntry,
  systemReminderAttachmentEntry,
} from "../../agent/message-history.js";
import {
  collectLiveDeliveredDirectoryInstructions,
  recordDeliveredDirectoryInstructions,
} from "./turn-directory-instructions-delivered.js";
import { hasLatestOverlayContent } from "./turn-live-overlay-cache.js";
import { buildRoleTeamRosterOverlay } from "../../subagent/role-roster-overlay.js";

const ZERO_TOOL_TURN_REMINDER = [
  "All tools are disabled in this turn. You cannot run tools, scripts, MCP calls, subagents or desktop actions.",
  "Do not emit tool calls, raw markup (<｜DSML｜...>, <|DSML|...>, <function_calls>, <invoke>, <tool_call>) or scripts such as mcp__node_repl__js or setupComputerUseRuntime.",
  "Reply briefly in the user's language (default Simplified Chinese) using only context, screenshots and results already available. If a new check or action is needed, explain in one sentence that tools are unavailable and ask for an explicit instruction.",
].join("\n");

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
    runtime.logger?.warn("Unable to read the current project prompt policy", {
      event: "runtime.turn.project_prompt_policy_read_failed",
      module: "core.runtime",
      sessionId: runtime.sessionId,
    });
  }
}

/**
 * 每轮首步热读磁盘最新角色列表、自动分工开关与模型覆写，确保设置页新建/导入角色或切换
 * 「自动分工」后无需重启 CLI 即可在下一轮主会话及后续工作流 Actor 生效。
 */
export async function refreshLiveRoleRoster(
  runtime: AgentRuntimeInternal,
  state: RegularTurnLoopState,
): Promise<void> {
  if (state.modelStepCount > 0) return;
  const reader = runtime.config.subagents?.readLiveRoleRoster;
  const taskType = runtime.config.taskType;
  if (
    !reader ||
    (taskType && taskType !== "interactive" && taskType !== "fork") ||
    isAutomationMutationRestrictedTurn(state)
  ) {
    return;
  }
  try {
    const live = await reader();
    runtime.config.subagents = {
      ...runtime.config.subagents,
      profiles: live.profiles,
      modelPlanPolicy: live.modelPlanPolicy,
      teamRestricted: live.teamRestricted,
      autoRoleDelegation: live.autoRoleDelegation,
      ...(live.builtInModelSelectionOverrides
        ? { builtInModelSelectionOverrides: live.builtInModelSelectionOverrides }
        : {}),
      ...(live.workflowRoleModelSelectionOverrides
        ? { workflowRoleModelSelectionOverrides: live.workflowRoleModelSelectionOverrides }
        : {}),
    };
  } catch {
    runtime.logger?.warn("Unable to refresh live role team roster", {
      event: "runtime.turn.role_team_roster_refresh_failed",
      module: "core.runtime",
      sessionId: runtime.sessionId,
    });
  }
}

function findLatestRoleTeamRosterBody(
  entries: readonly import("../../agent/message-history.js").RuntimeMessageEntry[],
): string | null {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (entry && isRuntimeAttachmentEntry(entry) && entry.metadata.source === "role_team_roster") {
      return entry.content;
    }
  }
  return null;
}

export function beginTurnModelRequest(
  runtime: AgentRuntimeInternal,
  state: RegularTurnLoopState,
  archiveReadAvailable?: boolean,
  tools: readonly { name: string }[] = [],
) {
  // 根因：此前每次模型请求都把全量 project_directory_rules 临时追加到数组末尾，导致 Step 0→1
  // 改写首轮系统块破坏缓存前缀，且后续每步工具循环都在 cacheControl 之后重复冷预填充相同规则正文。
  // 修复依据：改为 turn-local overlay 写入 state.turnRequestState.entries 原地锁定（由
  // filterTurnRecallOverlayEntries/withTurnRecallOverlaysDetached 排除持久化和压缩并在全量压缩后恢复）；
  // 后续步骤仅在加载到未交付的新目录规则/目标扩展/事实时增量追加。
  const liveDeliveredDirectoryRules = collectLiveDeliveredDirectoryInstructions(
    state.turnRequestState.entries,
  );
  const directoryRules = runtime.turnDirectoryInstructions?.publish(liveDeliveredDirectoryRules);
  const hasDirectoryRulesOverlay = state.turnRequestState.entries.some(
    (entry) =>
      isRuntimeAttachmentEntry(entry) && entry.metadata.source === "project_directory_rules",
  );
  const directoryRuleAttachmentBody = hasDirectoryRulesOverlay
    ? directoryRules?.deltaBody
    : directoryRules?.body;
  if (directoryRuleAttachmentBody) {
    const directoryRulesEntry = systemReminderAttachmentEntry(
      "project_directory_rules",
      directoryRuleAttachmentBody,
    );
    const deliveredDelta = hasDirectoryRulesOverlay
      ? directoryRules?.deltaDelivered
      : directoryRules?.fullDelivered;
    if (deliveredDelta) {
      recordDeliveredDirectoryInstructions(directoryRulesEntry, deliveredDelta);
    }
    appendTurnRequestEntries(state.turnRequestState, [directoryRulesEntry]);
  }
  const taskType = runtime.config.taskType;
  const allowsRoleRosterOverlay =
    tools.length > 0 &&
    (!taskType || taskType === "interactive" || taskType === "fork") &&
    !isAutomationMutationRestrictedTurn(state) &&
    runtime.config.subagents?.enabled !== false;
  if (allowsRoleRosterOverlay && !state.roleTeamRosterInjected) {
    state.roleTeamRosterInjected = true;
    // 根因：role_team_roster 此前作为 turn-local overlay 每轮重插且下一轮被剥离，导致每轮 Turn N→N+1
    // 都会移动/改写前序消息并使整段对话历史 KV-Cache 失效。
    // 修复依据：改为与 runtime_mode 一致的 canonical append-only 指纹增量写入——仅在首次、正文变化或
    // 全量压缩清空旧条目后追加一次，后续相同轮次零写入、完整保留跨轮 KV-Cache 前缀。
    const latestRoleRosterBody = findLatestRoleTeamRosterBody(state.turnRequestState.entries);
    const nextRoleRosterBody = buildRoleTeamRosterOverlay({
      profiles: runtime.config.subagents?.profiles ?? [],
      autoRoleDelegation: runtime.config.subagents?.autoRoleDelegation !== false,
    });
    if (nextRoleRosterBody !== latestRoleRosterBody) {
      commitTurnRequestEntries(runtime, state.turnRequestState, [
        systemReminderAttachmentEntry("role_team_roster", nextRoleRosterBody),
      ]);
    }
  }
  const readReview = prepareReadBudget(
    state.turnRequestState.entries,
    state.readReviewNoticeIssued,
  );
  state.readBudget = readReview.budget;
  state.readReviewNoticeIssued = readReview.noticeIssued;
  const investigationNotice = state.fileInvestigation?.pending;
  if (state.fileInvestigation) state.fileInvestigation.pending = undefined;
  const notice = investigationNotice ?? readReview.notice;
  // 根因：此前 read_budget_review 仅临时追加到单次请求尾部，当步抢占动态 cacheControl
  // 断点后在下一步消失并被新的 assistant 覆盖，导致前缀缓存从该位置断裂。
  // 修复依据：改为 turn-local overlay 原地写入 state.turnRequestState.entries（由
  // filterTurnRecallOverlayEntries 排除持久化、accepted history 与压缩摘要；
  // 全量压缩替换其锚点时自动释放），确保同轮后续步骤前缀与缓存断点连续稳定。
  if (
    notice &&
    !hasLatestOverlayContent(state.turnRequestState.entries, "read_budget_review", notice)
  ) {
    appendTurnRequestEntries(state.turnRequestState, [
      systemReminderAttachmentEntry("read_budget_review", notice),
    ]);
  }
  // 仅移除工具定义时，历史技能和调用示例仍可能诱导模型直接输出工具标记。
  // 按最终投影的工具表追加本轮约束；保持原前缀，纠偏重答不重复插入。
  if (
    tools.length === 0 &&
    !state.orchestration &&
    !state.maxTurnsWrapUpActive &&
    !hasLatestOverlayContent(
      state.turnRequestState.entries,
      "zero_tool_turn",
      ZERO_TOOL_TURN_REMINDER,
    )
  ) {
    appendTurnRequestEntries(state.turnRequestState, [
      systemReminderAttachmentEntry("zero_tool_turn", ZERO_TOOL_TURN_REMINDER),
    ]);
  }
  const originalEntries = state.turnRequestState.entries;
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
  const promptInstruction = runtime.config.forkedParentContext
    ? (runtime.config.forkedParentContext.promptInstruction ?? null)
    : candidate && !promptInstructionMatchesModel(candidate, state.model)
      ? null
      : candidate;
  if (!runtime.config.forkedParentContext && runtime.config.taskType !== "subagent_child") {
    const scopeKey = nativeModelScope(state.model);
    runtime.latestMainRequestTools = {
      modelKey: scopeKey,
      tools:
        runtime.latestMainRequestTools?.modelKey === scopeKey
          ? runtime.latestMainRequestTools.tools
          : [],
      promptInstruction: promptInstruction ?? null,
    };
  }
  let requestEntries =
    promptInstruction || state.orchestration
      ? originalEntries
      : projectTaskGuidance(runtime, state, tools);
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
  if (state.orchestration)
    requestEntries = [
      ...requestEntries,
      systemReminderAttachmentEntry(
        "prompt_attachment",
        state.orchestration.instruction(runtime.modelCatalogPort),
      ),
    ];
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
    // 复核提示作为 turn-local overlay 经过原模型能力/消息顺序投影，不写 accepted history 或持久化请求。
    messages: providerProjection.messages,
    recordedMessages: recordableProjection.messages,
    requestEntries,
    promptInstruction,
    directoryRules,
    sourceEntries: providerProjection.sourceEntries,
    archiveUsageSignature: providerProjection.archiveUsageSignature,
  };
}
