import { resolveEmbeddedSearchBranchCapability } from "../../embedded-search/capability.js";
import { isToolNameDisallowed } from "../../tool/tool-visibility.js";
import type { ModelToolContract } from "../deps.js";
import {
  resolveBuiltInToolAllowlist,
  resolveRuntimeDisallowedTools,
  resolveRuntimeDynamicWorkflowToolsIncluded,
} from "../helpers/tool-allowlist.js";
import type { AgentRuntimeInternal } from "../internal.js";
import { registerBuiltInTools } from "../deps.js";
import { capabilityDiscoveryApplicable } from "../../tool/capability-exposure.js";

export function resolveRuntimeEmbeddedSearchEnabled(runtime: AgentRuntimeInternal): boolean {
  if (runtime.projectContextForTools?.members.some((member) => member.routeToken)) return false;
  const builtInToolAllowlist = resolveBuiltInToolAllowlist(runtime.config);
  const decision = resolveEmbeddedSearchBranchCapability({
    bashAvailable:
      (builtInToolAllowlist === undefined || builtInToolAllowlist.includes("Bash")) &&
      !isToolNameDisallowed("Bash", runtime.config.toolDisallowlist),
  });
  return decision.useEmbeddedSearchBranch;
}

export function resolveRuntimeLspEnabled(runtime: AgentRuntimeInternal): boolean {
  const local = (root: string) =>
    Boolean(runtime.lspPort && (runtime.lspPort.availableFor?.(root) ?? true));
  const scope = runtime.projectContextForTools;
  if (!scope) return local(runtime.workspaceRoot);
  if (scope.members.some((member) => member.routeToken))
    return runtime.projectLspAvailable === true;
  return scope.members.some((member) => local(member.workspacePath));
}

export function refreshBranchAwareBuiltInTools(runtime: AgentRuntimeInternal): void {
  const embeddedSearchEnabled = resolveRuntimeEmbeddedSearchEnabled(runtime);
  // 搜索封装不代表 Shell 支持 POSIX 通配符；必须保留原生范围搜索入口。
  runtime.cachedTools = null;
  registerBuiltInTools(runtime.registry, {
    resolveGitAccount: runtime.resolveGitAccount,
    bashTimeoutPolicy: runtime.config.bashTimeoutPolicy,
    includeLsp: resolveRuntimeLspEnabled(runtime),
    includeSkill: Boolean(runtime.skillPort),
    includeToolSearch:
      runtime.config.capabilityExposure === "grouped" &&
      capabilityDiscoveryApplicable(runtime.config),
    includeAgent: Boolean(runtime.subagentPort),
    embeddedSearchEnabled,
    // 本函数是**第二个**
    // 省略是安全的；但动态工作流灰度门的极性相反——「缺席即开启」，省略等于把首次装配剃掉的
    // 十个工具在 shell 快照初始化时原样加回来（registry.register 会覆盖同名项，
    // silentDuplicateWarnings 还把告警吞掉，所以全程无声）。推导因此必须与 runtime-tools.ts
    // 共用同一个 helper，不能在这里重写一遍判断。
    includeDynamicWorkflow: resolveRuntimeDynamicWorkflowToolsIncluded(runtime.config),
    agentProfiles: runtime.config.subagents?.profiles,
    allowedTools: resolveBuiltInToolAllowlist(runtime.config),
    disallowedTools: resolveRuntimeDisallowedTools(runtime.config),
    silentDuplicateWarnings: true,
  });
}

export function filterEmbeddedSearchRuntimeVisibleTools(
  runtime: AgentRuntimeInternal,
  tools: ModelToolContract[],
): ModelToolContract[] {
  return tools;
}
