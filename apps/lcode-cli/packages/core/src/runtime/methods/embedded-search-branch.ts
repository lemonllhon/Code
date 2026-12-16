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
    // 热读时专业角色由每轮清单提供，避免工具描述保留启动时的旧团队。
    agentProfiles: runtime.config.subagents?.readLiveRoleRoster
      ? undefined
      : runtime.config.subagents?.profiles,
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

/**
 * 根因：Host 下发 process/lspConfigChanged 时，此前仅刷新 LiveUserLsp 策略而未同步运行态工具表，
 * 导致正在进行的会话在授权变化后不能即时增删 LSP 工具。
 * 修复依据：仅在 LSP 实际可用性发生翻转时刷新内置工具表（保持未变化时的前缀缓存稳定），
 * 多项目路由场景同步重探目标 capabilities。
 */
export async function syncLspToolAvailability(
  this: AgentRuntimeInternal,
  signal?: AbortSignal,
): Promise<void> {
  if (!this.registry || signal?.aborted) return;
  const scope = this.projectContextForTools;
  if (scope?.members.some((member) => member.routeToken)) {
    if (!this.probeProjectLsp) return;
    const probeSignal = signal ?? new AbortController().signal;
    try {
      const available = await this.probeProjectLsp(scope, probeSignal);
      if (probeSignal.aborted || this.projectContextForTools !== scope) return;
      this.projectLspAvailable = available;
    } catch {
      return;
    }
  }
  const allowlist = resolveBuiltInToolAllowlist(this.config);
  const disallowed = resolveRuntimeDisallowedTools(this.config);
  const policyPermitsLsp =
    (allowlist === undefined || allowlist.includes("LSP")) &&
    !isToolNameDisallowed("LSP", disallowed);
  const desired = policyPermitsLsp && resolveRuntimeLspEnabled(this);
  if (this.registry.has("LSP") !== desired) {
    refreshBranchAwareBuiltInTools(this);
  }
}
