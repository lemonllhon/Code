import type { TraceContext } from "@lcode/contracts";
import type { AgentRuntimeInternal } from "../internal.js";
import type { RuntimeModelFactoryInput } from "../types.js";

/** 辅助调用可能与主 turn 并发；冻结同一 owner 的快照，不能改写主 turn 的 config。 */
export async function workspaceExecutionPolicy(
  runtime: AgentRuntimeInternal,
  trace: TraceContext,
  signal?: AbortSignal,
): Promise<
  Pick<
    RuntimeModelFactoryInput,
    "executionPolicyDefaults" | "privacyProtectionEnabled" | "executionScope"
  >
> {
  signal?.throwIfAborted();
  const preferences = runtime.resolveSessionProviderPolicy
    ? await runtime.resolveSessionProviderPolicy(trace)
    : {
        policy: runtime.config.providerExecutionPolicy,
        privacyProtectionEnabled: runtime.config.privacyProtectionEnabled === true,
      };
  signal?.throwIfAborted();
  const scope = {
    lifetime: "request" as const,
    requestId: crypto.randomUUID(),
    sessionId: runtime.sessionId,
    workspaceIdentity: runtime.config.workspaceIdentity?.trim() || runtime.workspaceRoot,
    remoteSessionId: runtime.config.remoteSessionId,
    branchGeneration: runtime.branchGeneration,
  };
  const policy = structuredClone(preferences.policy),
    enabled = preferences.privacyProtectionEnabled;
  return {
    executionPolicyDefaults: () => policy,
    privacyProtectionEnabled: () => enabled,
    executionScope: () => scope,
  };
}
