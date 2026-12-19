import {
  CoreErrorType,
  ModelRetryBudget,
  createCoreError,
  getCurrentModelInvocationContext,
  type Model,
  type ModelInvocationContext,
} from "@lcode/contracts";
import { idleCompactAdmission } from "../../compact/background-admission.js";
import { withModelInvocationContext } from "../../model-invocation-context.js";
import type { AgentRuntimeInternal } from "../internal.js";
import type { RuntimeModelFactory, RuntimeModelFactoryInput } from "../types.js";
import { resolveModelRetryBudgetFromTaskType } from "./model-request-session-type.js";

export { withModelInvocationContext };

export function createRuntimeModel(
  runtime: AgentRuntimeInternal,
  input: Omit<RuntimeModelFactoryInput, "selection"> & {
    rawModelFactory?: RuntimeModelFactory;
    selection: RuntimeModelFactoryInput["selection"] | undefined;
  },
): Model {
  // 未绑定 Session 可恢复历史；仅在执行入口拒绝缺失选择，Factory 契约仍严格。
  if (!input.selection) {
    throw createCoreError(CoreErrorType.ConfigurationError, "Select a model before continuing", {
      recoverable: true,
    });
  }
  return withRuntimeInvocationLayer(
    runtime,
    (input.rawModelFactory ?? runtime.modelFactory)({
      selection: input.selection,
      executionPolicyDefaults:
        input.executionPolicyDefaults ?? (() => runtime.config.providerExecutionPolicy),
      privacyProtectionEnabled:
        input.privacyProtectionEnabled ?? (() => runtime.config.privacyProtectionEnabled === true),
      executionScope:
        input.executionScope ??
        (() => ({
          sessionId: runtime.sessionId,
          workspaceIdentity: runtime.config.workspaceIdentity?.trim() || runtime.workspaceRoot,
          remoteSessionId: runtime.config.remoteSessionId,
          branchGeneration: runtime.branchGeneration,
        })),
      requestDependencies: input.requestDependencies,
      outputTokenProbe: input.outputTokenProbe,
    }),
  );
}

/**
 * runtime 层调用上下文。
 *
 * 准入端口与重试预算回答的是「谁在调」（这个 runtime 归哪个治理器管、允许多少次重试），不是
 * 「为什么调」（agent step / web_search / compact / title）。设计缺口：它们若只在 turn step
 * 的调用上下文里注入，WebSearch / WebFetch 处理 / 压缩 / 标题 sidecar 等九处只设「为什么调」的
 * 调用点全部绕过了闸门——实测场景下治理器看不见三分之二的 429。现在这两个字段在句柄
 * 工厂绑定一次；`withModelInvocationContext` 的合并顺序让本层压过调用层，没有逐调用退出口：
 * 想不受闸门约束的 runtime 本来就不带准入端口。
 */
function withRuntimeInvocationLayer(runtime: AgentRuntimeInternal, model: Model): Model {
  const layer: ModelInvocationContext = {
    modelRetryBudget:
      runtime.config.subagentRequestRetries === undefined
        ? resolveModelRetryBudgetFromTaskType(runtime.config.taskType)
        : runtime.config.subagentRequestRetries === 0
          ? ModelRetryBudget.SingleAttempt
          : { maxAttempts: runtime.config.subagentRequestRetries + 1 },
    ...(runtime.modelRequestAdmission === undefined
      ? {}
      : { modelRequestAdmission: runtime.modelRequestAdmission }),
  };
  return withModelInvocationContext(model, () => {
    const current = getCurrentModelInvocationContext();
    if (current?.outputTokenProbe)
      return { ...layer, modelRetryBudget: ModelRetryBudget.SingleAttempt };
    // 根因：后台 project_memory_extract 此前继承默认 11 次重试预算，遇 429 时连续退避 120s 直至触发 request_timeout 并加剧前台限流争用。
    // 修复依据：与后台自动压缩一致，后台记忆提取绑定 SingleAttempt 与空闲准入，遇限流立即让路，保留证据游标供后续空闲轮次重试。
    const isBackgroundSidecar =
      (current?.modelCall?.operation === "context_compaction" &&
        current.modelCall.attributes?.backgroundCandidate === true) ||
      current?.modelCall?.operation === "project_memory_extract";
    return isBackgroundSidecar
      ? {
          ...layer,
          modelRetryBudget: ModelRetryBudget.SingleAttempt,
          ...(runtime.modelRequestAdmission
            ? { modelRequestAdmission: idleCompactAdmission(runtime.modelRequestAdmission) }
            : {}),
        }
      : layer;
  });
}
