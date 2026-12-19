import {
  CoreErrorType,
  createCoreError,
  SessionEventType,
  type Model,
  type ModelSelection,
  type SessionEvent,
} from "@lcode/contracts";
import type { RuntimeTaskSnapshot } from "../../runtime-task/registry.js";
import { normalizeAgentProfiles } from "../../subagent/profile.js";
import type { AgentRuntime } from "../agent-runtime.js";
import { resolveAssignedSelection } from "../helpers/subagent-selection.js";
import type { AgentRuntimeInternal } from "../internal.js";
import type { AgentRuntimeDeps } from "../types.js";
import { findModelTargetIncompatibility } from "./model-failover-compatibility.js";

export interface OrchestratedSubagentCommand {
  agentId: string;
  childSessionId: string;
  expectedAttempt: string;
  commandId: string;
  action: "switch" | "retry" | "supplement" | "stop";
  selection?: ModelSelection;
  message?: string;
}

export interface ControlResult {
  agentId: string;
  childSessionId: string;
  attempt: string;
  status: "queued" | "resumed" | "switchPending" | "stopped";
}

export function createSubagentControl(
  owner: AgentRuntimeInternal,
  { resolveEffectiveModelSelection }: AgentRuntimeDeps,
) {
  return (command: OrchestratedSubagentCommand) =>
    controlOrchestratedSubagent.call(owner, command, resolveEffectiveModelSelection);
}

function reject(reason: string): never {
  throw createCoreError(CoreErrorType.ToolExecutionFailed, reason, { recoverable: true });
}

/** 在子运行时内核对当前历史所需的输入能力，控制端不接触子会话消息。 */
export function createAssignedTargetChecker(runtime: AgentRuntimeInternal) {
  return (currentModel: Pick<Model, "properties">, selection: ModelSelection, target?: Model) => {
    const model = target ?? runtime.failoverModelFactory?.({ selection });
    if (!model) reject("The selected model is unavailable");
    const reason = findModelTargetIncompatibility({
      currentModel,
      model,
      selection,
      entries: runtime.messageHistory.borrowReadOnlyRuntimeEntries(),
    });
    if (reason) reject(reason);
  };
}

function requireAttempt(owner: AgentRuntimeInternal, command: OrchestratedSubagentCommand) {
  const task = owner.runtimeTaskRegistry.get(command.agentId);
  if (
    !task?.orchestration ||
    task.type !== "local_agent" ||
    task.parentSessionId !== owner.sessionId ||
    owner.shuttingDown ||
    task.branchGeneration !== owner.branchGeneration ||
    task.agentId !== command.agentId ||
    !task.childSessionId ||
    task.childSessionId !== command.childSessionId ||
    !task.lifecycleId ||
    task.lifecycleId !== command.expectedAttempt
  ) {
    reject("The selected agent or execution attempt is no longer current");
  }
  return task;
}

// 只合并同一条控制命令的在途副本。执行归属由 registry 的生命周期标识裁决，完成后的幂等由 V4 命令层持有。
const pending = new WeakMap<AgentRuntimeInternal, Map<string, Promise<ControlResult>>>();
export async function controlOrchestratedSubagent(
  this: AgentRuntimeInternal,
  command: OrchestratedSubagentCommand,
  resolveSelection?: AgentRuntimeDeps["resolveEffectiveModelSelection"],
): Promise<ControlResult> {
  const actions = pending.get(this) ?? new Map<string, Promise<ControlResult>>();
  const key = JSON.stringify([
    command.commandId,
    command.agentId,
    command.childSessionId,
    command.expectedAttempt,
  ]);
  const active = actions.get(key);
  if (active) return active;
  pending.set(this, actions);
  const result = applyControl(this, command, resolveSelection);
  actions.set(key, result);
  try {
    return await result;
  } finally {
    actions.delete(key);
  }
}

async function applyControl(
  owner: AgentRuntimeInternal,
  command: OrchestratedSubagentCommand,
  resolveSelection?: AgentRuntimeDeps["resolveEffectiveModelSelection"],
): Promise<ControlResult> {
  const { action, agentId, childSessionId, expectedAttempt, commandId } = command;
  const original = requireAttempt(owner, command);
  const receipt = { agentId, childSessionId, attempt: expectedAttempt };
  if (action === "stop") {
    if (original.status !== "running") reject("This task is no longer running");
    const stopped = await owner.subagentPort?.stopTask?.(agentId, { expectedAttempt });
    if (!stopped || !["stopped", "killed", "cancelled"].includes(stopped.status)) {
      reject("The task finished before it could be stopped");
    }
    return { ...receipt, status: "stopped" };
  }
  const roster = await owner.config.subagents?.readLiveRoleRoster?.();
  const task = requireAttempt(owner, command);
  const currentRole = normalizeAgentProfiles(
    roster?.profiles ?? owner.config.subagents?.profiles ?? [],
  ).find((profile) => profile.name === task.agentType);
  if (
    !currentRole ||
    (task.orchestrationProfileId && task.orchestrationProfileId !== currentRole.agentStateId)
  ) {
    reject("The assigned role is no longer available");
  }
  const selection =
    command.selection && resolveAssignedSelection(command.selection, resolveSelection);
  if (task.orchestrationUnsafe && (selection || action === "retry")) {
    reject("A tool result is unknown. Inspect the existing changes before continuing");
  }
  if (action === "switch") {
    if (
      !selection ||
      task.status !== "running" ||
      !task.switchOrchestrationModel ||
      (await task.switchOrchestrationModel(selection, commandId)) !== "applied"
    ) {
      reject("The agent no longer has an active model execution");
    }
    return { ...receipt, status: "switchPending" };
  }
  const resume = task.status === "failed";
  const message = command.message?.trim();
  if (
    (!resume && (action !== "supplement" || task.status !== "running")) ||
    (action === "supplement" && (!message || selection)) ||
    !task.modelSelection
  ) {
    reject("The action does not match the current task state");
  }
  if (resume && task.orchestrationUnsafe) reject("Inspect unresolved tool effects before retrying");
  if (selection && task.orchestrationModelProperties && owner.failoverModelFactory) {
    const reason = findModelTargetIncompatibility({
      currentModel: { properties: task.orchestrationModelProperties },
      model: owner.failoverModelFactory({ selection }),
      selection,
      entries: [],
    });
    if (reason) reject(reason);
  }
  const result = await owner.subagentPort?.sendMessage?.(
    {
      sessionId: owner.sessionId,
      parentToolCallId: commandId,
      to: agentId,
      summary: task.description,
      message: resume
        ? [
            "Continue the original assigned task from its last confirmed result. Inspect current changes first. Never replay completed actions or actions with uncertain side effects.",
            message,
          ]
            .filter(Boolean)
            .join("\n")
        : message!,
      workingDirectory: owner.workingDirectory,
      workspaceRoot: owner.workspaceRoot,
      trace: task.traceContext ?? owner.rootTraceContext,
    },
    { orchestrationControl: { expectedAttempt, resume, selection } },
  );
  if (!result || result.status === "failed") reject(result?.error ?? "Could not reach this agent");
  return {
    ...receipt,
    attempt: owner.runtimeTaskRegistry.get(agentId)?.lifecycleId ?? expectedAttempt,
    status: resume ? "resumed" : "queued",
  };
}

/** 子任务自己持有切换策略。存活期内父 registry 只保留精确切换入口和副作用状态。 */
export function assignedChildControl(
  owner: AgentRuntimeInternal,
  agentId: string,
  model: Model,
  resolveSelection?: AgentRuntimeDeps["resolveEffectiveModelSelection"],
) {
  const registry = owner.runtimeTaskRegistry;
  const task = registry.get(agentId);
  const started = new Set<string>();
  const update = (patch: Partial<RuntimeTaskSnapshot>) => {
    registry.update(agentId, (current) =>
      current.lifecycleId === task?.lifecycleId ? { ...current, ...patch } : current,
    );
  };
  const unsafe = () => update({ orchestrationUnsafe: true });
  return {
    unsafe,
    observe(event: SessionEvent) {
      const id = (event.payload as { toolCallId?: string })?.toolCallId;
      if (!id) return;
      if (event.type === SessionEventType.ToolCallStarted) started.add(id);
      if (
        event.type === SessionEventType.ToolCallResult ||
        event.type === SessionEventType.ToolCallError
      )
        started.delete(id);
    },
    attach(child: AgentRuntime) {
      if (task?.orchestrationModelProperties && task.modelSelection) {
        child.checkAssignedModelTarget(
          { properties: task.orchestrationModelProperties },
          task.modelSelection,
          model,
        );
      }
      update({
        orchestrationModelProperties: model.properties,
        switchOrchestrationModel: async (requested, commandId) => {
          const foregroundExecutionId = child.getActiveForegroundExecutionId();
          const current = registry.get(agentId);
          if (
            !foregroundExecutionId ||
            current?.orchestrationUnsafe ||
            current?.lifecycleId !== task?.lifecycleId ||
            current?.status !== "running"
          )
            return "stale";
          const selection = resolveAssignedSelection(requested, resolveSelection);
          child.checkAssignedModelTarget(
            { properties: current.orchestrationModelProperties ?? model.properties },
            selection,
          );
          return child.setExecutionFailoverTarget({
            modelSelection: selection,
            sourceCommandId: commandId,
            observedTargets: { foregroundExecutionId, backgroundWorkIds: [] },
            traceContext: current.traceContext ?? owner.rootTraceContext,
          });
        },
      });
    },
    detach() {
      if (started.size) unsafe();
      update({ switchOrchestrationModel: undefined });
    },
  };
}
