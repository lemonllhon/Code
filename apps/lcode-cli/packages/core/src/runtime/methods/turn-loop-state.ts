import type { LCodeMemoryCommand } from "@lcode/shared";
import type {
  MemoryEffectTurn,
  ModelRequestDependencies,
  ModelSelection,
  SubagentRunOptions,
} from "@lcode/contracts";
import type { RuntimeMessageEntry } from "../../agent/message-history.js";
import type {
  CompactPhase,
  CompactReason,
  MessageId,
  Model,
  ModelStreamRecoveryStatus,
  OutputStylePromptConfig,
  SessionEvent,
  TraceContext,
  TraceId,
  TurnId,
  TurnMachineImpl,
} from "../deps.js";
import type { ActiveTurnSteeringState, DrainedPendingInputDiagnostics } from "../types.js";

export type PendingStreamRecoveryRequest = ModelStreamRecoveryStatus;

export const RAPID_REFILL_TOOL_TURN_THRESHOLD = 3;
export const MAX_CONSECUTIVE_RAPID_REFILLS = 3;
export const AUTOMATION_MUTATION_TOOL_NAMES = ["CronCreate", "CronUpdate"] as const;
const AUTOMATION_QUERY_ID_PREFIX = "automation-";
// 闲时派发 init 段 traceId 无固定前缀，只有 resume 段是 `${offPeakTaskId}:resume:*`

export interface CompactLoopTracking {
  consecutiveRapidRefills: number;
  toolTurnsSinceCompact: number;
}

export interface RapidRefillDecision {
  consecutiveRapidRefills: number;
  shouldBlock: boolean;
  toolTurnsSinceCompact: number;
}

export type CompactAttemptOutcome = "skipped" | "compacted" | "failed";

export type AutoCompactOutcome = CompactAttemptOutcome | "rapid_refill_blocked";

export interface AutoCompactLoopContext {
  archiveReadAvailable?: boolean;
  /** 本次压缩是否由硬容量压力触发（由 autoCompactIfNeeded 回写，软工作预算不得累加熔断计数）。 */
  lastCompactWasCapacityPressure?: boolean;
  maxRetainedHistoricalMedia?: number;
  requestTools?: import("../deps.js").ModelToolContract[];
  compactReason: CompactReason;
  modelStepIndex: number;
  phase: CompactPhase;
  rapidRefill: RapidRefillDecision;
  model: Model;
  turnRequestState: TurnRequestState;
}

export interface ReactiveCompactLoopContext {
  archiveReadAvailable?: boolean;
  activeEntries?: readonly RuntimeMessageEntry[];
  maxRetainedHistoricalMedia?: number;
  modelStepIndex: number;
  model: Model;
  rapidRefillCount: number;
  turnRequestState: TurnRequestState;
}

export interface TurnRequestState {
  /** 捕获的写入资格；Runtime 是代次唯一所有者，rewind 后旧轮不得回写新历史。 */
  readonly branchGeneration: number;
  entries: readonly RuntimeMessageEntry[];
  /** 仅跨轮 KV-Cache 锚点保活带入的历史 overlay 引用；全量 compact 替换其锚点时自动丢弃，不追到新摘要尾部。 */
  carriedOverlayEntries?: ReadonlySet<RuntimeMessageEntry>;
  outputTokenContinuationCount: number;
  /** 连续空回复共用计数，只有思考时最多续写一次，结束原因变化不能增加次数。 */
  incompleteEmptyContinuationCount?: number;
  reasoningOnlyContinuationUsed?: true;
}

export interface RegularTurnLoopState {
  foregroundExecutionId?: string;
  promptInstruction?: import("@lcode/shared").PromptRunInstruction | null;
  promptPolicy?: {
    selection: Pick<ModelSelection, "providerId" | "modelId">;
    settingsKey?: string;
    needsBindingResolution?: true;
    initialReadFailed?: true;
  };
  /** 每轮最多一次用户媒体恢复问题；明确应答后才改变当前 Model 投影。 */
  mediaInputRecoveryAttempted?: boolean;
  /** 供应商媒体超限/413 触发的被动历史媒体降载重试计数（最多 2 次：减半 → 0）。 */
  reactiveMediaOffloadRetryCount?: number;
  /** ModelContextExceeded 触发的压缩前历史媒体清零降载重试标记（每轮最多 1 次）。 */
  reactiveContextMediaOffloadAttempted?: boolean;
  maxRetainedHistoricalMedia?: number;
  readBudget?: { readCharacters: number };
  readReviewNoticeIssued?: boolean;
  /** 只记录本轮最近一次清单后的工作量与进度，不持有清单正文或工具输出。 */
  todoReview?: {
    progress?: string;
    afterWork: boolean;
    batches: number;
    steps: number;
    checkpoint: "available" | "active" | "resume" | "used";
    checkpointInput?: MessageId;
  };
  checklistProgressRechecked?: boolean;
  fileInvestigation?: import("./turn-file-investigation.js").FileInvestigation;
  capabilityExposure?: import("../../tool/capability-exposure.js").CapabilityExposure;
  capabilityRequest?: import("../../tool/capability-exposure.js").CapabilityRequestSnapshot;
  capabilityExposureExcluded?: boolean;
  activeTurn?: ActiveTurnSteeringState;
  /** Host admission 显式传入的本轮 automation 身份；不能从持久 task metadata 推断。 */
  automationId?: string;
  /** CronCreate 命中全局上限后，本用户 turn 永久切为纯文本回复，禁止模型自行恢复。 */
  automationCreateLimitReached?: boolean;
  /** 剩余 1 个工具步时发出一次性软预警，避免长审查任务在最后一步才突然撞墙。 */
  maxTurnsSoftWarningNotified?: boolean;
  /** 子智能体命中 config.maxTurns 最后一轮预算时切为纯文本收口，禁止继续调用工具。 */
  maxTurnsWrapUpActive?: boolean;
  /** 避免同一次收口重复追加 turn_budget_wrapup 提示。 */
  maxTurnsWrapUpNotified?: boolean;
  /** 若收口步模型无视 toolChoice="none" 仍返回 0 字幻觉调用，启用单次无工具纯文本抢救。 */
  maxTurnsWrapUpRescueActive?: boolean;
  maxTurnsWrapUpRescueAttempted?: boolean;
  anomalyWarningsInjected: number;
  /** 本轮是否已消费来源为 subagent 的后台结果通知。 */
  backgroundSubagentResultConsumed: boolean;
  /** 本轮是否已消费来源为 workflow（dynamic-workflow run）的后台通知。 */
  workflowResultConsumed: boolean;
  compactTracking?: CompactLoopTracking;
  memoryCommand?: LCodeMemoryCommand & { alternateMemoryRoot?: string | null };
  currentUserMessageId: MessageId;
  drainedSteerForNextRequest?: DrainedPendingInputDiagnostics;
  events: SessionEvent[];
  /** 当前逻辑执行已访问的完整 ModelSelection；限制自动故障循环，不限制用户主动选择。 */
  executionFailoverVisitedModels: Set<string>;
  executionFailoverTransitionCount: number;
  /** 自动故障交接单独计数，手动改选不消耗或清零此预算。 */
  executionFailoverAutomaticTransitionCount?: number;
  /** 工具执行结果不确定时，只封锁对应 source command + target 身份。 */
  executionFailoverUnsafePolicies: Set<string>;
  input: string;
  imageGeneration?: { prompt: string; model: Model };
  /** 当前真实用户 query 的 Project Memory recall 最多尝试一次。 */
  memoryRecallAttempted: boolean;
  /** 本轮命中的脱敏记忆召回元信息（仅用于 V4 状态面板投影与冷恢复）。 */
  memoryRecallItems?: import("@lcode/shared/lcode-protocol-v4").MemoryRecallItem[];
  memoryRecallItemsPublished?: boolean;
  /** 仅本轮已采用的召回项计数。候选面板还会包含已屏蔽项，不能替代实际命中数。 */
  memoryRecallMatchCount?: number;
  historyRecallMatchCount?: number;
  /** 最近一批已完成的编辑对比，以及本轮完整读取的少量路径。仅驻留在本轮内存中。 */
  waitEditDiagnostics?: { comparedEdits: number; newDiagnostics: number };
  waitReadPaths?: string[];
  /** 本轮是否已注入 turn-local 角色协作清单 overlay，保证轮内多步工具循环前缀稳定。 */
  roleTeamRosterInjected?: boolean;
  taskGuidance?: { anchor: RuntimeMessageEntry; entry: RuntimeMessageEntry; skillVisible: boolean };
  /** Frozen actual attachment refs, never memory text or query. */
  memoryEffectInjection?: MemoryEffectTurn["entries"];
  memoryEffectScope?: { rootDir: string; workspaceKey: string };
  sessionHistoryRecallAttempted: boolean; // 当前真实用户 query 最多尝试一次历史召回。
  /** 两条 recall pipeline 共享的真实用户 query；内部 continuation 不设置。 */
  turnRecallQuery?: string;
  manualSkillReferences?: readonly import("../../tool/manual-skill-policy.js").ManualSkillReference[];
  modelResponse: string;
  /** 只保留当前回答已提交的截断片段，工具前的旁白不属于最终交付。 */
  continuedAnswerParts?: string[];
  /** 本轮固定使用的可调用模型；配置变化只影响以后创建的 Loop。 */
  model: Model;
  /** 本 execution 创建时绑定的请求依赖；failover 预检只透传，真正请求前才解析。 */
  modelRequestDependencies?: ModelRequestDependencies;
  /** retry-yield 决策后 latest target 无法接管时，旧 selection 的一次性 Adapter 重试续点。 */
  pendingModelRetryContinuation?: {
    consumedRetryAttempts: number;
    requestIdentity: string;
    selectionIdentity: string;
  };
  /** execution 表示当前 Active Model 不能被同 loop 的 guide 改写。 */
  modelSelectionScope?: "execution";
  /** Core Server 的前台 child Selection override；优先于 profile 与父模型继承。 */
  subagentModelOverride?: SubagentRunOptions["modelOverride"];
  orchestration?: import("../../tool/orchestration.js").OrchestrationController;
  /** 紧邻上一已完成工具批次的耗时（毫秒）；仅由下一模型步一次性消费并清空。 */
  lastToolBatchDurationMs?: number;
  modelStepCount: number;
  /** 仅计入真实预算消耗的模型步（排除溢出压缩重试、故障切换丢弃、流恢复与截断/空响应续跑）。 */
  budgetedModelStepCount?: number;
  /** Diagnostic ordinal only; never used for admission, retries or stopping the turn. */
  contextObservationCount?: number;
  /** 当前 query 已成功写入 provider 可见持久历史的 assistant/compact 产物数量。 */
  historyRoundCount: number;
  reactiveCompactAttemptedInCurrentModelStep: boolean;
  repeatedToolCallSignature?: string;
  repeatedToolCallStreakCount: number;
  pendingStreamRecoveryRequest?: PendingStreamRecoveryRequest;
  stopHookContinuationCount: number;
  /** 最终成功 product turn 的 raw transcript 起点；只有确认不再 continue 时才赋值。 */
  stableProductStartMessageId?: MessageId;
  /** 最终成功 assistant boundary；与 stableProductStartMessageId 成对出现。 */
  stableBoundaryAssistantMessageId?: MessageId;
  streamRecoveryRetryCount: number;
  tokenCount: number;
  toolCallCount: number;
  /** 当前 Turn 的 provider-local history；Turn 结束后直接释放。 */
  turnRequestState: TurnRequestState;
  /** 当前 turn 不向 provider 暴露的工具名；registry 仍保留，供执行边界做纵深校验。 */
  toolDisallowlist?: readonly string[];
  traceId: TraceId;
  turnAbortSignal: AbortSignal;
  turnId: TurnId;
  turnMachine: TurnMachineImpl;
  /** 当前 Turn 捕获的 provider-visible output style；不表示显式 subagent model override。 */
  turnOutputStyle?: OutputStylePromptConfig;
  gitTurnShadowSession?: import("../helpers/index.js").GitTurnShadowSession;
  turnTraceContext: TraceContext;
  userMessageId: MessageId;
}

export function resolveTurnRecallQuery(
  displayInput: string,
  options?: {
    automationId?: string;
    inputSource?: string;
    inputVisibility?: string;
    skipInputRecord?: boolean;
  },
): string | undefined {
  if (
    options?.inputVisibility === "model-only" ||
    options?.skipInputRecord === true ||
    options?.inputSource !== undefined ||
    options?.automationId !== undefined
  ) {
    return undefined;
  }
  const query = displayInput.trim();
  return query.length > 0 ? query : undefined;
}

export function filterTurnRecallOverlayEntries(
  entries: readonly RuntimeMessageEntry[],
): readonly RuntimeMessageEntry[] {
  const containsRecall = entries.some(isTurnRecallOverlayEntry);
  return containsRecall ? entries.filter((entry) => !isTurnRecallOverlayEntry(entry)) : entries;
}

export async function withTurnRecallOverlaysDetached<TResult>(
  state: TurnRequestState,
  operation: () => Promise<TResult>,
): Promise<TResult> {
  const originalEntries = state.entries;
  const overlayAttachments: Array<{
    anchor: RuntimeMessageEntry | undefined;
    entry: RuntimeMessageEntry;
  }> = [];
  let lastNonOverlay: RuntimeMessageEntry | undefined;
  for (const entry of originalEntries) {
    if (isTurnRecallOverlayEntry(entry)) {
      overlayAttachments.push({ anchor: lastNonOverlay, entry });
    } else {
      lastNonOverlay = entry;
    }
  }
  if (overlayAttachments.length === 0) return await operation();

  // Recall 只属于 live provider request；compact summary/canonical replacement 不能把它固化。
  const detachedEntries = filterTurnRecallOverlayEntries(originalEntries);
  state.entries = detachedEntries;
  try {
    return await operation();
  } finally {
    // 根因：此前无论 compact 是否实际发生，finally 都无条件把 recall overlay 追到 entries 尾部，
    // 导致每轮工具步骤都把 memory_recall / session_recall 从原位抽离并搬到尾部，破坏 Step 0→1
    // 前缀缓存并让数千 token 的召回内容永远落在 cacheControl 之后、每步重复冷预填充。
    // 修复依据：未修改 entries 时原样恢复原数组；仅改写早期消息（如 microcompact）且原锚点仍存在时
    // 按原锚点复原；仅当全量 compact 替换了原锚点时才重新追加到新历史尾部。
    const unchanged =
      state.entries.length === detachedEntries.length &&
      state.entries.every((entry, index) => entry === detachedEntries[index]);
    if (unchanged) {
      state.entries = originalEntries;
    } else {
      const cleaned = filterTurnRecallOverlayEntries(state.entries);
      const insertedAfterAnchor = new Map<RuntimeMessageEntry, RuntimeMessageEntry[]>();
      const trailing: RuntimeMessageEntry[] = [];
      const cleanedSet = new Set(cleaned);
      for (const { anchor, entry } of overlayAttachments) {
        if (anchor && cleanedSet.has(anchor)) {
          const list = insertedAfterAnchor.get(anchor) ?? [];
          list.push(entry);
          insertedAfterAnchor.set(anchor, list);
        } else if (
          !state.carriedOverlayEntries?.has(entry) &&
          (entry.kind !== "attachment" ||
            (entry.metadata.source !== "read_budget_review" &&
              entry.metadata.source !== "todo_review"))
        ) {
          // 跨轮携带的历史 overlay 与读取、待办复核提示仅依附其原锚点；
          // 全量 compact 替换原锚点后自动释放，避免陈旧历史召回或旧规则碎片被搬运到新摘要尾部。
          trailing.push(entry);
        }
      }
      const restored: RuntimeMessageEntry[] = [];
      for (const entry of cleaned) {
        restored.push(entry);
        const attached = insertedAfterAnchor.get(entry);
        if (attached) restored.push(...attached);
      }
      restored.push(...trailing);
      state.entries = restored;
    }
  }
}

export function isTurnRecallOverlayEntry(entry: RuntimeMessageEntry): boolean {
  return (
    entry.kind === "attachment" &&
    (entry.metadata.source === "memory_recall" ||
      entry.metadata.source === "session_recall" ||
      entry.metadata.source === "git_context" ||
      entry.metadata.source === "project_directory_rules" ||
      entry.metadata.source === "turn_budget_wrapup" ||
      entry.metadata.source === "todo_review" ||
      entry.metadata.source === "read_budget_review")
  );
}

export function isAutomationMutationRestrictedTurn(state: RegularTurnLoopState): boolean {
  if (state.automationId?.trim()) return true;
  if (state.turnTraceContext?.queryId?.trim().startsWith(AUTOMATION_QUERY_ID_PREFIX)) return true;

  const disallowedTools = new Set(state.toolDisallowlist ?? []);
  // active/busy automation 输入会把 turn-scoped denylist 合并进当前 loop；即使原始
  // automationId 不再是 loop 首输入，也必须把同一事实继续传到 handler 执行边界。
  return AUTOMATION_MUTATION_TOOL_NAMES.every((toolName) => disallowedTools.has(toolName));
}

export function buildTurnDisallowedTools(state: RegularTurnLoopState): Set<string> | null {
  const tools = new Set(state.toolDisallowlist ?? []);
  if (isAutomationMutationRestrictedTurn(state)) {
    // 旧策略隐藏所有写工具，导致任务完成后无法删除自身。只隐藏创建/修改，
    // 删除在 handler 用本轮可信 automationId 做精确校验；不能推断或放宽目标。
    for (const toolName of AUTOMATION_MUTATION_TOOL_NAMES) tools.add(toolName);
    tools.add("ManagePromptConfig");
  }
  return tools.size > 0 ? tools : null;
}

export function evaluateRapidRefill(
  tracking: CompactLoopTracking | undefined,
): RapidRefillDecision {
  const toolTurnsSinceCompact = tracking?.toolTurnsSinceCompact ?? 0;
  const consecutiveRapidRefills =
    tracking && toolTurnsSinceCompact < RAPID_REFILL_TOOL_TURN_THRESHOLD
      ? tracking.consecutiveRapidRefills + 1
      : 0;

  return {
    consecutiveRapidRefills,
    shouldBlock: consecutiveRapidRefills >= MAX_CONSECUTIVE_RAPID_REFILLS,
    toolTurnsSinceCompact,
  };
}

export function recordCompactSuccess(
  state: RegularTurnLoopState,
  decision: RapidRefillDecision,
): void {
  state.compactTracking = {
    consecutiveRapidRefills: decision.consecutiveRapidRefills,
    toolTurnsSinceCompact: 0,
  };
}

export function recordCompletedToolBatch(state: RegularTurnLoopState, durationMs?: number): void {
  // 旧 guard 活在整个用户 turn，完整工具批次结束后仍保持 used，导致后续真实 overflow 无法再次 reactive compact。
  state.reactiveCompactAttemptedInCurrentModelStep = false;
  state.lastToolBatchDurationMs =
    typeof durationMs === "number" && Number.isFinite(durationMs) && durationMs >= 0
      ? durationMs
      : undefined;
  if (state.compactTracking) {
    state.compactTracking.toolTurnsSinceCompact += 1;
  }
}

export function recordModelHistoryRound(state: RegularTurnLoopState): void {
  // toolCallCount 会把并行工具按数量展开，无法表达模型真正写入历史的轮次。
  // 调用点沿用既有 modelStepCount 的提交边界，额外累计历史轮次而不改变 loop 控制语义。
  state.historyRoundCount += 1;
}

export function recordCompactHistoryRound(state: RegularTurnLoopState): void {
  // compact summary 是独立的 provider 可见持久历史，但不是普通模型步骤，单独累计一次。
  state.historyRoundCount += 1;
}
