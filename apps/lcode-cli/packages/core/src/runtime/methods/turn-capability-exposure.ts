import {
  beginLocalTurnPreparation,
  CapabilityExposureModeSchema,
  TOOL_SEARCH_NAME,
  modelMessageContentToText,
  type ModelToolContract,
} from "@lcode/contracts";
import {
  CapabilityExposure,
  capabilityExposureApplicable,
  capabilityDiscoveryApplicable,
} from "../../tool/capability-exposure.js";
import { MAINTENANCE_TOOL } from "../../memory/explicit-maintenance-tool.js";
import { projectLearnMemoryTools } from "./learn-memory-tools.js";
import { toolSearchToolEntry } from "../../tool/handlers/tool-search.js";
import type { AgentRuntimeInternal } from "../internal.js";
import type { RegularTurnLoopState } from "./turn-loop-state.js";
import { buildTurnDisallowedTools, isAutomationMutationRestrictedTurn } from "./turn-loop-state.js";
import { turnCapabilityContextTools } from "./turn-capability-context.js";

/** 容量预检与实际请求共用同一工具投影，不能把隐藏的 MCP schema 算进首发预算。 */
export function projectTurnRequestTools(
  runtime: AgentRuntimeInternal,
  state: RegularTurnLoopState,
): ModelToolContract[] {
  // 群管理员协调轮使用整项 "*"。仅过滤工具列表时，full 模式仍会执行模型强行返回的调用。
  if (
    state.toolDisallowlist?.includes("*") ||
    state.orchestration?.proposing ||
    state.orchestration?.blocked
  ) {
    state.capabilityRequest = { tools: [], candidateCount: 0, admit: () => "not_exposed" };
    return [];
  }
  if (runtime.config.forkedParentContext) {
    // fork_context 子代理在 wire 请求层逐字节复用父会话已暴露的 tools Schema，
    // 禁用工具与写范围由 ToolExecutor 准入层拦截，确保前缀哈希在第 0 个 Token 处不失效。
    // maxTurns 常规收口步也保留 tools 前缀（配合 toolChoice="none" 禁调工具），仅在上限锁死或抢救重试步剥离。
    state.capabilityRequest = undefined;
    const stripTools =
      state.automationCreateLimitReached === true || state.maxTurnsWrapUpRescueActive === true;
    return stripTools ? [] : [...runtime.config.forkedParentContext.tools];
  }
  const disallowed = buildTurnDisallowedTools(state);
  const stripTools =
    state.automationCreateLimitReached === true || state.maxTurnsWrapUpRescueActive === true;
  const eligible = stripTools
    ? []
    : runtime.getTools(state.model).filter((tool) => !disallowed?.has(tool.name));
  if (state.memoryCommand?.kind === "learn") {
    state.capabilityRequest = projectLearnMemoryTools(
      runtime,
      eligible,
      state.memoryCommand.alternateMemoryRoot,
    );
    return state.capabilityRequest.tools;
  }
  if (state.memoryCommand) {
    const tools = eligible.filter((tool) => tool.name === MAINTENANCE_TOOL);
    const entry = runtime.registry.get(MAINTENANCE_TOOL);
    state.capabilityRequest = {
      tools,
      candidateCount: tools.length,
      explainRejection: () =>
        runtime.config.language?.startsWith("en")
          ? "Use only MemoryMaintenance for active memory. For the alternate location compare file names and sizes in alternateDiff only."
          : "本轮只使用 MemoryMaintenance 处理当前记忆。另一位置只按 alternateDiff 比对文件名和大小。",
      admit: (name) =>
        name === MAINTENANCE_TOOL && tools.length && runtime.registry.get(name) === entry
          ? undefined
          : "not_exposed",
    };
    return tools;
  }
  return projectTurnCapabilities(runtime, state, eligible, disallowed);
}

export function projectTurnCapabilities(
  runtime: AgentRuntimeInternal,
  state: RegularTurnLoopState,
  eligible: ModelToolContract[],
  disallowed: ReadonlySet<string> | null = buildTurnDisallowedTools(state),
): ModelToolContract[] {
  // 根因：full 暴露模式下仅过滤工具表而未挂 capabilityRequest.admit 时，模型强行返回
  // 非 "*" 禁用名单内的写工具或子代理调用仍会进入执行器。
  // 修复依据：只要本轮存在显式 disallowed 集合，在各早退分支统一保留 fail-closed admit 拦截。
  const disallowedFallback =
    disallowed && disallowed.size > 0
      ? {
          tools: eligible,
          candidateCount: eligible.length,
          admit: (name: string) =>
            disallowed.has("*") || disallowed.has(name) ? ("not_exposed" as const) : undefined,
        }
      : undefined;
  const mode = CapabilityExposureModeSchema.parse(runtime.config.capabilityExposure ?? "full");
  if (mode === "full") {
    state.capabilityRequest = disallowedFallback;
    return eligible;
  }
  const mcpOnly =
    !capabilityExposureApplicable(runtime.config) &&
    capabilityDiscoveryApplicable(runtime.config) &&
    eligible.some((tool) => runtime.registry.get(tool.name)?.metadata.mcpPresentation);
  if (
    (!capabilityExposureApplicable(runtime.config) && !mcpOnly) ||
    isAutomationMutationRestrictedTurn(state) ||
    state.capabilityExposureExcluded
  ) {
    state.capabilityRequest = disallowedFallback;
    return runtime.registry.get(TOOL_SEARCH_NAME) === toolSearchToolEntry &&
      eligible.some((tool) => tool.name === TOOL_SEARCH_NAME)
      ? eligible.filter((tool) => tool.name !== TOOL_SEARCH_NAME)
      : eligible;
  }
  if (mode === "grouped" && runtime.registry.get(TOOL_SEARCH_NAME) !== toolSearchToolEntry) {
    state.capabilityRequest = disallowedFallback;
    return eligible;
  }
  const finish = beginLocalTurnPreparation(
    state.turnTraceContext,
    "request_assembly",
    "capability_exposure",
  );
  try {
    if (!state.capabilityExposure) {
      state.capabilityExposure = new CapabilityExposure(runtime.registry);
      // 只恢复当前真实用户输入之后的结构化完成提示；不从工具显示文本或模型输出猜测。
      const entries = state.turnRequestState.entries;
      let lastUser = -1;
      for (let i = entries.length - 1; i >= 0; i--) {
        if (entries[i]?.metadata?.source === "real_user") {
          lastUser = i;
          break;
        }
      }
      if (lastUser >= 0)
        for (const entry of entries.slice(lastUser + 1)) {
          if (
            entry.kind !== "attachment" &&
            entry.message.role === "tool" &&
            entry.message.toolName === TOOL_SEARCH_NAME &&
            !entry.message.isError &&
            entry.metadata?.capabilityDiscovery
          ) {
            state.capabilityExposure.commit(entry.metadata.capabilityDiscovery);
          }
        }
    }
    const latestUser = state.turnRequestState.entries.findLast(
      (entry) => entry.kind !== "attachment" && entry.metadata?.source === "real_user",
    );
    const query =
      latestUser && latestUser.kind !== "attachment"
        ? modelMessageContentToText(latestUser.message.content)
        : (state.turnRecallQuery ?? state.input);
    const firstProjection = !state.capabilityRequest;
    state.capabilityRequest = state.capabilityExposure.project(
      eligible,
      query,
      mode,
      turnCapabilityContextTools(runtime, state),
      mcpOnly ? "mcp" : "all",
    );
    const diagnostic = {
      event: "capability.exposure.projected",
      mode,
      eligibleCount: eligible.length,
      candidateCount: state.capabilityRequest.candidateCount,
      exposedCount: state.capabilityRequest.tools.length,
    };
    if (state.modelStepCount === 0 && firstProjection)
      runtime.logger?.info("Capability request projection", diagnostic);
    else runtime.logger?.debug("Capability request projection", diagnostic);
    return state.capabilityRequest.tools;
  } finally {
    finish();
  }
}
