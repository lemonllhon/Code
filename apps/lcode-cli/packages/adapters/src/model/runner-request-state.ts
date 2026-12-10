import type { Logger, ModelStatusSink, PhysicalRequestAccountingPort } from "@lcode/contracts";
import type { EnvRecord } from "./model-execution.js";
import type { ResolvedAiSdkModelRetryOptions } from "./retry-policy.js";
import type { DeferredRetryYieldGate } from "./runner-failover-yield.js";
import type {
  AiSdkModelRuntime,
  AiSdkModelTextRequest,
  ResolveRunnerModel,
  ResolvedAiSdkModel,
} from "./runner-runtime.js";

export interface ModelRunnerInput {
  debugDir?: string;
  env: EnvRecord;
  logger?: Logger;
  request: AiSdkModelTextRequest;
  resolveModel: ResolveRunnerModel;
  resolved: ResolvedAiSdkModel;
  retry: ResolvedAiSdkModelRetryOptions;
  runtime: AiSdkModelRuntime;
  statusSink?: ModelStatusSink;
  physicalRequestAccounting?: PhysicalRequestAccountingPort;
  modelIoFullRetentionEnabled: boolean;
}

// 一个逻辑请求只有 runner 持有这份状态；helper 借用相应字段，不复制历史或 retry gate。
export interface ModelRunnerRetryState {
  requestMessages: AiSdkModelTextRequest["messages"];
  signatureRepairAttempted: boolean;
  fallbackSpeed?: string;
  fallbackOutputTokens?: number;
  emptyCompletionRetryCount: number;
  pendingRetryYield: DeferredRetryYieldGate | undefined;
}

export function compatibilityRetryCount(
  state: Pick<
    ModelRunnerRetryState,
    "signatureRepairAttempted" | "fallbackSpeed" | "fallbackOutputTokens"
  >,
): number {
  return (
    Number(state.signatureRepairAttempted) +
    Number(state.fallbackSpeed !== undefined) +
    Number(state.fallbackOutputTokens !== undefined)
  );
}

export function createLogicalAttemptRequest(
  request: AiSdkModelTextRequest,
  retry: ModelRunnerRetryState,
): AiSdkModelTextRequest {
  return {
    ...request,
    messages: retry.requestMessages,
    selectedSpeed: retry.fallbackSpeed ?? request.selectedSpeed,
    maxOutputTokens: retry.fallbackOutputTokens ?? request.maxOutputTokens,
  };
}
