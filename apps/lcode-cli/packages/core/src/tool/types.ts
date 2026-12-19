// ============================================================
// Tool Types - Core tool types for registry and executor
// ============================================================

import type {
  ExecutionShellSelection,
  ModelMessageContent,
  ModelToolInputError,
  ModelContentProtection,
  Model,
  DynamicWorkflowRunPort,
  ModelCatalogPort,
  RiskLevel,
} from "@lcode/contracts";
import type {
  JsonSchema,
  ModelToolSideEffectScope,
  PermissionBrokerReasonSource,
  PermissionCapabilityGroup,
  PermissionRuleBehavior,
  PermissionRuleValue,
  PermissionUpdate,
  ProviderNativeToolSpec,
  ToolExecutionMode,
  ToolCancellationPolicy,
  ToolContractDeclaration,
  ToolResultBudgetStrategy,
  ToolResultDisplayPayload,
  ToolTimeoutPolicy,
  ToolExecutionTelemetry,
} from "@lcode/contracts";
import type { PersistedReadFileStateMetadata } from "./read-file-state-metadata.js";
import type { PersistedReadFileStateInvalidation } from "./read-file-state-invalidation.js";
import type { ToolInputValidationIssue } from "./tool-input-validation-issues.js";
import type { RuntimeTaskRegistry } from "../runtime-task/registry.js";

// -----------------------------------------------
// Tool Metadata
// -----------------------------------------------

export interface ToolMetadata {
  name: string;
  description?: string;
  modelInstructions?: readonly string[];
  allowedInPlanMode?: boolean;
  readOnly: boolean;
  destructive: boolean;
  concurrentSafe: boolean;
  requiresUserInteraction?: boolean;
  timeoutMs?: number;
  maxOutputBytes?: number;
  sideEffectScope: ModelToolSideEffectScope;
  riskLevel: RiskLevel;
  needsApproval: boolean;
  providerVisible?: boolean;
  /**
   * 声明该工具是“成功即终止 turn”的终态工具：一旦返回成功结果，executor 就在该结果上挂
   * turnControl 终止当前 turn。这是工具的内在能力声明（像 concurrentSafe/destructive），
   * 由 executor 读取，而不是在调用点按工具名猜测。submit_result 用它实现 actor 的终态提交。
   */
  stopTurnOnSuccess?: boolean;
  /** MCP discovery 的可信展示来源；只参与 UI 投影，不参与权限判定。 */
  mcpPresentation?: {
    serverName: string;
    toolName: string;
    description?: string;
    /** 来自声明 lcode_official 鉴权的 MCP server；仅用于信任其结果里的结构化标识。 */
    official?: boolean;
  };
}

// -----------------------------------------------
// Tool Execution Context
// -----------------------------------------------

export type * from "./execution-context.js";
import type { ToolExecutionContext, ToolRuntimeScope } from "./execution-context.js";

// -----------------------------------------------
// Tool Handler
// -----------------------------------------------

// tool handler 用该返回值表达可预期业务失败；成功 output 不使用此保留形状。
export interface ToolHandlerFailure {
  result: false;
  errorCode: number;
  /** 面向 UI、日志与遥测的简短错误消息；不包含模型恢复指令或源码片段。 */
  message: string;
  /** 仅喂给 LLM 的完整恢复反馈（可选）；缺省时回退到 message。 */
  modelMessage?: string;
  /** 工具专属初始来源判定；只用于内部 debug，不能对归一化执行态再运行二选一。 */
  sourceInputError?: {
    reason: "conflict" | "missing";
    fields: readonly string[];
  };
}

export interface ToolInputValidationContext {
  runtimeTaskRegistry?: RuntimeTaskRegistry;
}

export type ToolInputValidationResult = { result: true } | ToolHandlerFailure;

/**
 * {@link ToolEntry.resolveInput} 的上下文。窄到只有解析真正需要的东西——工作目录是「项目内
 * 的东西住在哪」的唯一入口，再多给就会把一个归一化钩子变成第二个执行入口。
 */
export interface ToolInputResolutionContext {
  orchestration?: import("./orchestration.js").OrchestrationController;
  toolCallId?: string;
  workflowTemplateDirs?: ToolExecutionContext["workflowTemplateDirs"];
  workingDirectory?: string;
  runtimeTaskRegistry?: RuntimeTaskRegistry;
  /**
   * workflow run 端口与本会话 id：AmendWorkflow 用它们把 `run_id` 解析成「前驱是不是本会话的、
   * 还在不在跑」的事实块。仍然只读——
   * 归一化钩子不因此变成第二个执行入口。
   */
  dynamicWorkflowRunPort?: DynamicWorkflowRunPort;
  /**
   * 模型目录端口：CreateWorkflow / AmendWorkflow 用它把 `subagent_model` 解析成规范形，解不出来
   * 在确认窗**之前**就作为业务失败退回。
   * 同步、只读，与 `dynamicWorkflowRunPort` 同一条理由待在这里。缺席时给了字段即被拒——
   * 不静默放行一个宿主解不了的字符串。
   */
  modelCatalogPort?: ModelCatalogPort;
  sessionId?: string;
}

export type ToolInputResolutionResult = { result: true; input: unknown } | ToolHandlerFailure;

export type ToolHandler<TInput = unknown, TOutput = unknown> = (
  input: TInput,
  context: ToolExecutionContext,
) => Promise<TOutput>;

// -----------------------------------------------
// Tool Entry
// -----------------------------------------------

export interface ToolEntry extends ToolContractDeclaration {
  aliases?: readonly string[];
  /** 受信内置工具的受限边界；不可由工具输入或远端描述声明。 */
  configuredHooks?: "skip";
  /**
   * Host-issued atomicity policy for model content. Only an authority-verified
   * registration path may set this; executor code must never infer it from a
   * tool name or from model-visible content.
   */
  modelContentProtection?: ModelContentProtection["kind"];
  /**
   * Optional provider-visible character threshold for tools whose upstream contract
   * budgets UTF-16 characters rather than UTF-8 bytes.
   */
  maxModelChars?: number;
  /**
   * MIME type for provider-visible model content persisted by the result budget.
   * Defaults to the handler result shape when omitted.
   */
  resultArtifactContentType?: string;
  metadata: ToolMetadata;
  /**
   * 只由宿主验证后的可信来源写入；不能从模型可见的 MCP 名称或 descriptor 推导。
   */
  permissionCapabilityGroup?: PermissionCapabilityGroup;
  executionMode?: ToolExecutionMode;
  providerNative?: ProviderNativeToolSpec;
  handler: ToolHandler;
  /** 可信注册边界解释返回值；失败仍复用原序列化通道保留结构化内容与媒体。 */
  outputError?: (output: unknown) => ToolExecutionResult["error"];
  /** 当前 turn 模型能力对 provider descriptor 与 executor schema 的同源投影。 */
  resolveModelContract?: (context: ToolExecutionModelContext) => {
    description?: string;
    inputSchema?: JsonSchema;
  };
  validateInput?: (
    input: unknown,
    context: ToolInputValidationContext,
  ) => ToolInputValidationResult;
  /** Adds tool-specific correction guidance to an already rejected model input. */
  getInputValidationHint?: (issues: readonly ToolInputValidationIssue[]) => string | undefined;
  /**
   * 把模型发出的入参**归一化成将要发生的执行事实**。executor 在 `validateInput` 之后、
   * PreToolUse hook 之前调用，返回值直接替换 `executionInput`。
   *
   * 位置就是全部的意义。此后 hook、项目权限规则、权限事件载荷、`prepareApproval`、handler
   * 读到的都是同一份归一化输入，于是三件事一次到位：
   *   1. 策略不被绕开——一条扫描脚本的 PreToolUse hook 在 saved run 上也能看到真正的脚本；
   *   2. 跨版本可见——入参通道对每个客户端版本都是无 schema 的透传，而 display 通道不是；
   *   3. 确认与执行同字节——只解析一次，那份字节一路带到 handler，不存在批准 A 跑 B。
   *
   * 因此返回值必须满足 `runtimeInputSchema`（缺席时回退 `inputSchema`）；hook / 审批改写后
   * executor 会再校验一次。解析失败回 {@link ToolHandlerFailure}，executor 在 hook 之前收口——那是
   * 业务失败，不是基础设施故障，不该先打断用户一次确认。
   */
  resolveInput?: (
    input: unknown,
    context: ToolInputResolutionContext,
  ) => Promise<ToolInputResolutionResult> | ToolInputResolutionResult;
  formatModelContent?: (output: unknown) => ModelMessageContent;
  formatPersistedModelContent?: (
    input: ToolPersistedModelContentInput,
  ) => ModelMessageContent | undefined;
  resolveTimeoutBudgetMs?: (
    input: unknown,
    context?: ToolExecutionModelContext,
  ) => number | undefined;
  resolvePermissionCapability?: (
    input: unknown,
    context?: ToolRuntimePermissionCapabilityContext,
  ) => ToolRuntimePermissionCapability | undefined;
  resolvePermissionRulePolicy?: (
    input: unknown,
    context?: ToolRuntimePermissionCapabilityContext,
  ) => ToolPermissionRulePolicy | undefined;
  /**
   * Last word on an `ask` decision, owned by the tool. Runs after the permission service
   * has already decided to ask, so it can only narrow the ask to a pass (`proceed`) or
   * enrich it with a preview — it can never turn an allow into an ask.
   *
   * Synchronous like the other permission hooks: it inspects the input the executor
   * already holds and must not perform I/O on the approval path. A tool that needs to
   * read the world before it can build a preview belongs in {@link resolveInput}, which
   * runs earlier, is async, and whose result the whole downstream chain shares.
   */
  prepareApproval?: (input: unknown) => ToolApprovalGate;
  inputSchema: JsonSchema;
  /** 执行态校验（含解析 / Hook / 审批事实）；模型初始参数仍只按 inputSchema 校验。 */
  runtimeInputSchema?: unknown;
  runtimeOutputSchema?: unknown;
  timeout: ToolTimeoutPolicy;
  cancellation: ToolCancellationPolicy;
}

export type ToolApprovalGate =
  | { gate: "proceed" }
  | { gate: "ask"; display?: ToolResultDisplayPayload };

export interface ToolPermissionRulePolicy {
  evaluateRules: (
    behavior: PermissionRuleBehavior,
    rules: readonly PermissionRuleValue[],
  ) => boolean;
  suggestedPermissionUpdates: PermissionUpdate[];
}

export interface ToolPersistedModelContentInput {
  output: unknown;
  content: string;
  persistedPath: string;
  originalBytes: number;
}

export interface ToolRuntimePermissionCapability {
  allowedInPlanMode?: boolean;
  concurrentSafe?: boolean;
  destructive?: boolean;
  needsApproval?: boolean;
  readOnly?: boolean;
  requiresUserInteraction?: boolean;
  riskLevel?: RiskLevel;
  sideEffectScope?: ModelToolSideEffectScope;
  permission?: Partial<ToolContractDeclaration["permission"]>;
}

export interface ToolRuntimePermissionCapabilityContext {
  bashShellSelection?: ExecutionShellSelection;
  runtimeScope?: ToolRuntimeScope;
  workingDirectory?: string;
  workspaceRoot?: string;
}

export interface ToolExecutionModelContext {
  model?: Model;
  /** 由 Runtime 当前准入快照与执行 resolver 派生，不是持久化授权。 */
  projectRoutingAvailable?: boolean;
}

// -----------------------------------------------
// Execution Results
// -----------------------------------------------

export interface ToolExecutionResult {
  toolCallId: string;
  toolName: string;
  success: boolean;
  output: unknown;
  turnControl?: ToolExecutionTurnControl;
  followUpUserInput?: ToolExecutionFollowUpUserInput;
  display?: ToolResultDisplayPayload;
  modelContent?: ModelMessageContent;
  readFileStateMetadata?: PersistedReadFileStateMetadata;
  fileMutation?: NonNullable<import("@lcode/contracts").CompletedToolPartMetadata["fileMutation"]>;
  readFileStateInvalidation?: PersistedReadFileStateInvalidation;
  capabilityDiscovery?: import("@lcode/contracts").CapabilityDiscoveryHint;
  serialization?: ToolResultSerialization;
  /** Executor 汇总后的内部性能事实；不进入模型可见 Tool Output。 */
  performance?: ToolExecutionTelemetry;
  error?: {
    code?: string;
    detail?: string;
    type: string;
    message: string;
    reasonSource?: PermissionBrokerReasonSource;
    failureReason?: string;
    stack?: string;
  };
  durationMs: number;
  startedAt: Date;
  completedAt: Date;
}

export interface ToolExecutionFollowUpUserInput {
  input: string;
  reasonSource: PermissionBrokerReasonSource;
}

export interface ToolExecutionTurnControl {
  reason: "automation_create_limit" | "plan_exit_denied" | "subagent_terminal";
  stopTurnAfterResult: boolean;
}

export interface ToolResultSerialization {
  content: string;
  modelContent?: ModelMessageContent;
  originalBytes: number;
  /**
   * 实际进入模型请求的字节。对受保护 CUA 结构化帧，序列化文本里 image 块
   * 只渲染为短占位符，但真实 base64 栅格原样发送——因此这里 = 序列化文本
   * 字节 + 真实媒体载荷，成本/用量观测（setOutputBytes、turn-tool-usage、
   * usage-observability）不得少计图片。该 aggregate 是唯一公开计量状态。
   */
  returnedBytes: number;
  truncated: boolean;
  budgetStrategy: ToolResultBudgetStrategy;
  artifactPath?: string;
}

export interface ToolBatchResult {
  toolCallId: string;
  results: ToolExecutionResult[];
  allSucceeded: boolean;
}

// -----------------------------------------------
// Executable Tool Call
// -----------------------------------------------

export interface ExecutableToolCall {
  id: string;
  name: string;
  input: unknown;
  inputError?: ModelToolInputError;
}

// -----------------------------------------------
// Batch Events
// -----------------------------------------------

export type ToolBatchEvent =
  | { type: "batch_start"; parallelGroupIndex: number; toolCallIds: string[] }
  | {
      type: "batch_complete";
      parallelGroupIndex: number;
      results: ToolExecutionResult[];
    }
  | { type: "tool_start"; toolCallId: string }
  | { type: "tool_complete"; result: ToolExecutionResult }
  | { type: "error"; error: Error; toolCallId?: string };
