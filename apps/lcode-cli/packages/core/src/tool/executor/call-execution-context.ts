import type { SessionEvent, ToolExecutionSpanWriter, TraceContext, TurnId } from "@lcode/contracts";
import { resolveEmbeddedSearchBranchCapability } from "../../embedded-search/capability.js";
import type { ExecutableToolCall, ToolExecutionContext } from "../types.js";
import { restrictManualSkillPort } from "../manual-skill-policy.js";
import { createToolModelStatusSink, withDefaultToolModelStatusSink } from "./model-status-sink.js";
import type { ToolExecuteOptions, ToolExecutorDeps } from "./types.js";

export function createToolExecutionContext(input: {
  deps: ToolExecutorDeps;
  canonicalToolCall: ExecutableToolCall;
  traceContext: TraceContext;
  traceId: TraceContext["traceId"];
  turnId: TurnId | undefined;
  abortSignal: AbortSignal;
  emitEvent: ((event: SessionEvent) => Promise<void>) | undefined;
  telemetry: ToolExecutionSpanWriter | undefined;
  options: ToolExecuteOptions | undefined;
  recordReadFileStateMetadata: ToolExecutionContext["recordReadFileStateMetadata"];
  recordFileMutation?: (mutation: { path: string; workspaceKey: string }) => void;
  recordReadFileStateInvalidation?: ToolExecutionContext["recordReadFileStateInvalidation"];
  recordSkillTelemetryMetadata: ToolExecutionContext["recordSkillTelemetryMetadata"];
  recordCapabilityDiscovery: ToolExecutionContext["recordCapabilityDiscovery"];
}): ToolExecutionContext {
  const {
    deps,
    canonicalToolCall,
    traceContext,
    traceId,
    turnId,
    abortSignal,
    emitEvent,
    telemetry,
    options,
    recordReadFileStateMetadata,
    recordReadFileStateInvalidation,
    recordSkillTelemetryMetadata,
  } = input;
  const model = options?.model ?? deps.model;
  const bashShellSelection = deps.getBashShellSelection?.() ?? deps.bashShellSelection;
  const embeddedSearchDecision = resolveEmbeddedSearchBranchCapability({
    bashAvailable: deps.registry.has("Bash"),
  });
  const workspaceRoot = deps.getWorkspaceRoot();
  const workspaceKey = deps.workspaceIdentity?.trim() || workspaceRoot;
  return {
    readBudget: options?.readBudget,
    sessionMemoryCommandId: options?.sessionMemoryCommandId,
    capabilityDiscovery: options?.capabilityRequest?.discovery,
    recordCapabilityDiscovery: input.recordCapabilityDiscovery,
    toolCallId: canonicalToolCall.id,
    telemetry,
    automationTurn: options?.automationTurn,
    automationId: options?.automationId,
    traceContext,
    traceId,
    spanId: traceContext.spanId,
    parentSpanId: traceContext.parentSpanId,
    abortSignal,
    backgroundTaskControlPort: deps.backgroundTaskControlPort,
    emitEvent,
    resolveProjectGitAccount: deps.resolveProjectGitAccount,
    executionPort: deps.executionPort,
    browserControlPort: deps.browserControlPort,
    browserDocumentationRoot: deps.browserDocumentationRoot,
    lspPort: deps.lspPort,
    fileSystemPort: deps.fileSystemPort,
    httpClientPort: deps.httpClientPort,
    imageProcessorPort: deps.imageProcessorPort,
    pdfDocumentPort: deps.pdfDocumentPort,
    videoProcessorPort: deps.videoProcessorPort,
    // 工具内部的模型请求默认把状态事件发进会话：deadline 暂停与 driver 相位都靠这条流。
    model: withDefaultToolModelStatusSink(
      model,
      createToolModelStatusSink({ emitEvent, sessionId: deps.sessionId, turnId, traceId }),
    ),
    subagentModelOverride: options?.subagentModelOverride,
    orchestration: options?.orchestration,
    embeddedSearch: {
      ...(deps.embeddedSearchBackend ? { backend: deps.embeddedSearchBackend } : {}),
      enabled: embeddedSearchDecision?.useEmbeddedSearchBranch ?? false,
      ...(deps.nativeSearchEnhancementsEnabled === false ? { findAndGrepEnabled: false } : {}),
    },
    ...(deps.webSearchFallback ? { webSearchFallback: deps.webSearchFallback } : {}),
    skillPort:
      canonicalToolCall.name === "Skill"
        ? restrictManualSkillPort(deps.skillPort, options?.manualSkillPolicy)
        : deps.skillPort,
    subagentPort: deps.subagentPort,
    coordinatorResponsePort: deps.coordinatorResponsePort,
    workflowSubmitPort: deps.workflowSubmitPort,
    workflowEscalatePort: deps.workflowEscalatePort,
    artifactStore: deps.artifactStore,
    automationPort: deps.automationPort,
    sessionStore: deps.sessionStore,
    sessionModePort: deps.sessionModePort,
    workflowPort: deps.workflowPort,
    dynamicWorkflowRunPort: deps.dynamicWorkflowRunPort,
    buildWorkflowSeedEvidence: deps.buildWorkflowSeedEvidence,
    workflowTemplateDirs: deps.workflowTemplateDirs,
    ...(options?.toolBatchWaveId ? { toolBatchWaveId: options.toolBatchWaveId } : {}),
    dynamicWorkflowSnippetPort: deps.dynamicWorkflowSnippetPort,
    modelCatalogPort: deps.modelCatalogPort,
    runtimeTaskRegistry: deps.runtimeTaskRegistry,
    hasPendingSteer: deps.hasPendingSteer,
    readFileState: deps.readFileState,
    resolveInvestigationReadScope: (reference) => {
      if (reference.projectMemberId && !deps.resolveProjectToolScope)
        throw new Error("Project member selector unavailable");
      const scope = deps.resolveProjectToolScope?.("Read", reference);
      if (reference.projectMemberId && scope === undefined)
        throw new Error("Project member selector unavailable");
      return {
        readFileState: scope?.readFileState ?? deps.readFileState,
        workingDirectory: scope?.getWorkingDirectory?.() ?? deps.getWorkingDirectory(),
        workspaceRoot: scope?.getWorkspaceRoot?.() ?? deps.getWorkspaceRoot(),
        workspaceIdentity:
          scope && Object.hasOwn(scope, "workspaceIdentity")
            ? scope.workspaceIdentity
            : deps.workspaceIdentity,
      };
    },
    recordFileMutation: (path) => input.recordFileMutation?.({ path, workspaceKey }),
    recordReadFileStateMetadata: (metadata) =>
      recordReadFileStateMetadata?.({ ...metadata, workspaceKey }),
    recordReadFileStateInvalidation,
    recordSkillTelemetryMetadata,
    bashShellSelection,
    setWorkingDirectory: deps.setWorkingDirectory,
    workingDirectory: deps.getWorkingDirectory(),
    workspaceRoot,
    cuaWorkspacePath: deps.cuaWorkspacePath ?? workspaceRoot,
    isManagedWorktree: deps.isManagedWorktree,
    workspaceIdentity: deps.workspaceIdentity,
    remoteSessionId: deps.remoteSessionId,
    lspMemberId: deps.directoryInstructionTarget?.memberId,
    clientMode: deps.clientMode,
    deliveryKind: deps.deliveryKind,
    memoryRoot: deps.getMemoryRoot?.(),
    memoryWorkspaceIdentity: deps.getMemoryWorkspaceIdentity?.(),
    selectMemoryCandidates: deps.selectMemoryCandidates,
    runtimeScope: deps.runtimeScope,
    providerVisibleToolNames: deps.registry
      .list()
      .filter((name) => deps.registry.getMetadata(name)?.providerVisible !== false),
    sessionId: deps.sessionId,
    turnId,
  };
}
