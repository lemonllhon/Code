// v4 行渲染上下文（ai-elements / ToolCallBlocks 回接所需的宿主注入面）。
// 注入模式对齐 PermissionDialog（store 耦合剥离）：展示组件不自取 store，
// theme / codePreviewSettings 在宿主（SessionPane）处取，向下走稳定 props。
import type { ReactNode } from "react";
import type { TurnOrchestrationProgress } from "./orchestrationProgressModel.js";
import type { ConversationWorkMoment } from "./conversationWorkMoments.js";
import type { PromptRequestRecord } from "@lcode/shared";
import type { CodePreviewSettings } from "@/features/preview/model/codePreviewSettings.js";
import type { CodeViewerSource } from "@/features/preview/model/codeViewer.js";
import type { AssistantPreviewCardsAutoOpenRequest } from "@/features/conversation/model/assistantPreviewCards.js";
import type { OpenAutomationsMain } from "@/features/sidebar/model/taskNavigationHistory.js";
import type { MessageFileLinkTarget } from "@/features/conversation/markdown-elements/message.js";
import type { WorkflowCausalityGraphData } from "@/features/workflow/graph/types.js";
import type { WorkflowRunSettingsChange } from "@/features/workflow/timeline/workflowRunSettings.js";
import type { WorkflowTimelineDisplay } from "@/features/workflow/timeline/timeline-activity.js";
import type {
  WorkflowDraftPosition,
  WorkflowRunCardSummary,
} from "@/features/tool-calls/core/shared.js";
import type { Theme } from "@/styles/useTheme.js";
import type { ModelSelectionView } from "@lcode/services";
import type {
  ConversationAttachmentReadParams,
  ConversationTransport,
} from "@/features/conversation/transport/transport.js";
import type {
  OpenPlanDetailSideTabRequest,
  OpenWorkflowActorSessionSideTabRequest,
  OpenWorkflowArtifactSideTabRequest,
  OpenWorkflowRunSideTabRequest,
  OpenWorkflowWorkspaceSideTabRequest,
  OpenSubagentSideTabRequest,
} from "@/features/app-shell/model/workspaceSidePane.js";
import type {
  CommandAck,
  CommandPayloadMap,
  ConversationRow,
  TaskOrchestration,
  ConversationRowTarget,
  SessionActivitySummary,
  TurnHeaderRow,
  UserInputRow,
  V4ConversationFileChangesResult,
  V4ConversationFileRewindPreviewResult,
} from "@lcode/shared/lcode-protocol-v4";

export type ConversationFileChangesState = Exclude<
  NonNullable<TurnHeaderRow["fileChanges"]>["state"],
  undefined
>;

export interface ConversationRowRenderContext {
  /** 时间线在实时尾部与虚拟历史间移动轮次时保留用户选中的工作段。 */
  workMoment?: {
    selected: { segmentKey: string; moment: ConversationWorkMoment } | null;
    select: (segmentKey: string, moment: ConversationWorkMoment | null) => void;
  };
  onReviewTurn?: (header: TurnHeaderRow) => void;
  /** 只读的会话准备详情；Timeline 只挂在历史起点的首条真实输入之后。 */
  afterUserInput?: { rowId: number; content: ReactNode };
  /** 仅用可明确归属的最新请求确认消息的提示词版本。 */
  promptRun?: { rowId: number; latestRequest: PromptRequestRecord };
  logEpoch?: string;
  workspacePath: string;
  /** 当前 workspace Host 的用户 Home，用于解析 Assistant 输出中的 ~/ 路径。 */
  workspaceHomePath?: string;
  workspaceIdentity?: string;
  workspaceRemoteSessionId?: string;
  /** SessionPane 从目标 Host 读取的同一份模型选择 View。 */
  modelSelectionView?: ModelSelectionView | null;
  expectingOrchestrationProposal?: boolean;
  turnOrchestrationProgress?: TurnOrchestrationProgress;
  onImportAssignments?: (plan: TaskOrchestration, replace?: boolean) => boolean;
  onExecuteAssignments?: (plan: TaskOrchestration) => Promise<boolean>;
  onControlAssignment?: (
    command: CommandPayloadMap["controlOrchestratedSubagent"],
  ) => Promise<boolean>;
  theme: Theme;
  /** 需保持引用稳定（MessageResponse/ToolCallBlock 的 memo 依赖）。 */
  codePreviewSettings: CodePreviewSettings;
  /** 当前 pane 绑定的父 session；subagent 右侧 tab 用它做父任务分组。 */
  sessionId?: string | null;
  /** 当前下钻树的顶层 session；详情 tab 跨嵌套层级按该 id 分组。 */
  rootSessionId?: string | null;
  /** @deprecated 旧内联下钻标记；新的子会话统一打开侧栏详情。 */
  inSubagentDrilldown?: boolean;
  /** 手机 /remote 紧凑模式：隐藏外部 App 打开下拉，只保留应用内预览。 */
  /** 当前 session 正在 compact 或 goal verify；专用状态 UI 独占进度反馈。 */
  chatLoadingBlockedByActiveWork?: boolean;
  /** 当前 session 正在等待权限确认或 AskUserQuestion 回答，隐藏底部 ChatLoading。 */
  chatLoadingBlockedByInteraction?: boolean;
  /** 协议投影的当前活跃等待阶段（preparing / waitingForModel / compacting），用于折叠态可见反馈。 */
  sessionActivity?: SessionActivitySummary;
  /** 常规设置：是否在对话消息流中渲染 reasoning / thought 行。 */
  messageStreamShowReasoning?: boolean;
  /** 当前 assistant 轮次的第一条 reasoning row；关闭完整思考时仍需展示。 */
  messageStreamFirstReasoningRowId?: number;
  /** 常规设置：是否在对话消息流中渲染 Todo 工具卡片。 */
  messageStreamShowTodos?: boolean;
  /** 常规设置：是否聚合连续的 Explore-compatible 工具。 */
  toolGroupingExploreEnabled?: boolean;
  /** 常规设置：是否聚合连续的非只读 Shell 工具。 */
  toolGroupingTerminalEnabled?: boolean;
  /** 常规设置：是否聚合连续的文件写入工具。 */
  toolGroupingChangesEnabled?: boolean;
  /**
   * Tier 1 fork 跳转：把当前 pane 切到目标会话（forkNotice → 父会话，复用 onSessionCreated
   * 原地切换）。rowId 预留 Tier 2 精确滚动——当前 forkNotice.parentRowId 恒为 0 占位、暂忽略。
   * 需保持引用稳定（rowContext 的 memo 依赖）。
   */
  onNavigateToRow?: (sessionId: string, rowId: number) => void;
  /** Assistant Preview Cards：Website 卡片预览入口，由 app shell 注入 side pane 行为。 */
  onOpenBrowserUrl?: (url: string) => void;
  onOpenAutomationsMain?: OpenAutomationsMain;
  /** Assistant Preview Cards：Markdown/文件卡片预览入口，由 app shell 注入 code viewer 行为。 */
  onOpenCodeViewer?: (source: CodeViewerSource) => void;
  /** Desktop 完成态 PPTX：由 shell 原子创建多个右侧 Preview Tab。 */
  onAutoOpenAssistantPptx?: (request: AssistantPreviewCardsAutoOpenRequest) => void;
  /** 当前 renderer 观察到 running → completedSuccess 后，锁定到具体 turn。 */
  assistantPreviewPptxAutoOpenTarget?: { turnId: string; key: string } | null;
  /** Assistant markdown 本地文件链接入口：由 shell 统一 stat 后分流到预览或文件树。 */
  onOpenFileLink?: (target: MessageFileLinkTarget) => void;
  onOpenSubagentSession?: (request: OpenSubagentSideTabRequest) => void;
  onOpenPlanDetail?: (request: OpenPlanDetailSideTabRequest) => void;
  onOpenWorkflowRun?: (request: OpenWorkflowRunSideTabRequest) => void;
  /**
   * 产物的全尺寸查看 tab 入口。
   *
   * ⚠ 术语：这里的 artifact 是脚本经 `artifact.*` 发布给用户看的产出，不是引擎内部那个
   * 「脚本顶层返回值」的同名词。
   *
   * 与 `onOpenWorkflowRun` 同构：行只发意图（哪个 run 的哪个产物），会话与 workspace 身份
   * 由宿主补齐。**不带版本号**——chip 的语义是「让我看这个产物」，落点恒为最新版。
   */
  onOpenWorkflowArtifact?: (request: OpenWorkflowArtifactSideTabRequest) => void;
  /**
   * 取消一项后台工作（`cancelBackgroundWork{workId}`），由宿主绑定 dispatchCommand + sessionId。
   *
   * 轮尾 run 卡用它做「Stop run」：run 的
   * `runId ≡ workId`，与详情侧板 / 任务列表同一条取消路径。通知行已是终态、不需要
   * 取消入口，所以该能力在 context 上缺席；run 卡是第一个在 running 态就渲染停止按钮的
   * 转写行，故新增此可选字段。宿主（SessionPane）在只读会话下不注入即整卡无取消。
   */
  onCancelBackgroundWork?: (workId: string) => void;
  onStopSubagentAttempt?: import("./SubagentStopButton.js").StopSubagentAttempt;
  /**
   * 工具卡页脚的 Resume：与详情页同一条
   * v4 `resumeWorkflowRun {workId ≡ runId}`。只读会话下宿主不注入。
   */
  onResumeWorkflowRun?: (workId: string, name?: string) => void;
  /**
   * run 卡的「配置」：v4
   * `amendWorkflowRunSettings {workId ≡ runId, ...改过的设置}`，回 ACK 给弹层显示拒绝理由。与 Resume
   * 同两道门（只读、灰度）：缺席即卡上没有 Configure。
   */
  onAmendWorkflowRunSettings?: (
    workId: string,
    change: WorkflowRunSettingsChange,
  ) => Promise<CommandAck>;
  /** 会话当前模型（「配置」弹层首项「会话模型」的名字）；读不到即缺席，首项只写「会话模型」。 */
  workflowSessionModel?: { providerId: string; modelId: string };
  /**
   * 工具卡上的子代理药丸 → 该子代理的 transcript tab：与详情页子代理行同一条打开路径，宿主补齐 workspace 身份。
   */
  onOpenWorkflowActor?: (request: OpenWorkflowActorSessionSideTabRequest) => void;
  /**
   * 工具卡上的脚本药丸 → 该 run 的脚本 transcript tab：
   * 与详情页脊线上的脚本行同一条打开路径，宿主补齐 workspace 身份。
   */
  onOpenWorkflowWorkspace?: (request: OpenWorkflowWorkspaceSideTabRequest) => void;
  /**
   * CreateWorkflow 工具调用 → workflow run 摘要的解析表，由宿主从 `workflowRuns` 投影建立。
   *
   * run 身份必须走投影而不是工具输出：`workflowRunSchema.toolCallId` 就是为这个关联而存在的
   * （「工具卡 → 详情页的关联键」），而 v4 工具行的 output 只剩一句散文，
   * `status` / `backgroundTaskId` 这些结构化字段被 formatModelContent 丢掉了。
   *
   * 值带状态与步数而不只是 runId：命中即卡片进入 run 态（紧凑可点卡），那张卡要渲染
   * 实时状态词与进度，联接一次就把它们算完（`workflowRunCardJoin.ts`）。
   */
  workflowRunByToolCallId?: ReadonlyMap<string, WorkflowRunCardSummary>;
  /** 同一父投影 owner 的连接时效；只限定卡片活动说明，不改变 run 生命周期。 */
  workflowDisplay?: WorkflowTimelineDisplay;
  /**
   * runId 键的同源联接表（`workflowRunCardJoin.buildWorkflowRunByRunId`）。给
   * ResumeWorkflowRun 的工具行用：投影里 run.toolCallId 跨 resume 沿用**原始
   * CreateWorkflow 行**（join 不断链的刻意语义），resume 行按 toolCallId 永远查不到，
   * 但它的 display 载荷带着 runId——按 runId 联接同一份投影。
   */
  workflowRunByRunId?: ReadonlyMap<string, WorkflowRunCardSummary>;
  /**
   * runId → 该 run 当前停驻的 qid 集合，由宿主从**活投影**（不掺 journal 兜底）建立
   * （`workflowRunCardJoin.buildWorkflowRunPendingQuestionsByRunId`）。Workflow 通知 manifest
   * 的升级条目据此做 Waiting→Answered 翻转：键在场 ⟺ run 在活投影里，值含 qid = Waiting、
   * 不含 = Answered、整键缺席 = run 不在场（中性 Question）。
   */
  workflowRunPendingQuestionsByRunId?: ReadonlyMap<string, ReadonlySet<string>>;
  /**
   * 发起 toolCallId → 该 run 的静态图（`workflowRunCardJoin.buildWorkflowGraphByToolCallId`），由宿主
   * 从行窗口建立。图是 run 的属性：轮尾 run 卡不论挂在 CreateWorkflow 行、ResumeWorkflowRun 行还是
   * 直接启动轮上，都按 run 的发起 toolCallId 到这张表取图。
   */
  workflowGraphByToolCallId?: ReadonlyMap<string, WorkflowCausalityGraphData>;
  /**
   * CreateWorkflow / AmendWorkflow 行 → 草稿位置（稿号、是否已被替代），由宿主从行窗口一遍建立
   * （`workflowDraftJoin.buildWorkflowDraftByToolCallId`）。编译反馈行据此写「第 n 稿」并决定空环灯的
   * 颜色；缺席时卡片不编号。
   */
  workflowDraftByToolCallId?: ReadonlyMap<string, WorkflowDraftPosition>;
  fetchFileChanges?: (
    target: ConversationRowTarget,
    options: ConversationFileChangesRequestOptions,
  ) => Promise<V4ConversationFileChangesResult>;
  previewFileRewind?: (
    target: ConversationRowTarget,
  ) => Promise<V4ConversationFileRewindPreviewResult>;
  applyFileRewind?: (target: ConversationRowTarget) => Promise<CommandAck>;
  /** 已发送 image/video 预览；由 pane 绑定的 workspace transport 注入。 */
  readAttachment?: (
    params: ConversationAttachmentReadParams,
  ) => ReturnType<ConversationTransport["attachmentRead"]>;
  readAttachmentRange?: (
    params: Parameters<ConversationTransport["attachmentReadRange"]>[0],
  ) => ReturnType<ConversationTransport["attachmentReadRange"]>;
}

export interface ConversationFileChangesRequestOptions {
  /**
   * 运行中 turn 的结果仍会随 projection revision 增长，只能复用进行中的请求；
   * 终态 turn 才允许在虚拟行复挂载后继续复用成功结果。
   */
  cachePolicy: "in-flight" | "terminal";
  /** rewind 会在同一 logEpoch 内切换 active/reverted，终态缓存必须按该语义状态隔离。 */
  fileChangesState?: ConversationFileChangesState;
}

export type ConversationReasoningVisibility = Pick<
  ConversationRowRenderContext,
  "messageStreamShowReasoning" | "messageStreamFirstReasoningRowId"
>;

export function isConversationReasoningRowVisible(
  rowId: number,
  visibility: ConversationReasoningVisibility,
): boolean {
  return (
    visibility.messageStreamShowReasoning === true ||
    visibility.messageStreamFirstReasoningRowId === rowId
  );
}

export function isAssistantWorkRowVisible(
  rows: readonly ConversationRow[],
  index: number,
  visibility: ConversationReasoningVisibility,
  options?: {
    showTodoToolCalls?: boolean;
    contextRows?: readonly ConversationRow[];
    stageTailIsRunning?: boolean;
  },
): boolean {
  const row = rows[index];
  if (!row) return false;
  if (isHiddenTodoToolRow(row, options?.showTodoToolCalls)) return false;
  if (row.kind !== "reasoning") return true;
  return (
    isConversationReasoningRowVisible(row.rowId, visibility) &&
    !isBareTransitionReasoningRow(rows, index, visibility, {
      contextRows: options?.contextRows,
      stageTailIsRunning: options?.stageTailIsRunning,
    })
  );
}

export function isHiddenTodoToolRow(
  row: ConversationRow,
  showTodoToolCalls: boolean | undefined,
): boolean {
  return (
    showTodoToolCalls === false &&
    row.kind === "toolCall" &&
    (row.toolName === "TodoWrite" || row.toolName === "TodoRead") &&
    row.status !== "pendingApproval" &&
    row.status !== "error"
  );
}

export function isBareTransitionReasoningRow(
  rows: readonly ConversationRow[],
  index: number,
  visibility: ConversationReasoningVisibility,
  options?: {
    contextRows?: readonly ConversationRow[];
    stageTailIsRunning?: boolean;
  },
): boolean {
  const row = rows[index];
  if (!row || row.kind !== "reasoning" || row.state !== "complete") return false;
  if (
    visibility.messageStreamFirstReasoningRowId !== undefined &&
    row.rowId === visibility.messageStreamFirstReasoningRowId
  ) {
    return false;
  }
  const sourceRows = options?.contextRows ?? rows;
  const sourceIndex = sourceRows === rows ? index : sourceRows.indexOf(row);
  if (sourceIndex < 0) return false;
  // 原因：按 TodoWrite 拆段后再局部扫描会漏掉跨阶段过渡思考，且默认隐藏的 TodoWrite 会隔断末尾无旁白思考。
  // 修复依据：基于未拆段 contextRows 核查伴随旁白，有后续非 Todo/非 CUA 工具时隐藏；
  // 已收口且上下文含工具时，末尾孤立无旁白思考一并隐藏，纯思考段及流式尾段保留。
  const responseId = row.assistantResponseId;
  if (
    responseId &&
    sourceRows.some(
      (candidate) =>
        candidate.kind === "assistantText" &&
        candidate.assistantResponseId === responseId &&
        candidate.text.trim().length > 0,
    )
  ) {
    return false;
  }
  const isWorkTool = (candidate: ConversationRow) =>
    candidate.kind === "toolCall" &&
    candidate.toolName !== "TodoWrite" &&
    candidate.toolName !== "TodoRead";
  const isCuaTool = (candidate: ConversationRow) =>
    candidate.kind === "toolCall" &&
    (candidate.toolName.startsWith("mcp__computer-use__") ||
      candidate.toolName.startsWith("mcp__plugin_lcode-cua_computer-use__"));
  let sawFollowingNonTodoTool = false;
  for (let cursor = sourceIndex + 1; cursor < sourceRows.length; cursor += 1) {
    const next = sourceRows[cursor]!;
    if (next.kind === "reasoning") break;
    if (next.kind === "assistantText" && next.text.trim().length > 0) return false;
    if (isCuaTool(next)) return false;
    if (isWorkTool(next)) {
      sawFollowingNonTodoTool = true;
      break;
    }
  }
  if (sawFollowingNonTodoTool) return true;
  if (options?.stageTailIsRunning === true) return false;
  return sourceRows.some((candidate) => isWorkTool(candidate) && !isCuaTool(candidate));
}

/** 仅在能明确归属到单条真实用户输入时提取本轮最新提示词请求记录。 */
export function resolveTurnPromptRun(
  header: TurnHeaderRow | undefined,
  visibleUserRows: readonly UserInputRow[],
): ConversationRowRenderContext["promptRun"] {
  const latestPromptRequest = header?.promptRequests?.at(-1);
  const promptTurnOrigin = header?.origin;
  const promptRequestSegmentCount = header?.workSegments?.length ?? 0;
  const promptTriggerId = header?.workSegments?.[0]?.triggerEntityId;
  if (
    !latestPromptRequest ||
    (promptTurnOrigin !== "userInput" && promptTurnOrigin !== "editRerun") ||
    promptRequestSegmentCount > 1
  ) {
    return undefined;
  }
  // 请求记录属于整轮。guide 与首条输入共享该记录时，无法确认某一条消息的提示词。
  const inputs = visibleUserRows.filter((row) => row.origin === "realUser");
  const [input] = inputs;
  if (
    inputs.length !== 1 ||
    !input?.promptInstruction ||
    (promptTriggerId !== undefined && input.entityId !== promptTriggerId)
  ) {
    return undefined;
  }
  return { rowId: input.rowId, latestRequest: latestPromptRequest };
}
