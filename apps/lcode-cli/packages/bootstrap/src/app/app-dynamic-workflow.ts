import { AgentRuntime, resolveWorkflowActorRuntimePolicy } from "@lcode/core";
import { completeNewModelSelection } from "@lcode/provider";
import { type ModelSelection, type TraceContext } from "@lcode/contracts";
import { readLatestSubagentModelOverrides } from "../subagents.js";
import {
  createDynamicWorkflowRunService,
  isDynamicWorkflowTaskLinkStore,
  resolveDynamicWorkflowJournalStore,
} from "./dynamic-workflow-run-service.js";
import { createDynamicWorkflowRunProgressSink } from "./dynamic-workflow-run-progress-sink.js";
import { createScriptWorkflowAgentRuntime } from "./script-workflow-child-runtime.js";
import { createWorkflowToolOperationAdmission } from "./workflow-tool-operation-admission.js";
import { workflowActorExecutionFailoverScope } from "./workflow-actor-model.js";
import { ACTOR_DISALLOWED_TOOLS } from "./workflow-actor-tools.js";
import type { ScriptWorkflowAgentRuntimeDeps } from "./script-workflow-child-runtime.js";
import type {
  ExecutionPort,
  ToolArtifactStorePort,
  ToolOperationAdmissionPort,
} from "@lcode/contracts";
import type { WorkflowConcurrencyPort } from "./workflow-concurrency-governor.js";

type AppDynamicWorkflowDeps = Omit<ScriptWorkflowAgentRuntimeDeps, "runtime"> & {
  artifactStore: ToolArtifactStorePort;
  executionPort: ExecutionPort;
  traceContext: TraceContext;
  getRuntime(): AgentRuntime;
  workflowConcurrencyGovernor: WorkflowConcurrencyPort;
  /** 与主会话和普通子代理共用的工作区读写互斥门禁；缺席时回退私建。 */
  toolOperationAdmission?: ToolOperationAdmissionPort;
  workflowExecutionOwner?: import("@lcode/dynamic-workflow").WorkflowJournalOwnerLease;
};

// 拆分后的推断返回类型会引用工厂模块的私有接口；沿用工厂返回类型，保持声明可命名且不缩减能力。
export function createAppDynamicWorkflowPort(
  input: AppDynamicWorkflowDeps,
): ReturnType<typeof createDynamicWorkflowRunService> | undefined {
  const {
    appOptions: options,
    appVersion,
    artifactStore,
    configResult,
    fileSystemPort,
    httpClientPort,
    imageProcessorPort,
    logger,
    lspPort,
    mcpPort,
    modelFactory,
    modelIoDir,
    permissionService,
    runtimeConfig,
    sessionId,
    sessionStore,
    storageRoot,
    workingDirectory,
    skillPort,
    traceContext,
    getRuntime,
    executionPort,
    workflowConcurrencyGovernor,
    agentTelemetry,
  } = input;
  // workflow run service：CreateWorkflow 的确认窗 Allow 之后真启动引擎的那一侧。
  // journal 窄化失败（store 不带 dwf_* 表）时**不构造**服务——端口保持 undefined，
  // CreateWorkflow 因此回到占位诊断路径。这是一个记了日志的可见降级，而不是一条
  // 会静默丢掉持久化的运行路径（详见 dynamic-workflow-run-service.ts 的文件头）。
  const dynamicWorkflowJournal =
    input.workflowExecutionOwner?.journal ??
    resolveDynamicWorkflowJournalStore(sessionStore, logger);
  const workflowToolOperationAdmission =
    input.toolOperationAdmission ?? createWorkflowToolOperationAdmission();
  const resolveAvailableSelection = (
    selection: ModelSelection | undefined,
  ): ModelSelection | undefined => {
    if (selection === undefined) return undefined;
    const defaults = completeNewModelSelection(options.providerRegistry.getView(), selection);
    if (defaults === undefined) return undefined;
    return {
      ...defaults,
      options: { ...defaults.options, ...selection.options },
    };
  };
  const resolveValidatedDefaultSelection = (
    selection: ModelSelection | undefined,
    source: string,
  ): ModelSelection | undefined => {
    if (selection === undefined) return undefined;
    const completed = resolveAvailableSelection(selection);
    if (completed === undefined) {
      // 全局角色或 Profile 预设可能引用了后来断连的供应商；记录告警并回退会话基线，避免炸毁整个工作流。
      logger?.warn?.("Workflow actor default model is unavailable; falling back to next baseline", {
        event: "dynamic_workflow.actor_default_model.unavailable",
        model: `${selection.providerId}/${selection.modelId}`,
        module: "bootstrap.app",
        source,
      });
      return undefined;
    }
    const validation = options.providerRegistry.validateSelection(completed);
    if (!validation.ok) {
      logger?.warn?.("Workflow actor default model options are invalid; falling back", {
        code: validation.code,
        event: "dynamic_workflow.actor_default_model.invalid_options",
        model: `${completed.providerId}/${completed.modelId}`,
        module: "bootstrap.app",
        source,
      });
      return undefined;
    }
    return completed;
  };
  const dynamicWorkflowRunPort =
    dynamicWorkflowJournal === undefined
      ? undefined
      : createDynamicWorkflowRunService({
          executionOwner: input.workflowExecutionOwner,
          withWorkflowRunOwner: options.withWorkflowRunOwner,
          concurrency: workflowConcurrencyGovernor,
          resolveActorDefaultModelSelections: (persona) => {
            const parentRuntime = getRuntime();
            const liveOverrides = readLatestSubagentModelOverrides(storageRoot);
            const builtInOverrides =
              liveOverrides?.builtInModelSelectionOverrides ??
              parentRuntime.getBuiltInSubagentModelOverrides();
            const roleOverrides =
              liveOverrides?.workflowRoleModelSelectionOverrides ??
              parentRuntime.getWorkflowRoleModelOverrides();
            const actorPolicy = resolveWorkflowActorRuntimePolicy({
              actorId: "policy-probe",
              persona,
              profiles: parentRuntime.getSubagentProfiles(persona.profile),
              builtInModelSelectionOverrides: builtInOverrides,
              mandatoryDisallowedTools: ACTOR_DISALLOWED_TOOLS,
              workingDirectory,
              workspaceRoot: workingDirectory,
              skillPort,
            });
            const rawRoleSelection =
              actorPolicy.role === undefined ? undefined : roleOverrides?.[actorPolicy.role];
            const roleSelection = resolveValidatedDefaultSelection(
              rawRoleSelection,
              `role:${actorPolicy.role ?? ""}`,
            );
            const profileSelection = resolveValidatedDefaultSelection(
              actorPolicy.profileModelSelection,
              `profile:${persona.profile ?? ""}`,
            );
            return {
              ...(roleSelection === undefined ? {} : { roleSelection }),
              ...(profileSelection === undefined ? {} : { profileSelection }),
            };
          },
          createActorRuntime: ({
            persona,
            actorModelSelection,
            actorModelProvenance,
            onExecutionFailoverSelection,
            executionFailoverLineageId,
            sessionId: actorSessionId,
            submitPort,
            submitProfile,
            escalatePort,
            modelRequestAdmission,
            seedEvidence,
          }) => {
            const parentRuntime = getRuntime();
            const liveOverrides = readLatestSubagentModelOverrides(storageRoot);
            // 通过共享 ChildRuntimeKernel 统一解析 profile / readOnly / writablePaths / role，
            // 使动态工作流 actor 与普通子智能体执行同一套安全与工具边界。
            const actorPolicy = resolveWorkflowActorRuntimePolicy({
              actorId: actorSessionId,
              persona,
              profiles: parentRuntime.getSubagentProfiles(persona.profile),
              builtInModelSelectionOverrides:
                liveOverrides?.builtInModelSelectionOverrides ??
                parentRuntime.getBuiltInSubagentModelOverrides(),
              mandatoryDisallowedTools: ACTOR_DISALLOWED_TOOLS,
              workingDirectory,
              workspaceRoot: workingDirectory,
              parentToolOperationAdmission: workflowToolOperationAdmission,
              skillPort,
              logger,
            });
            const executionFailoverScope = workflowActorExecutionFailoverScope({
              childSessionId: actorSessionId,
              foregroundExecutionId: executionFailoverLineageId,
              provenance: actorModelProvenance,
            });
            // Role 与 Profile 默认模型已由 workflowActorModelPolicy 统一归约进 actorModelSelection；
            // 显式选择（approved / script / run / persisted）若不可用仍按契约显式报错。
            const effectiveSelection = resolveAvailableSelection(actorModelSelection);
            if (actorModelSelection !== undefined && effectiveSelection === undefined) {
              throw new Error(
                `Workflow actor model is unavailable: ${actorModelSelection.providerId}/${actorModelSelection.modelId}`,
              );
            }
            if (effectiveSelection !== undefined) {
              const validation = options.providerRegistry.validateSelection(effectiveSelection);
              if (!validation.ok) {
                throw new Error(
                  `Workflow actor model options are invalid (${validation.code}): ${effectiveSelection.providerId}/${effectiveSelection.modelId}`,
                );
              }
            }
            return createScriptWorkflowAgentRuntime({
              childSessionId: actorSessionId,
              configOverrides: {
                // persona 的身份（有效名 + 组合 persona + 只读/写域/角色/种子）→ context builder 工作流路径。
                workflowActor: {
                  ...(persona.name === undefined ? {} : { name: persona.name }),
                  ...(actorPolicy.personaPrompt === undefined
                    ? {}
                    : { persona: actorPolicy.personaPrompt }),
                  ...(actorPolicy.effectiveReadOnly ? { readOnly: true } : {}),
                  ...(actorPolicy.writablePaths === undefined
                    ? {}
                    : { writablePaths: actorPolicy.writablePaths }),
                  ...(actorPolicy.role === undefined ? {} : { role: actorPolicy.role }),
                  ...(actorPolicy.skipUserInstructions ? { skipUserInstructions: true } : {}),
                  ...(seedEvidence === undefined ? {} : { seedEvidence }),
                },
                toolDisallowlist: actorPolicy.toolDisallowlist,
                ...(actorPolicy.toolAllowlist === undefined
                  ? {}
                  : { toolAllowlist: actorPolicy.toolAllowlist }),
                // 根因：只读专业角色在动态工作流中未启用 planEnabled 且丢弃了 profile.maxTurns，
                // 导致在 yolo/build 下可绕过只读边界且无限轮次执行。
                // 修复依据：透传 planEnabled: true 与 profile.maxTurns，与 Agent 子代理保持同一硬约束。
                ...(actorPolicy.effectiveReadOnly ? { planEnabled: true } : {}),
                ...(actorPolicy.profile?.maxTurns !== undefined
                  ? { maxTurns: actorPolicy.profile.maxTurns }
                  : {}),
                // launch 已把显式配置、同 run journal 绑定与 import seed 归约成一个选择。
                // 缺席即沿用 child runtime 的父会话基线；provenance 单独决定是否加入父 failover。
                ...(effectiveSelection === undefined ? {} : { modelSelection: effectiveSelection }),
              },
              deps: {
                skillPort,
                agentTelemetry: agentTelemetry,
                appOptions: options.executionPort ? options : { ...options, executionPort },
                appVersion,
                artifactStore,
                configResult,
                fileSystemPort,
                httpClientPort,
                imageProcessorPort,
                logger,
                lspPort,
                mcpPort,
                // 父会话的 model factory：actor 与主 turn 从同一份 Registry 视图造 Model，
                // 不各自冻结一份。
                modelFactory,
                modelIoDir,
                permissionService,
                runtime: parentRuntime,
                runtimeConfig,
                sessionId,
                sessionStore,
                storageRoot,
                workingDirectory,
              },
              // persona 不再经 request.opts.systemPrompt 整段替换子代理的系统提示，而是经
              // workflowActor 叠加到基座之上。
              // request 在这里只是工厂签名的占位：opts 为空即「不覆盖任何东西」。
              request: { opts: {} } as never,
              traceContext,
              ...(executionFailoverScope === undefined
                ? {}
                : {
                    executionFailover: {
                      ...(onExecutionFailoverSelection
                        ? { onSelectionActivated: onExecutionFailoverSelection }
                        : {}),
                      policyPort: parentRuntime.getExecutionFailoverPolicyPort(),
                      scope: executionFailoverScope,
                    },
                  }),
              // submit profile → submit_result 形态：
              // `untyped` 不注入端口（core 的注册门是端口在场，于是没有这个工具——全 untyped 的子代理
              // 本来就无处可提交）；`mono` 注入端口 + typed 声明；`generic` 只注入端口（通用声明）。
              ...(submitProfile.kind === "untyped" ? {} : { workflowSubmitPort: submitPort }),
              // 展开：dwf 的 JsonSchema 是无索引签名的 interface，contracts 的是 Record；
              // 字面量展开拿到隐式索引签名，不必在两包之间造一个转换函数。
              ...(submitProfile.kind === "mono"
                ? { workflowSubmitSchema: { ...submitProfile.schema } }
                : {}),
              // 升级端口与 submit 端口同进同出：两者都是 actor 会话的控制通道，而端口在场
              // 就是 core 侧的注册门。恒传（端口在 run service 里恒被构造），不做 opt-in——
              // 最可能撞上未预见之墙的 actor 恰是作者没标记的那一个。
              workflowEscalatePort: escalatePort,
              // 请求级准入端口：driver 在治理器在场时给出，runner 每次尝试先过闸门。
              ...(modelRequestAdmission === undefined ? {} : { modelRequestAdmission }),
              toolOperationAdmission:
                actorPolicy.toolOperationAdmission ?? workflowToolOperationAdmission,
              ...(actorPolicy.skillPort === undefined
                ? {}
                : { skillPortOverride: actorPolicy.skillPort }),
            });
          },
          // 边界记账与转录截断都读写 actor 会话的消息，走的必须是同一个 store。
          actorTranscriptStore: sessionStore,
          // 用户面产物的字节落点：与主会话、workflow 子
          // 代理共用同一个 tool-artifact store，产物因此和别的大结果落在同一棵目录树下。
          artifactStore,
          executionPort,
          fileSystemPort,
          journal: dynamicWorkflowJournal,
          goalEvidenceOwner: {
            sessionId,
            workspacePath: workingDirectory,
            workspaceKey:
              runtimeConfig.workspaceIdentity?.trim() ||
              runtimeConfig.workspacePath ||
              workingDirectory,
            fileSystem: fileSystemPort,
            store: sessionStore,
          },
          getSessionModelSelection: () => getRuntime().getSessionModelSelection(),
          logger,
          // 进度投影的接缝：一条引擎事件 → 一条父会话的会话事件 → v4 的 workflowRuns 状态键。
          // 走 runtime 的 append 链路（而不是直接推 eventSink）是必需的：只有它同时做持久化、
          // 补 sequenceNumber 与扇出，冷恢复与 replayable 重连因此免费。
          //
          // 身份闸门、runtime 未就绪与 append 失败三条降级路径都在这个汇里（连同它们的单测），
          // 见 dynamic-workflow-run-progress-sink.ts 的文件头。
          onRunEvent: createDynamicWorkflowRunProgressSink({
            // 惰性：run service 在 runtime 构造之前就建好了（它是 AgentRuntime 的依赖之一）。
            getRuntime,
            logger,
            sessionId,
          }),
          // 工作流终态聚合的只读文件观察回流到父 subagentEvidenceIndex，绝不污染父 readFileState。
          onRunObservedFiles: (runId, files) => {
            const workspaceKey =
              runtimeConfig.workspaceIdentity?.trim() ||
              runtimeConfig.workspacePath ||
              workingDirectory;
            getRuntime().recordExternalObservedFiles(runId, workspaceKey, files);
          },
          // 孤儿收敛的作用域：本 app 的会话。构造时把**这个会话**留在 journal 里的非终态
          // run（死进程的遗物）收敛成 failed；兄弟会话的在飞 run 因此绝不会被误伤。
          parentSessionId: sessionId,
          // 在飞的引擎把本会话钉成常驻。
          // 惰性取 runtime 同 onRunEvent：run service 是 AgentRuntime 的依赖，构造更早；
          // 而启动只来自工具调用或 v4 命令，那时 runtime 必已就绪。
          registerResidencyBlockingWork: (work) => {
            getRuntime().retainSessionStoreDependentCloseWork(work);
          },
          // 发起锚点：CreateWorkflow 在父会话的活动轮里执行，
          // 那一轮的 inputId 就是子代理 agent_step 要挂的 message。trace.turnId 对不上活动轮
          // （理论上不该发生）就交回 submit 侧兜底铸值，绝不把别的轮的 id 记成锚点。
          resolveLaunchInputId: (trace) => {
            const active = getRuntime().getActiveTurnInfo();
            return active !== undefined && active.turnId === trace.turnId
              ? active.inputId
              : undefined;
          },
          resolveExecutionFailoverLineageId: () => getRuntime().getExecutionFailoverLineageId(),
          acquireCheckoutWriterLease: (runId, signal) =>
            getRuntime().acquireCheckoutWriterLease(`workflow:${runId}`, signal),
          acquireExecutionFailoverLineageLease: async (leaseId) => {
            const policyPort = getRuntime().getExecutionFailoverPolicyPort();
            const lease = await policyPort.acquireLineageLease(leaseId);
            return lease === undefined
              ? undefined
              : {
                  ...lease,
                  release: () => policyPort.releaseLineageLease(lease.leaseId),
                };
          },
          ...(isDynamicWorkflowTaskLinkStore(sessionStore) ? { taskLinkStore: sessionStore } : {}),
        });
  return dynamicWorkflowRunPort;
}
