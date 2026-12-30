import { OrchestrationController } from "../../tool/orchestration.js";
import { parseSessionMemoryCommand } from "../helpers/commands.js";
import { isGptImageModelId } from "@lcode/shared/model-config";
import type { MessageId, Model, SessionEvent, TraceContext, TraceId, TurnId } from "../deps.js";
import { TurnMachineImpl } from "../deps.js";
import type { AgentRuntimeInternal } from "../internal.js";
import type { ActiveTurnSteeringState, ExecuteTurnOptions } from "../types.js";
import {
  executionModelSelectionIdentity,
  modelSelectionFromModel,
} from "./model-failover-router.js";
import { resolveTurnRecallQuery, type RegularTurnLoopState } from "./turn-loop-state.js";
import { hydrateTurnRequestStateWithLiveOverlays } from "./turn-live-overlay-cache.js";
import { updateForegroundModelSelection } from "./turn-model.js";
import { collectManualSkillReferences } from "./turn-skill-access.js";

export function createRegularTurnLoopState(
  this: AgentRuntimeInternal,
  context: {
    activeTurn: ActiveTurnSteeringState;
    admittedModel: Model | undefined;
    admittedOutputStyle: AgentRuntimeInternal["config"]["outputStyle"];
    displayInput: string;
    hasAttachments?: boolean;
    events: SessionEvent[];
    input: string;
    options: ExecuteTurnOptions | undefined;
    submissionModel: Model | undefined;
    traceId: TraceId;
    turnAbortSignal: AbortSignal;
    turnId: TurnId;
    turnMachine: TurnMachineImpl;
    turnTraceContext: TraceContext;
    userMessageId: MessageId;
  },
): RegularTurnLoopState {
  const {
    activeTurn,
    admittedModel,
    admittedOutputStyle,
    displayInput,
    events,
    input,
    options,
    submissionModel,
    traceId,
    turnAbortSignal,
    turnId,
    turnMachine,
    turnTraceContext,
    userMessageId,
  } = context;
  this.messageHistory.setCacheMiss();
  const loopModel = submissionModel ?? admittedModel;
  if (!loopModel) {
    throw new Error("Turn model was not created before execution");
  }
  const executionSelection = modelSelectionFromModel(loopModel);
  if (this.activeForegroundExecution) {
    updateForegroundModelSelection(this.activeForegroundExecution, executionSelection);
  }
  const memoryCommand = parseSessionMemoryCommand(input, options);
  const turnRecallQuery =
    memoryCommand?.kind === "learn" ? undefined : resolveTurnRecallQuery(displayInput, options);
  const hydratedTurnRequest = hydrateTurnRequestStateWithLiveOverlays(this);
  if (options?.toolDisallowlist?.length) {
    activeTurn.toolDisallowlist = [...options.toolDisallowlist];
  }
  return {
    foregroundExecutionId: this.activeForegroundExecution?.foregroundExecutionId,
    orchestration: options?.intent?.orchestration
      ? new OrchestrationController(options.intent.orchestration)
      : undefined,
    promptInstruction: options?.intent?.promptInstruction,
    promptPolicy: {
      selection:
        options?.intent?.promptInstruction?.selection ??
        options?.intent?.modelSelection ??
        executionSelection,
    },
    capabilityExposureExcluded: options?.inputVisibility === "model-only",
    activeTurn,
    ...(options?.automationId ? { automationId: options.automationId } : {}),
    anomalyWarningsInjected: 0,
    backgroundSubagentResultConsumed: options?.backgroundSubagentResultConsumed === true,
    workflowResultConsumed: options?.workflowResultConsumed === true,
    memoryCommand,
    currentUserMessageId: userMessageId,
    events,
    executionFailoverVisitedModels: new Set([executionModelSelectionIdentity(executionSelection)]),
    executionFailoverTransitionCount: 0,
    executionFailoverAutomaticTransitionCount: 0,
    executionFailoverUnsafePolicies: new Set(),
    input,
    ...(isGptImageModelId(loopModel.modelId) && turnRecallQuery && !context.hasAttachments
      ? { imageGeneration: { prompt: displayInput, model: loopModel } }
      : {}),
    memoryRecallAttempted: false,
    sessionHistoryRecallAttempted: false,
    ...(turnRecallQuery ? { turnRecallQuery } : {}),
    manualSkillReferences:
      options?.inputPresentation && options.inputPresentation !== "user_steer"
        ? []
        : collectManualSkillReferences(
            turnRecallQuery && displayInput.slice(0, options?.epilogueStart),
            options?.displayInput !== undefined ? input : undefined,
          ),
    modelResponse: "",
    model: loopModel,
    ...(options?.modelExecution?.requestDependencies === undefined
      ? {}
      : { modelRequestDependencies: options.modelExecution.requestDependencies }),
    ...(options?.modelExecution?.selectionScope === "execution"
      ? { modelSelectionScope: "execution" as const }
      : {}),
    ...(options?.modelExecution?.subagents && options.intent?.modelSelection
      ? {
          subagentModelOverride: {
            selection: options.intent.modelSelection,
            requestDependencies: options.modelExecution.requestDependencies,
            background: options.modelExecution.subagents.background,
          },
        }
      : {}),
    modelStepCount: 0,
    historyRoundCount: 0,
    reactiveCompactAttemptedInCurrentModelStep: false,
    repeatedToolCallSignature: undefined,
    repeatedToolCallStreakCount: 0,
    stopHookContinuationCount: 0,
    streamRecoveryRetryCount: 0,
    tokenCount: 0,
    toolCallCount: 0,
    turnRequestState: {
      branchGeneration: this.branchGeneration,
      // Turn 只借一次 canonical 成员集合，之后由显式 commit 推进；跨轮实时 overlay 仅按原锚点回挂到
      // live provider projection，不写入 MessageHistory、持久化事件或压缩摘要。
      entries: hydratedTurnRequest.entries,
      ...(hydratedTurnRequest.carriedOverlayEntries
        ? { carriedOverlayEntries: hydratedTurnRequest.carriedOverlayEntries }
        : {}),
      outputTokenContinuationCount: 0,
    },
    toolDisallowlist: options?.toolDisallowlist,
    traceId,
    turnAbortSignal,
    turnId,
    turnMachine,
    turnOutputStyle: admittedOutputStyle,
    turnTraceContext,
    userMessageId,
  };
}
