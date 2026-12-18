import {
  constructChildRuntimeWithPorts,
  settleChildRuntime,
} from "../helpers/child-runtime-construction.js";
/* eslint-disable max-lines -- subagent runtime wiring 集中衔接 child runtime、tool pool、权限、MCP 与 activity watchdog，拆分需单独迁移。 */
import {
  MEMORY_HISTORY_TOOL_NAME,
  MEMORY_REVIEW_TOOL_NAME,
  MEMORY_SEARCH_TOOL_NAME,
  RESPOND_TO_COORDINATOR_TOOL_NAME,
} from "@lcode/contracts";
import type { SubagentRunOptions, WorkspaceId } from "@lcode/contracts";
import {
  SessionEventType,
  defaultScheduler,
  PermissionService,
  defaultPermissionConfig,
  buildExploreAllowedTools,
  buildExploreAgentPrompt,
  createExploreSubagentPort,
  createCoreError,
  CoreErrorType,
} from "../deps.js";
import type {
  ExploreSubagentRuntimeRequest,
  Model,
  ModelSelection,
  SubagentPort,
} from "../deps.js";
import type { AgentRuntime } from "../agent-runtime.js";
import type { AgentRuntimeInternal } from "../internal.js";
import { cloneModelSelection } from "../model-selection.js";
import { sameExecutionModelSelection } from "./model-failover-policy.js";
import { resolvePlannedSelection } from "../helpers/subagent-selection.js";
import type { AgentRuntimeConfig, AgentRuntimeDeps } from "../types.js";
import { toMcpToolName } from "../../mcp/index.js";
import {
  resolveSubagentMcpAccess,
  validateSubagentMcpRequirements,
} from "../../subagent/subagent-mcp-access.js";
import { createSubagentMessageSink } from "../../subagent/message-steering.js";
import { mirrorSubagentToolEvent } from "../../subagent/tool-event-mirror.js";
import { SPECIALIST_ROLE_READ_ONLY_DISALLOWED_TOOLS } from "@lcode/shared/specialist-role-presets";
import { isBuiltInExploreAgentProfile } from "../../subagent/profile.js";
import {
  buildSubagentChildDisallowRules,
  filterSubagentChildToolNames,
} from "../../subagent/tool-policy.js";
import { isSubagentDispatchToolName } from "../../tool/compat.js";
import { resolveEmbeddedSearchBranchCapability } from "../../embedded-search/capability.js";
import { getSessionShellEnvironment } from "./session-shell-environment.js";
import { deriveChildClientPorts } from "../helpers/child-client-ports.js";
import { createCoordinatorResponsePort } from "../../subagent/coordinator-response.js";
import { isStaleBranchRuntimeTaskEvent } from "./runtime-command-generation.js";
import { loadPersistentAgentMemory } from "../../subagent/persistent-memory.js";
import { resolveEnabledProjectMemoryRoot } from "../helpers/project-memory.js";
import { createOfficialCuaPolicy } from "../../subagent/computer-use-policy.js";
import {
  resolveSubagentSkillPort,
  validateSubagentComputerUseConfiguration,
} from "../../subagent/child-skill-policy.js";
import {
  formatWritableScopePromptSection,
  resolveTesterFiles,
  wrapToolOperationAdmissionWithReadOnlyGuard,
  wrapToolOperationAdmissionWithWriteScope,
} from "../../subagent/write-scope.js";
import {
  buildForkedSubagentDelegationPrompt,
  captureForkedParentContextSnapshot,
  wrapToolOperationAdmissionForForkedChild,
} from "../../subagent/fork-context.js";
import { computeOfficialCuaServerNames } from "./mcp.js";
import { recordExternalObservedFiles } from "./child-evidence-bridge.js";
import { retainSessionStoreDependentCloseWork } from "./session-store-dependent-close-work.js";

export function createDefaultSubagentPort(
  this: AgentRuntimeInternal,
  deps: AgentRuntimeDeps,
): SubagentPort | undefined {
  if (this.config.subagents?.enabled === false) {
    return undefined;
  }

  return createExploreSubagentPort({
    acceptRun: () => !this.shuttingDown,
    logger: this.logger,
    inactivityTimeoutMs: this.config.subagents?.inactivityTimeoutMs,
    autoBackgroundMs: this.config.subagents?.autoBackgroundMs,
    outputRootDir: this.config.subagents?.outputRootDir,
    profiles: this.config.subagents?.profiles,
    getProfiles: () => this.config.subagents?.profiles ?? [],
    builtInModelSelectionOverrides: this.config.subagents?.builtInModelSelectionOverrides,
    getBuiltInModelSelectionOverrides: () => this.config.subagents?.builtInModelSelectionOverrides,
    runtimeTaskRegistry: this.runtimeTaskRegistry,
    retainBackgroundRunSettlement: (work) => {
      retainSessionStoreDependentCloseWork(this, work);
    },
    runtimeTaskTerminalCleanup: {
      release: (taskId, traceContext) =>
        this.executionFailoverPolicyPort.release({ backgroundWorkId: taskId }, traceContext),
      retain: (work) => {
        retainSessionStoreDependentCloseWork(this, work);
      },
    },
    emitParentEvent: async (event, traceContext) => {
      if (isStaleBranchRuntimeTaskEvent(this, event)) return;
      await this.appendEvent(event, traceContext);
    },
    enqueueParentTaskNotification: (notification) => {
      this.enqueueBackgroundTaskNotification({
        originMeta: notification.originMeta,
        taskId: notification.taskId,
        text: notification.text,
        traceContext: notification.traceContext,
      });
      return undefined;
    },
    getAllowedTools: () => {
      return buildExploreAllowedTools({
        includeLsp: this.registry.has("LSP"),
        embeddedSearchEnabled: resolveSubagentEmbeddedSearchEnabled(),
      });
    },
    runExploreAgent: async (request, options) => {
      request.reportActivity?.();
      const parentForegroundExecutionId = this.activeForegroundExecution?.foregroundExecutionId;
      const builtInExplore = isBuiltInExploreAgentProfile(request.profile);
      const agentsMdInstructions =
        request.profile.injectAgentsMd !== false
          ? this.contextSourceSnapshot?.userInstructions
          : undefined;
      const {
        selection: profileChildSelection,
        hasConcreteModel,
        fallback,
      } = resolvePlannedSelection({
        profile: request.profile,
        policy: this.config.subagents?.modelPlanPolicy,
        resumed: request.resumeFromStore
          ? this.runtimeTaskRegistry.get(request.agentId)?.modelSelection
          : undefined,
        parentSelection: options?.model
          ? modelSelectionFromActiveModel(options.model)
          : this.getSessionModelSelection(),
        overrideSelection: options?.modelOverride?.selection,
        resolveSelection: deps.resolveEffectiveModelSelection,
      });
      const modelOverride = options?.modelOverride;
      let inheritedModel = !modelOverride && !hasConcreteModel ? options?.model : undefined;
      // Core Server override 优先于持久化 profile 与父模型继承，但仍只是标准 Selection。
      let childSelection = inheritedModel
        ? modelSelectionFromActiveModel(inheritedModel)
        : profileChildSelection;
      const embeddedSearchEnabled = resolveSubagentEmbeddedSearchEnabled();
      const baseChildEnvInfo = this.contextSourceSnapshot?.envInfo ??
        this.config.envInfo ?? {
          cwd: request.workingDirectory,
          platform: "unknown",
          shell: "unknown",
          osVersion: "unknown",
          nodeVersion: "unknown",
        };
      const shellEnvironment = getSessionShellEnvironment(this);
      const bashShellSelection = shellEnvironment?.selection;
      const childEnvInfo = {
        ...baseChildEnvInfo,
        ...(shellEnvironment ? { shell: shellEnvironment.promptShell } : {}),
      };
      const baseAgentPrompt =
        builtInExplore && request.systemPrompt?.trim() === ""
          ? buildExploreAgentPrompt({ embeddedSearchEnabled })
          : request.systemPrompt?.trim();
      const persistentMemory = await loadPersistentAgentMemory({
        fileSystemPort: deps.fileSystemPort,
        logger: this.logger,
        memory: this.config.memory,
        profile: request.profile,
        traceContext: request.traceContext,
        workspaceRoot: request.workspaceRoot,
      });
      // 空 agent prompt 不是一个语义段；先硬拼 `\n\n` 会把缺失段的边界
      // 泄漏到 persistent Memory 开头。这里只组合非空正文，block 左边界由 builder 统一添加。
      // 普通、恢复及 fork 子代理使用同一份测试文件授权，空列表表示仅跑测。
      const testerFiles = resolveTesterFiles(
        request.profile,
        request.writablePaths,
        request.workspaceRoot,
      );
      const writablePaths = testerFiles ?? request.writablePaths;
      const writeScopePrompt = formatWritableScopePromptSection(writablePaths);
      const agentPrompt = [baseAgentPrompt, writeScopePrompt, persistentMemory?.prompt]
        .filter((part): part is string => typeof part === "string" && part.length > 0)
        .join("\n\n");
      const childRuntimeEnvInfo = {
        ...childEnvInfo,

        cwd: request.workingDirectory,
      };
      const officialCuaServerNames = computeOfficialCuaServerNames(
        this.config.mcp?.servers ?? {},
        new Set(this.config.mcp?.trustedOfficialCuaServerNames ?? []),
      );
      const preflightCuaPolicy = createOfficialCuaPolicy(
        officialCuaServerNames,
        [],
        this.config.pluginReferenceCatalog,
      );
      await validateSubagentComputerUseConfiguration(request, preflightCuaPolicy, this.skillPort);
      const childFileSystemPort =
        this.resolveProjectToolScope?.("Read", {})?.fileSystemPort ?? deps.fileSystemPort;
      // 根因：general-purpose 子智能体默认暴露 MemorySearch/MemoryHistory，但此前仅在自定义 profile.memory
      // 存在时才传 memoryRoot，导致通用子智能体调用 MemorySearch 直接抛 ConfigurationError。
      // 修复依据：无 profile 专属记忆时只读继承父工作区已启用的 Project Memory 根路径（不向子会话注入 MEMORY.md 也不开启自动抽取）；
      // 若父工作区未启用或缺少 projectMemory 适配器端口，则在构建期直接下架 Memory* 工具，杜绝暴露不可用工具。
      const childMemoryRoot =
        persistentMemory?.rootDir ??
        resolveEnabledProjectMemoryRoot(
          this.config,
          this.config.workspacePath ?? this.workspaceRoot,
        );
      const childProjectMemoryAvailable = Boolean(
        childMemoryRoot && childFileSystemPort?.projectMemory,
      );
      const childMode = resolveSubagentPermissionMode(
        this.getPlanEnabled() ? "plan" : this.config.mode,
        request.permissionMode,
        builtInExplore,
      );
      const isReadOnlyChild = builtInExplore || childMode === "plan";
      // 自定义 profile 能显式列出 LSP，远端还可单独探测能力，必须把父会话的限制传到子任务。
      // 只读 plan 子代理同时屏蔽 AskUserQuestion，防止只读分析/审查角色阻塞或打断主会话。
      const childToolDisallowlist = [
        ...(this.config.toolDisallowlist ?? []),
        ...(this.registry.has("LSP") ? [] : ["LSP"]),
        ...(isReadOnlyChild ? ["AskUserQuestion"] : []),
        ...(testerFiles?.length === 0 ? SPECIALIST_ROLE_READ_ONLY_DISALLOWED_TOOLS : []),
        ...(childProjectMemoryAvailable
          ? []
          : [MEMORY_SEARCH_TOOL_NAME, MEMORY_HISTORY_TOOL_NAME, MEMORY_REVIEW_TOOL_NAME]),
      ];
      const childMcpAccess = await resolveSubagentMcpAccess(this, request, officialCuaServerNames);
      const childToolAllowlist = resolveSubagentToolAllowlist.call(
        this,
        request,
        childMcpAccess.snapshot?.tools.map((descriptor) => toMcpToolName(descriptor)) ?? [],
        childToolDisallowlist,
      );
      validateSubagentMcpRequirements(request, childToolAllowlist, childMcpAccess);
      const forkRequested = request.forkContext === true && request.resumeFromStore !== true;
      const parentSelectionForFork = options?.model
        ? modelSelectionFromActiveModel(options.model)
        : this.getSessionModelSelection();
      // 异构选模或推理参数不同会破坏前缀兼容性，不能为复用缓存覆盖角色配置。
      const parentModelForFork =
        forkRequested &&
        !modelOverride &&
        sameExecutionModelSelection(parentSelectionForFork ?? undefined, childSelection)
          ? (options?.model ??
            (parentSelectionForFork && this.modelFactory
              ? this.modelFactory({ selection: parentSelectionForFork })
              : undefined))
          : undefined;
      const forkSnapshot = parentModelForFork
        ? captureForkedParentContextSnapshot({
            entries: this.messageHistory.borrowReadOnlyRuntimeEntries(),
            parentModel: parentModelForFork,
            latestMainRequestTools: this.latestMainRequestTools,
            fallbackTools: this.getTools(parentModelForFork),
            contextBuildResult: this.latestContextBuildResult,
            contextSourceSnapshot: this.contextSourceSnapshot,
            effectiveReadOnly: builtInExplore || childMode === "plan",
            childToolAllowlist,
          })
        : undefined;
      if (forkSnapshot && parentModelForFork) {
        inheritedModel = parentModelForFork;
        childSelection = modelSelectionFromActiveModel(parentModelForFork);
      } else if (forkRequested) {
        this.logger?.debug(
          "Forked subagent fell back to fresh context builder because selections differ or parent has no completed turns",
          {
            agentId: request.agentId,
            agentType: request.agentType,
            event: "subagent.fork_context.fallback_no_completed_turns",
            module: "core.runtime",
          },
        );
      }
      const childCuaPolicy = createOfficialCuaPolicy(
        officialCuaServerNames,
        childMcpAccess.parentSnapshot?.tools ?? childMcpAccess.snapshot?.tools ?? [],
        this.config.pluginReferenceCatalog,
      );
      await validateSubagentComputerUseConfiguration(request, childCuaPolicy, this.skillPort);
      const childSkillPort = resolveSubagentSkillPort(
        this.skillPort,
        request.profile.skills,
        childCuaPolicy,
      );
      const baseChildModelFactory = modelOverride
        ? createSubagentOverrideModelFactory(modelOverride, this.modelFactory)
        : inheritedModel
          ? createInheritedSubagentModelFactory(childSelection, inheritedModel, this.modelFactory)
          : this.modelFactory;
      if (!baseChildModelFactory) {
        throw createCoreError(
          CoreErrorType.ConfigurationError,
          `Subagent model factory cannot resolve ${childSelection.providerId}/${childSelection.modelId}`,
          { recoverable: true },
        );
      }
      const childModel = baseChildModelFactory({ selection: childSelection });
      this.runtimeTaskRegistry.update(request.agentId, (task) => ({
        ...task,
        modelSelection: modelSelectionFromActiveModel(childModel),
      }));
      const childModelFactory: NonNullable<AgentRuntimeDeps["modelFactory"]> = (target) =>
        target.selection.providerId === childSelection.providerId &&
        target.selection.modelId === childSelection.modelId &&
        target.selection.options?.reasoningLevel === childSelection.options?.reasoningLevel &&
        target.selection.options?.speed === childSelection.options?.speed
          ? childModel
          : baseChildModelFactory(target);
      const parentToolCallId = traceStringAttribute(request.traceContext, "parentToolCallId");
      // 对外交互端口（permission broker + provider runtime headers）：与 dwf actor、legacy
      // workflow child 共用同一条派生，路由身份统一落到本 runtime 的会话。
      const childClientPorts = () =>
        deriveChildClientPorts(
          {
            permissionBroker: this.permissionBroker,
            ...(this.config.runtimeFeatures?.browserUse === true
              ? { browserControlPort: this.browserControlPort }
              : {}),
            ...(this.providerRuntimeHeadersPort === undefined
              ? {}
              : { providerRuntimeHeadersPort: this.providerRuntimeHeadersPort }),
          },
          {
            agentId: request.agentId,
            agentType: request.agentType,
            childSessionId: request.sessionId,
            description: request.description,
            parentSessionId: this.sessionId,
            parentToolCallId,
            ...(request.traceContext.turnId === undefined
              ? {}
              : { parentTurnId: request.traceContext.turnId }),
          },
        );
      const mirroredToolNameByChildToolCallId = new Map<string, string>();
      let sessionReadyNotified = false;
      const notifySessionReady = async () => {
        if (sessionReadyNotified) return;
        await request.onSessionReady?.();
        sessionReadyNotified = true;
      };
      this.logger?.debug("Starting subagent child runtime", {
        parentSessionId: this.sessionId,
        childSessionId: request.sessionId,
        agentType: request.agentType,
      });
      const RuntimeCtor = this.constructor as new (
        sessionId: typeof request.sessionId,
        config: AgentRuntimeConfig,
        deps: AgentRuntimeDeps,
      ) => AgentRuntime;
      const childRuntime = constructChildRuntimeWithPorts({
        sessionId: request.sessionId,
        createPorts: childClientPorts,
        construct: (ports) =>
          new RuntimeCtor(
            request.sessionId,
            {
              // 旧 plan 枚举不包含基础权限；拆分后继承完整状态，避免被构造器回退成 build。
              mode: childMode === "plan" ? this.config.mode : childMode,
              planEnabled: childMode === "plan",
              // 模型选择的影响不只在最终 request.model：MCS、内建搜索与 token/media 预算会在
              // child runtime 内按 default model 预先塑形。同步 child 因此必须把整套执行
              // 配置都指向父 turn 快照；runner 禁止它转后台，provider registry 则由父 turn
              // finally 清理，快照不会成为可恢复的 session 配置。
              modelSelection: cloneModelSelection(childSelection),
              subagentPlanFallback: forkSnapshot ? undefined : fallback,
              onSubagentModelActivated: async (selection) => {
                // 手动切换与备用接管均以提交后的实际模型更新父会话，恢复时沿用该子任务快照。
                const task = this.runtimeTaskRegistry.get(request.agentId);
                if (
                  task?.childSessionId !== request.sessionId ||
                  task.branchGeneration !== this.branchGeneration
                )
                  return;
                this.runtimeTaskRegistry.update(request.agentId, (current) => ({
                  ...current,
                  modelSelection: cloneModelSelection(selection),
                }));
                const trace = { ...request.traceContext, sessionId: this.sessionId };
                const event = this.createEvent(
                  SessionEventType.SubagentMessage,
                  {
                    agentId: request.agentId,
                    childSessionId: request.sessionId,
                    activeModel: selection.providerId + "/" + selection.modelId,
                  },
                  trace,
                );
                await this.appendEvent(event, trace);
              },
              modelContextBudgetStrategy: this.config.modelContextBudgetStrategy,
              // 未继承会退回 full，使父会话隐藏的外部 MCP schema 在 child 再次全部常驻。
              capabilityExposure: this.config.capabilityExposure,
              workingDirectory: request.workingDirectory,
              // 子 Agent 的 cwd 可随 Bash cd 改变，不能再把它落成工作区身份；
              // 继承父绑定，保证历史订阅、远端隔离和 worktree origin 仍指向同一事实。
              workspacePath: this.config.workspacePath ?? request.workspaceRoot,
              workspaceIdentity:
                this.config.workspaceIdentity ??
                (this.config.memory?.workspaceIdentity?.trim() as WorkspaceId | undefined),
              ...(this.config.memory?.workspaceIdentity
                ? {
                    // 仅透传记忆账本作用域身份供只读 MemoryHistory(effects) 对齐 workspaceKey；
                    // enabled 保持 false，避免子会话重复注入 MEMORY.md 或触发自动记忆抽取。
                    memory: {
                      enabled: false,
                      workspaceIdentity: this.config.memory.workspaceIdentity,
                    },
                  }
                : {}),
              workspaceBinding: this.config.workspaceBinding,
              remoteSessionId: this.config.remoteSessionId,
              clientMode: this.config.clientMode,
              deliveryKind: this.config.deliveryKind,
              // 执行模型只由 child Active Model 投影进 Context；envInfo 不保存第二份模型事实。
              envInfo: childRuntimeEnvInfo,
              // Explore 子运行时之前没有继承主会话的流式配置，Protocol 桌面端虽已默认
              // 开启 modelStreaming，子请求仍会退回 generateText。部分 OpenAI-compatible 端点在
              // 非流式请求里也返回 SSE `data:` 帧，generateText 会按普通 JSON 解析并报
              // Invalid JSON response；继承父配置可让子 agent 与主链路走同一 streamText 语义。
              modelStreaming: this.config.modelStreaming,
              bashTimeoutPolicy: this.config.bashTimeoutPolicy,
              midConversationSystem: this.config.midConversationSystem,
              bashShellSelection,
              // child 只复用父 runtime 已解析的 instructions snapshot；Project Context 仍不继承。
              currentDate: this.contextSourceSnapshot?.currentDate ?? this.config.currentDate,
              ...(forkSnapshot
                ? { forkedParentContext: forkSnapshot }
                : {
                    subagentContext: {
                      agentPrompt: agentPrompt ?? "",
                      ...(agentsMdInstructions ? { userInstructions: agentsMdInstructions } : {}),
                    },
                  }),
              agentName: `lcode-${request.agentType}`,
              // 根因：过去回退值硬编码为 4，导致多文件探索与修改-验证循环过早截断；
              // 修复：保留 profile/config 显式覆盖优先级，按角色区分内置默认轮数（Explore=10，通用=16）。
              maxTurns: resolveSubagentMaxTurns(
                request.maxTurns,
                this.config.subagents?.maxTurns,
                builtInExplore,
              ),
              parentSessionId: this.sessionId,
              taskType: "subagent_child",
              // Browser Use 支持 child 独立资源；Computer Use 仍由其专用 scope 策略拒绝。
              runtimeFeatures: {
                nodeRepl: this.config.runtimeFeatures?.nodeRepl,
                browserUse: this.config.runtimeFeatures?.browserUse,
                browserDocumentationRoot: this.config.runtimeFeatures?.browserDocumentationRoot,
              },
              // 动态工作流灰度门必须结构性继承：
              // 父会话关着而子代理开着，等于 Agent 工具变成绕过灰度的后门。默认路径（child 继承
              // 父 registry 可见的工具名）本来就够，但**自定义 agent profile 显式写
              // `allowedTools: ["CreateWorkflow"]` 时会跳过那次交集**，只剩这一道能挡住。
              dynamicWorkflowEnabled: this.config.dynamicWorkflowEnabled,
              // 默认 subagent 已从 Explore 调整为 general-purpose。
              // toolset 不能再依赖 DEFAULT_SUBAGENT_TYPE，否则默认通用 agent 会被误降级为只读搜索工具面。
              toolset: builtInExplore ? "explore" : "main",
              toolAllowlist: childToolAllowlist,
              toolDisallowlist: childToolDisallowlist,
              embeddedSearchBackend: this.config.embeddedSearchBackend,
              nativeSearchEnhancementsEnabled: this.config.nativeSearchEnhancementsEnabled,
              webSearchFallback: this.config.webSearchFallback,
              subagents: {
                backgroundBashMaxMs: this.config.subagents?.backgroundBashMaxMs,
                enabled: false,
              },
              mcp: childMcpAccess.config,
            },
            {
              agentTelemetry: this.agentTelemetry.port,
              agentTelemetryCausation: this.agentTelemetry.captureCausation(),
              // 前台 child 的生命周期被父 Agent Tool await，使用真实父子 Span；后台 child
              // 可能晚于父 Tool/Turn 结束，只能作为独立 Trace 用 Link 保留因果关系。
              agentTelemetryCausationMode: request.background ? "linked_root" : "child",
              eventStore: this.eventStore,
              sessionStore: deps.sessionStore,
              // 根因：过去子代理直接继承主代理的 observer()，并发扇出时不受 AIMD 限流与冷却排队约束；
              // 修复：优先使用主会话下发的受控子代理准入端口，缺席时回退继承父准入端口保持兼容。
              modelRequestAdmission:
                this.subagentModelRequestAdmission ?? this.modelRequestAdmission,
              toolOperationAdmission: forkSnapshot
                ? wrapToolOperationAdmissionForForkedChild(this.toolOperationAdmission, {
                    agentId: request.agentId,
                    snapshot: forkSnapshot,
                    writablePaths,
                    exactFiles: testerFiles !== undefined,
                    workspaceRoot: request.workspaceRoot,
                  })
                : isReadOnlyChild
                  ? wrapToolOperationAdmissionWithReadOnlyGuard(this.toolOperationAdmission, {
                      agentId: request.agentId,
                      scopeLabel: "read-only subagent",
                      reasonPrefix: "subagent_readonly",
                    })
                  : writablePaths
                    ? wrapToolOperationAdmissionWithWriteScope(this.toolOperationAdmission, {
                        agentId: request.agentId,
                        writablePaths,
                        exactFiles: testerFiles !== undefined,
                        workspaceRoot: request.workspaceRoot,
                      })
                    : this.toolOperationAdmission,
              modelFactory: childModelFactory,
              failoverModelFactory: this.failoverModelFactory,
              ...(parentForegroundExecutionId
                ? {
                    executionFailoverPolicyPort: this.executionFailoverPolicyPort,
                    executionFailoverScope: {
                      backgroundWorkId: request.agentId,
                      foregroundExecutionId: parentForegroundExecutionId,
                    },
                  }
                : {}),
              resolveEffectiveModelSelection: deps.resolveEffectiveModelSelection,
              // 子 runtime 自己仍使用 request.sessionId 做事件持久化和 trace 归档；对外阻塞交互
              // （permission / AskUserQuestion / provider runtime headers）一律路由回父 session——
              // 桌面 UI 只认识父 task 的 sessionId。派生收敛在 deriveChildClientPorts 一处，
              // dwf actor 与 legacy workflow child 走同一条。
              ...ports,
              // 根因：前台同步子智能体运行期间父会话正阻塞等待 Agent 返回，无法在中途消费队列消息；
              // 仅在后台子智能体（request.background === true）注入 coordinatorResponsePort 并暴露 RespondToCoordinator。
              ...(request.background
                ? {
                    coordinatorResponsePort: createCoordinatorResponsePort({
                      agentId: request.agentId,
                      agentType: request.agentType,
                      childSessionId: request.sessionId,
                      parentToolCallId,
                      enqueue: (input) => this.enqueueSubagentMessage(input),
                    }),
                  }
                : {}),
              // 只读子代理（Explore 与 permissionMode=plan 的专业角色）使用独立 strictPlanReadOnly 权限实例，
              // 既隔离父会话 sessionRules，又防止 alwaysAsk / project.ask / 非只读 MCP 绕过 plan 硬拒绝。
              permissionService: isReadOnlyChild
                ? new PermissionService({ ...defaultPermissionConfig, strictPlanReadOnly: true })
                : this.permissionService,
              toolScheduler: deps.toolScheduler ?? defaultScheduler,
              executionPort:
                this.resolveProjectToolScope?.("Bash", {})?.executionPort ?? deps.executionPort,
              projectNativeCall: deps.projectNativeCall,
              inheritedProjectContext: this.projectContextForTools
                ? structuredClone(this.projectContextForTools)
                : undefined,
              resolveGitContext: this.resolveGitContext,
              resolveGitAccount: this.resolveGitAccount,
              lspPort: this.registry.has("LSP") ? deps.lspPort : undefined,
              fileSystemPort: childFileSystemPort,
              // Explore 子运行时会暴露 WebFetch，但之前没有继承主 runtime 的
              // HTTP client port，导致工具在真正发请求前抛出配置错误，而不是网络请求失败。
              httpClientPort: deps.httpClientPort,
              imageProcessorPort: deps.imageProcessorPort,
              pdfDocumentPort: deps.pdfDocumentPort,
              videoProcessorPort: deps.videoProcessorPort,
              memoryRoot: childMemoryRoot,
              mcpPort: childMcpAccess.port,
              skillPort: childSkillPort,
              artifactStore: deps.artifactStore,
              appVersion: this.appVersion,
              eventSink: {
                onSessionEvent: async (event) => {
                  request.reportActivity?.();
                  // child runtime 的事件已经按 childSessionId 落库，但旧链路只把
                  // 少量工具事件镜像给 parent sink，导致 UI 订阅 child topic 后只能拿到打开时
                  // 的 hydration，后续流式内容不会更新。raw child event 只通知父 runtime 的
                  // 外部 sinks，不再次 append，因此不会重复持久化；bootstrap 再按 event.sessionId
                  // 把它路由到 child publisher。
                  await this.notifyEventSinks(event, {
                    ...request.traceContext,
                    sessionId: request.sessionId,
                  });
                  const mirroredEvent = mirrorSubagentToolEvent(event, {
                    agentId: request.agentId,
                    agentType: request.agentType,
                    background: request.background,
                    childSessionId: request.sessionId,
                    description: request.description,
                    parentSessionId: this.sessionId,
                    parentToolCallId,
                    parentTurnId: request.traceContext.turnId,
                    toolNameByChildToolCallId: mirroredToolNameByChildToolCallId,
                  });
                  if (!mirroredEvent) return;

                  // parent mirror 保留原语义：父会话只看到 subagent 摘要/工具活动，raw child
                  // 正文不会污染父 timeline。
                  await this.notifyEventSinks(mirroredEvent, {
                    ...request.traceContext,
                    sessionId: this.sessionId,
                  });
                },
              },
              logger: this.logger,
              onExecutionWaitHeartbeat: () => {
                request.reportActivity?.();
              },
              traceContext: request.traceContext,
            },
          ),
        trackCleanup: (work) => this.trackResidencyBlockingWork(work),
        logger: this.logger,
        traceContext: request.traceContext,
      });

      let executionFailed = false;
      try {
        const resumesExistingChild = request.resumeFromStore === true;
        if (resumesExistingChild) {
          await childRuntime.resumeFromStore({
            traceContext: request.traceContext,
          });
        } else {
          // 父会话过去先发布 SubagentSpawned，child 的首轮 executeTurn 才落库。
          // 并发派生时目录查询会在两者之间读到少一个 child。这里把持久化提升为发布前闸门。
          await childRuntime.ensureSessionPersistedForExternalActivity(request.prompt, {
            traceContext: request.traceContext,
          });
        }
        await notifySessionReady();
        if (!resumesExistingChild) {
          // 新 child 的最终模型可能来自继承、lite 或 profile 显式覆盖。它既是首轮
          // 实时投影事实，也是冷恢复必须保留的 transcript 边界；resume 不重复写入。
          childRuntime.recordPendingModelChange({
            toModel: childSelection,
            toModelLabel: `${childSelection.providerId}/${childSelection.modelId}`,
          });
          await childRuntime.emitModelSelected({
            modelSelection: childSelection,
            effectiveReasoningLevel: childModel.options.reasoningLevel,
            previousModelSelection: null,
            traceContext: request.traceContext,
          });
        }
        request.registerMessageSink?.(createSubagentMessageSink(childRuntime, request));
        const forkGuidance = [request.systemPrompt?.trim(), persistentMemory?.prompt]
          .filter((part): part is string => typeof part === "string" && part.length > 0)
          .join("\n\n");
        const childTurnInput = forkSnapshot
          ? buildForkedSubagentDelegationPrompt({
              agentType: request.agentType,
              prompt: request.prompt,
              effectiveReadOnly: forkSnapshot.effectiveReadOnly,
              writablePaths,
              ...(forkGuidance ? { agentGuidance: forkGuidance } : {}),
            })
          : request.prompt;
        const turnResult = await childRuntime.executeTurn(childTurnInput, undefined, {
          abortSignal: options?.signal,
          displayInput: request.prompt,
          // 子 Runtime 的首轮输入来自父 Agent，而不是真实用户直接输入；保留源事实，避免
          // Subagent Turn 在 Trace 和成功率报表里被误归类为 user。
          inputSource: "subagent",
          inputPresentation: "coordinator_input",
          traceContext: request.traceContext,
        });
        const observedFiles = childRuntime.extractObservedFiles({
          workspaceRoot: request.workspaceRoot,
        });
        if (observedFiles.length > 0) {
          const workspaceIdentity =
            this.config.workspaceIdentity?.trim() ||
            this.config.workspacePath ||
            request.workspaceRoot;
          // 经统一方法回流到独立只读观察索引，严格不污染父 readFileState 的编辑新鲜度校验。
          recordExternalObservedFiles.call(this, request.agentId, workspaceIdentity, observedFiles);
          return { ...turnResult, observedFiles };
        }
        return turnResult;
      } catch (error) {
        executionFailed = true;
        throw error;
      } finally {
        await settleChildRuntime(
          childRuntime,
          request.traceContext,
          options?.signal?.aborted === true,
          executionFailed,
          this.logger,
        );
      }
    },
  });
}

const DEFAULT_EXPLORE_SUBAGENT_MAX_TURNS = 10;
const DEFAULT_GENERAL_SUBAGENT_MAX_TURNS = 16;

export function resolveSubagentMaxTurns(
  profileMaxTurns: number | undefined,
  configuredMaxTurns: number | undefined,
  builtInExplore: boolean,
): number {
  return (
    profileMaxTurns ??
    configuredMaxTurns ??
    (builtInExplore ? DEFAULT_EXPLORE_SUBAGENT_MAX_TURNS : DEFAULT_GENERAL_SUBAGENT_MAX_TURNS)
  );
}

function resolveSubagentEmbeddedSearchEnabled(): boolean {
  const embeddedSearchDecision = resolveEmbeddedSearchBranchCapability({
    bashAvailable: true,
  });

  return embeddedSearchDecision.useEmbeddedSearchBranch;
}

function createInheritedSubagentModelFactory(
  inheritedSelection: ModelSelection,
  inheritedModel: Model,
  fallbackFactory: AgentRuntimeDeps["modelFactory"],
): NonNullable<AgentRuntimeDeps["modelFactory"]> {
  return (target) => {
    if (
      target.selection.providerId === inheritedSelection.providerId &&
      target.selection.modelId === inheritedSelection.modelId &&
      target.selection.options?.reasoningLevel === inheritedSelection.options?.reasoningLevel &&
      target.selection.options?.speed === inheritedSelection.options?.speed
    ) {
      // Selection 保持显式意图的稀疏形态；不能拿它和 Active Model 的完整 effective
      // options 比较，否则默认值必然导致复用失败并让 child 重新解释可变 Registry。
      return inheritedModel;
    }
    return fallbackFactory(target);
  };
}

export function modelSelectionFromActiveModel(model: Model): ModelSelection {
  const reasoningLevel = model.options.reasoningLevel;
  const speed = model.options.speed;
  return {
    providerId: model.providerId,
    modelId: model.modelId,
    ...(reasoningLevel || speed
      ? {
          options: {
            ...(reasoningLevel ? { reasoningLevel } : {}),
            ...(speed ? { speed } : {}),
          },
        }
      : {}),
  };
}

function createSubagentOverrideModelFactory(
  override: NonNullable<SubagentRunOptions["modelOverride"]>,
  fallbackFactory: AgentRuntimeDeps["modelFactory"],
): AgentRuntimeDeps["modelFactory"] {
  return (target) => {
    return fallbackFactory({
      ...target,
      selection: override.selection,
      requestDependencies: override.requestDependencies,
    });
  };
}

function resolveSubagentPermissionMode(
  parentMode: AgentRuntimeInternal["config"]["mode"],
  permissionMode: ExploreSubagentRuntimeRequest["permissionMode"],
  builtInExplore: boolean,
): AgentRuntimeInternal["config"]["mode"] {
  switch (permissionMode) {
    case "auto":
      return "auto";
    case "plan":
      return "plan";
    case undefined:
      return builtInExplore ? "yolo" : parentMode;
    default:
      return parentMode;
  }
}

function resolveSubagentToolAllowlist(
  this: AgentRuntimeInternal,
  request: ExploreSubagentRuntimeRequest,
  visibleMcpToolNames: readonly string[],
  effectiveParentDisallowlist: readonly string[] | undefined = this.config.toolDisallowlist,
): readonly string[] {
  const disallowedRules = buildSubagentChildDisallowRules([
    ...(effectiveParentDisallowlist ?? []),
    ...(request.disallowedTools ?? []),
  ]);
  const maybeAppendCoordinatorTool = (names: readonly string[]): readonly string[] =>
    request.background ? appendCoordinatorResponseTool(names) : names;
  const inheritsAvailableTools =
    request.allowedTools.length === 0 || request.allowedTools.includes("*");
  if (inheritsAvailableTools) {
    const parentAllowedMcpToolNames = filterMcpToolNamesByParentAllowlist(
      visibleMcpToolNames,
      this.config.toolAllowlist,
    );
    const availableToolNames = [
      ...this.getTools()
        // child MCP 必须与 parent 启动 snapshot 使用同一批 descriptor，
        // 不能从另一份 registry 视图重新推导。
        .filter((tool) => tool.permission?.permission !== "mcp")
        .map((tool) => tool.name),
      ...parentAllowedMcpToolNames,
    ];
    return maybeAppendCoordinatorTool(
      [...new Set(availableToolNames)]
        .filter((toolName) => !isSubagentDispatchToolName(toolName))
        .filter((toolName) => filterSubagentChildToolNames([toolName], disallowedRules).length > 0),
    );
  }
  if (request.allowedTools.length > 0) {
    return maybeAppendCoordinatorTool(
      filterSubagentChildToolNames(request.allowedTools, disallowedRules),
    );
  }
  return maybeAppendCoordinatorTool([]);
}

function filterMcpToolNamesByParentAllowlist(
  toolNames: readonly string[],
  parentAllowlist: readonly string[] | undefined,
): readonly string[] {
  if (parentAllowlist === undefined) return toolNames;
  const allowed = new Set(parentAllowlist);
  return toolNames.filter((toolName) => allowed.has(toolName));
}

function appendCoordinatorResponseTool(toolNames: readonly string[]): readonly string[] {
  if (toolNames.includes(RESPOND_TO_COORDINATOR_TOOL_NAME)) {
    return toolNames;
  }

  // child 控制通道不受 profile 工具列表约束；全局 toolDisallowlist 仍在 runtime 注册边界生效。
  return [...toolNames, RESPOND_TO_COORDINATOR_TOOL_NAME];
}

function traceStringAttribute(
  traceContext: { attributes?: Record<string, string | number | boolean> },
  key: string,
): string | undefined {
  const value = traceContext.attributes?.[key];
  return typeof value === "string" ? value : undefined;
}
