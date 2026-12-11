import { createNodeContextSourceAdapter } from "@lcode/adapters/context";
import { ModelPrivacyOwner, withModelPrivacy } from "@lcode/adapters/model";
import { prepareLCodeCredentialStore } from "@lcode/shared/node";
import { resolveProviderExecutionPolicyForProvider } from "@lcode/shared/provider-execution-policy";
import { join } from "node:path";
import { createInMemorySessionEventStore } from "@lcode/adapters/storage";
import { AgentRuntime, buildPluginReferenceCatalog } from "@lcode/core";
import type { WorkflowJournalOwnerLease } from "@lcode/dynamic-workflow";
import { isRemoteWorkspaceIdentity } from "@lcode/shared";
import { scheduleStartupLogRetentionCleanup } from "../log-retention.js";
import { createRuntimeAiSdkModelExecutionConfig } from "../model-config.js";
import { createModelAdapter } from "../model-factory.js";
import { createAppAdapters } from "./app-adapters.js";
import { prepareAppConfiguration } from "./app-configuration.js";
import { createAppDynamicWorkflowPort } from "./app-dynamic-workflow.js";
import { createAppFacade } from "./app-facade.js";
import { createAppSessionResume } from "./app-session-resume.js";
import { createAppSkillPort } from "./app-skills.js";
import { createAppStartupContext } from "./app-startup-context.js";
import { createAppWorkspaceHookSecurity } from "./app-workspace-hooks.js";
import { createDynamicWorkflowSnippetService } from "./dynamic-workflow-snippet-service.js";
import { failAppStartup } from "./failed-app-startup.js";
import { createModelCatalogPort } from "./model-catalog-port.js";
import {
  createNodeReplBrowserBroker,
  injectNodeReplBrowserBroker,
  type NodeReplBrowserBroker,
} from "./node-repl-browser-broker.js";
import { ApiProviderModelRuntime } from "./provider-registry-model-runtime.js";
import { runtimeConfigLogContext } from "./runtime-config.js";
import { createScriptWorkflowBridge } from "./script-workflow-methods.js";
import { isClosableSessionStore } from "./session-store.js";
import { completeAppStartup, markRuntimeConstructed } from "./startup-marks.js";
import type { LCodeApp, LCodeAppOptions } from "./types.js";
import { getWorkflowConcurrencyGovernor } from "./workflow-concurrency-governor.js";
import { createWorkflowToolOperationAdmission } from "./workflow-tool-operation-admission.js";
import { acquireAppWorkflowExecutionOwner } from "./workflow-execution-owner.js";

export async function createLCodeApp(options: LCodeAppOptions): Promise<LCodeApp> {
  if (!options?.providerRegistry) {
    throw new Error("createLCodeApp requires a Provider Registry");
  }
  const startup = createAppStartupContext(options);
  const {
    sessionId,
    traceContext,
    workingDirectory,
    configResult,
    logger,
    loggerFactory,
    startupTimer,
    modelLogger,
    modelTelemetry,
    appVersion,
  } = startup;
  let nodeReplBrowserBroker: NodeReplBrowserBroker | undefined;
  let ownedNodeReplBrowserBroker: NodeReplBrowserBroker | undefined;
  let providerModelRuntime: ApiProviderModelRuntime | undefined;
  let ownedModelAdapter: ReturnType<typeof createModelAdapter> | undefined;
  let workflowExecutionOwner: WorkflowJournalOwnerLease | undefined;
  let closeOwnedStartupStore: (() => void) | undefined;
  let closeOwnedStartupExecution: (() => void | Promise<void>) | undefined;
  let closeOwnedStartupMcp: (() => void | Promise<void>) | undefined;
  let constructedRuntime: AgentRuntime | undefined;
  try {
    const configuration = await prepareAppConfiguration(startup);
    workflowExecutionOwner = await acquireAppWorkflowExecutionOwner({
      sessionStore: configuration.sessionStore,
      ownsSessionStore: configuration.ownsSessionStore,
      parentSessionId: sessionId,
      workspacePath: configuration.runtimeConfig.workspacePath ?? workingDirectory,
      workspaceIdentity:
        configuration.runtimeConfig.workspaceIdentity ??
        configuration.runtimeConfig.memory?.workspaceIdentity,
    });
    if (configuration.ownsSessionStore && isClosableSessionStore(configuration.sessionStore)) {
      const store = configuration.sessionStore;
      closeOwnedStartupStore = () => store.close();
    }
    const { pluginOutcome, pluginRuntimeFeatures, modelIoDir } = configuration;
    let { configuredMcpServers, runtimeConfig } = configuration;
    const browserControlPort = options.browserControlPort;
    if (
      browserControlPort &&
      pluginRuntimeFeatures.browserUse === true &&
      runtimeConfig.mcp?.servers?.node_repl?.type === "stdio"
    ) {
      nodeReplBrowserBroker =
        options.nodeReplBrowserBroker ??
        (ownedNodeReplBrowserBroker = createNodeReplBrowserBroker({
          browserControlPort,
          logger,
          platform: options.platform,
        }));
      configuredMcpServers = injectNodeReplBrowserBroker(
        configuredMcpServers,
        nodeReplBrowserBroker,
      );
      runtimeConfig.mcp = {
        ...runtimeConfig.mcp,
        servers: injectNodeReplBrowserBroker(
          runtimeConfig.mcp.servers ?? {},
          nodeReplBrowserBroker,
        ),
      };
    }
    startupTimer.mark("LCode runtime configuration resolved", {
      context: runtimeConfigLogContext(runtimeConfig, workingDirectory),
      event: "bootstrap.app.startup.runtime_config.completed",
      stage: "resolve_runtime_config",
    });
    // Plugin 对话引用：身份 catalog 在 App（Session runtime）
    // 创建时冻结一次。冷恢复会重建 App，天然拿到新 catalog；已有 Session 不热加载新 Plugin。
    const pluginReferenceCatalog = buildPluginReferenceCatalog(pluginOutcome.plugins);
    runtimeConfig.pluginReferenceCatalog = pluginReferenceCatalog;
    let runtime: AgentRuntime | undefined;
    const getRuntime = (): AgentRuntime => {
      if (!runtime) throw new Error("LCode runtime is not initialized yet.");
      return runtime;
    };
    const workspaceHookRuntimeSecurity = createAppWorkspaceHookSecurity({
      startup,
      runtimeConfig,
      getRuntime,
    });
    const adapters = createAppAdapters(startup, {
      ...configuration,
      configuredMcpServers,
      runtimeConfig,
    });
    if (adapters.ownsExecutionPort)
      closeOwnedStartupExecution = () => adapters.executionPort.close?.();
    if (adapters.ownsMcpPort) closeOwnedStartupMcp = () => adapters.mcpPort?.close();
    const nativeLeases = new Map<string, import("@lcode/shared").ProjectNativeRequest>();
    const projectNativeCall: typeof options.projectNativeCall = options.projectNativeCall
      ? async (request) => {
          nativeLeases.set(`${request.ownerId}:${request.routeToken}`, request);
          return options.projectNativeCall!(request);
        }
      : undefined;
    const closeProjectNativeResources = async () => {
      const leases = [...nativeLeases.values()];
      nativeLeases.clear();
      await Promise.allSettled(
        leases.map((request) =>
          options.projectNativeCall!({
            ...request,
            callId: crypto.randomUUID(),
            operation: { port: "execution", method: "close", args: [] },
          }),
        ),
      );
    };
    const {
      permissionService,
      artifactStore,
      imageProcessorPort,
      sessionMailboxPort,
      mcpPort,
      executionPort,
      pdfDocumentPort,
      videoProcessorPort,
      fileSystemPort,
      httpClientPort,
    } = adapters;
    const {
      prepareResume,
      prepareUserExecutionBoundary,
      resumeFromStore,
      resolveSessionShellSelection,
    } = createAppSessionResume({ startup, sessionStore: configuration.sessionStore, getRuntime });
    const modelExecutionConfig = createRuntimeAiSdkModelExecutionConfig(options.env, {
      appVersion,
      network: configResult.config.network,
      sourceTitle: options.sourceTitle,
    });
    const modelAdapter =
      options.modelAdapter ??
      (ownedModelAdapter = createModelAdapter({
        env: options.env,
        logger: modelLogger,
        modelIoDir,
        modelIoFullRetentionEnabled: options.modelIoFullRetentionEnabled,
        executionConfig: modelExecutionConfig,
        statusSink: modelTelemetry.statusSink,
        streamIdleTimeoutMs: configResult.config.modelStream.idleTimeoutMs,
      }));
    if (options.modelAdapter && modelTelemetry.statusSink) {
      modelAdapter.addStatusSink(modelTelemetry.statusSink);
    }
    if (options.physicalRequestAccounting) {
      modelAdapter.setPhysicalRequestAccounting(options.physicalRequestAccounting);
    }
    // 进程级并发治理器：主 runtime 挂 observer（不排队但喂信号），子代理与 workflow 共用 AIMD 限流。
    const workflowConcurrencyGovernor = getWorkflowConcurrencyGovernor();
    modelAdapter.setModelIoFullRetentionEnabled(options.modelIoFullRetentionEnabled ?? false);
    let privacyCipher: ReturnType<typeof prepareLCodeCredentialStore> | undefined;
    const privacyOwner = new ModelPrivacyOwner(
      configuration.sessionStore,
      () =>
        (privacyCipher ??= prepareLCodeCredentialStore(
          join(configuration.storageRoot, "credentials.json"),
          { env: options.env },
        )),
    );
    providerModelRuntime = new ApiProviderModelRuntime({
      registry: options.providerRegistry,
      modelAdapter,
      decorate: (model, target) =>
        withModelPrivacy(model, {
          owner: privacyOwner,
          enabled: () =>
            target.privacyProtectionEnabled?.() ?? runtimeConfig.privacyProtectionEnabled === true,
          scope:
            target.executionScope ??
            (() => ({
              sessionId,
              workspaceIdentity: runtimeConfig.workspaceIdentity?.trim() || workingDirectory,
              remoteSessionId: runtimeConfig.remoteSessionId,
            })),
          policy: () =>
            resolveProviderExecutionPolicyForProvider(
              // 调用快照显式缺席表示恢复全局默认，不能回落到旧会话配置。
              target.executionPolicyDefaults
                ? target.executionPolicyDefaults()
                : runtimeConfig.providerExecutionPolicy,
              // 压缩与脱敏共用同一份按供应商合并后的策略。
              String(model.providerId),
            ),
        }),
    });
    providerModelRuntime.start();
    // model factory 提前到三条 workflow child 装配线之前构造：script workflow bridge、dwf actor
    // runtime 与 expert workflow facade 都**共享**父会话这一份 factory——Registry 视图更新后
    // 新建的 Model 才看得到，child 不各自冻结一份。
    const modelFactory = providerModelRuntime.modelFactory;
    // 子运行时必须复用完整的有效端口；重新扫描 config roots 会遗漏插件技能和灰度禁用项。
    const skillPort = createAppSkillPort({ options, configResult, pluginOutcome, runtimeConfig });
    const workflowDeps = {
      skillPort,
      agentTelemetry: modelTelemetry.agentExecution,
      appOptions: { ...options, executionPort },
      appVersion,
      artifactStore,
      configResult,
      fileSystemPort,
      httpClientPort,
      imageProcessorPort,
      pdfDocumentPort,
      videoProcessorPort,
      logger,
      mcpPort,
      modelFactory,
      permissionService,
      prepareUserExecutionBoundary,
      getRuntime,
      runtimeConfig,
      sessionId,
      sessionStore: configuration.sessionStore,
      storageRoot: configuration.storageRoot,
      traceContext,
      workingDirectory,
    };
    const scriptWorkflowFacade = createScriptWorkflowBridge(workflowDeps);
    // 主会话、子代理与 workflow actor 共用同一会话级工作区 RW 锁。
    const workspaceToolOperationAdmission = createWorkflowToolOperationAdmission();
    const dynamicWorkflowRunPort = createAppDynamicWorkflowPort({
      ...workflowDeps,
      workflowExecutionOwner,
      executionPort,
      workflowConcurrencyGovernor,
      toolOperationAdmission: workspaceToolOperationAdmission,
    });
    const dynamicWorkflowSnippetPort = createDynamicWorkflowSnippetService({
      executionPort,
      fileSystemPort,
      logger,
    });
    const modelCatalogPort = createModelCatalogPort({
      registry: options.providerRegistry,
      currentSelection: () => getRuntime().getSessionModelSelection(),
    });
    runtime = new AgentRuntime(sessionId, runtimeConfig, {
      agentTelemetry: modelTelemetry.agentExecution,
      modelRequestAdmission: workflowConcurrencyGovernor.observer(),
      subagentModelRequestAdmission: workflowConcurrencyGovernor.admitting(`subagent:${sessionId}`),
      toolOperationAdmission: workspaceToolOperationAdmission,
      eventStore: options.eventStore ?? createInMemorySessionEventStore(),
      sessionStore: configuration.sessionStore,
      sessionMailboxPort,
      logger,
      executionPort,
      workspaceHookAdmission: workspaceHookRuntimeSecurity?.admission,
      workspaceHookSnapshot: workspaceHookRuntimeSecurity?.snapshot,
      browserControlPort,
      fileSystemPort,
      httpClientPort,
      imageProcessorPort,
      pdfDocumentPort,
      videoProcessorPort,
      artifactStore,
      contextSourcePort:
        options.contextSourcePort ?? createNodeContextSourceAdapter({ env: options.env }),
      skillPort,
      mcpPort,
      eventSink: options.eventSink,
      modelFactory,
      modelIoDir,
      providerRuntimeHeadersPort: options.providerRuntimeHeadersPort,
      resolveEffectiveModelSelection: options.resolveEffectiveModelSelection,
      isRemoteWorkspace: () =>
        isRemoteWorkspaceIdentity(runtimeConfig.memory?.workspaceIdentity ?? ""),
      permissionBroker: options.permissionBroker,
      checkoutExecutionPort: options.checkoutExecutionPort,
      resumeProjectContext: options.resumeProjectContext,
      resolveGitContext: options.resolveGitContext,
      projectNativeCall,
      onProjectExecutionPortReady: (port) => {
        adapters.executionPort = port;
      },
      resolveGitAccount: options.resolveGitAccount,
      resolveSessionShellSelection,
      resolveSessionProviderPolicy: options.resolveProviderExecutionPolicy,
      permissionService,
      workflowPort: scriptWorkflowFacade.workflowPort,
      dynamicWorkflowRunPort,
      dynamicWorkflowSnippetPort,
      modelCatalogPort,
      automationPort: options.automationPort,
      projectPromptConfig: options.projectPromptConfig,
      appVersion,
      traceContext,
    });
    constructedRuntime = runtime;
    markRuntimeConstructed({
      hasInjectedModelAdapter: options.modelAdapter !== undefined,
      sessionId,
      startupTimer,
    });
    completeAppStartup({
      sessionId,
      startupTimer,
      workingDirectory,
    });
    scheduleStartupLogRetentionCleanup(loggerFactory, logger);
    return createAppFacade({
      startup,
      configuration: { ...configuration, configuredMcpServers, runtimeConfig },
      adapters,
      runtime,
      getRuntime,
      providerModelRuntime,
      modelAdapter,
      modelFactory,
      skillPort,
      pluginReferenceCatalog,
      workspaceHookRuntimeSecurity,
      dynamicWorkflowRunPort,
      scriptWorkflowFacade,
      resumeBoundary: {
        prepareResume,
        prepareUserExecutionBoundary,
        resumeFromStore,
        resolveSessionShellSelection,
      },
      closeProjectNativeResources,
      closeNodeReplBrowserBroker: async () => {
        await ownedNodeReplBrowserBroker?.close();
      },
      closeModelAdapter: ownedModelAdapter ? () => ownedModelAdapter!.disposeAndWait() : undefined,
    });
  } catch (error) {
    startupTimer.fail("LCode app startup failed", error, {
      context: { sessionId, workingDirectory },
      event: "bootstrap.app.startup.failed",
      stage: "total",
    });
    // 退休失败不能中断其它清理或丢失未发布 lease；由原资源 owner 持有重试能力。
    return failAppStartup({
      sessionId,
      error,
      resources: [
        ownedModelAdapter ? () => ownedModelAdapter!.disposeAndWait() : undefined,
        () => providerModelRuntime?.dispose(),
        () => modelTelemetry.shutdown(),
        ownedNodeReplBrowserBroker ? () => ownedNodeReplBrowserBroker!.close() : undefined,
        closeOwnedStartupExecution,
        closeOwnedStartupMcp,
        constructedRuntime
          ? async () => {
              constructedRuntime!.beginShutdown();
              await constructedRuntime!.closeBrowserSession();
              await constructedRuntime!.drainSessionStoreDependentCloseWork();
            }
          : undefined,
      ],
      retire: workflowExecutionOwner ? () => workflowExecutionOwner!.release() : undefined,
      closeStore: closeOwnedStartupStore,
    });
  }
}
