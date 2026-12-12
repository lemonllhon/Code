import { resolve } from "node:path";
import type { WorktreeResolvePreparation } from "@lcode/shared";
import type { WorktreeBinding } from "../contract.js";
import type { WorktreePreparationRequest } from "../ownedBindingContract.js";
import type { WorktreeContext } from "./ports.js";
import { assertPreparationActive, preparationProgress } from "./preparation.js";

function decisionHistory(binding: WorktreeBinding, outcome: "replaced" | "failed") {
  const recovery = binding.recovery;
  const decision = recovery?.decision;
  if (!recovery || !decision) return recovery?.history;
  return [
    ...(recovery.history ?? []),
    {
      issueRevision: recovery.issueRevision,
      decisionId: decision.id,
      action: decision.action,
      sessionId: decision.sessionId,
      outcome,
      at: new Date().toISOString(),
    },
  ].slice(-32);
}

export function preparationIssue(binding: WorktreeBinding, error: unknown): WorktreeBinding {
  const message = (error instanceof Error ? error.message : String(error)).slice(-8192);
  const kind = !binding.creationReceipt
    ? "checkout"
    : /from lock file|lock.?file.*(?:sync|mismatch)|EUSAGE/i.test(message)
      ? "lockfile"
      : binding.preparation?.runtimeError?.code === "tool-unavailable"
        ? "tools"
        : binding.environmentPolicy === "managed"
          ? "environment"
          : "setup";
  return {
    ...binding,
    status: "failed",
    error: message,
    recovery: {
      version: 1,
      environmentStatus: "needsDecision",
      issueRevision: (binding.recovery?.issueRevision ?? 0) + 1,
      issue: { kind, message },
      history: decisionHistory(binding, "failed"),
    },
  };
}

export function createPreparationRecovery(
  context: WorktreeContext,
  prepare: (request: WorktreePreparationRequest) => Promise<WorktreeBinding>,
  ready: (binding: WorktreeBinding) => Promise<void>,
  assertRepairStopped: (binding: WorktreeBinding) => Promise<void>,
) {
  const { store } = context;
  const resume = async (binding: WorktreeBinding, commands?: string[]) => {
    const plan = await store.readPreparationPlan(binding.id);
    if (!plan)
      throw new Error("Preparation plan is missing; cannot reconstruct the original owner");
    return {
      binding,
      plan: { ...plan, retrySetup: true, ...(commands ? { setupCommands: commands } : {}) },
    };
  };
  return async (request: WorktreeResolvePreparation): Promise<WorktreeBinding> => {
    const selected = await store.lock(request.bindingId, async () => {
      let binding = await store.readBinding(request.bindingId);
      if (!binding?.recovery)
        throw new Error("Preparation decisions are unavailable for this binding");
      const key = (path: string, identity?: string) => identity?.trim() || resolve(path);
      if (
        key(request.workspacePath, request.workspaceIdentity) !==
          key(binding.originalWorkspacePath, binding.originalWorkspaceIdentity) ||
        resolve(request.workspacePath) !== resolve(binding.originalWorkspacePath)
      )
        throw new Error("Preparation decision scope mismatch");
      await assertPreparationActive(context, binding);
      if (!["failed", "preparing", "ready"].includes(binding.status))
        throw new Error("Preparation decision is blocked by a lifecycle operation");
      const recovery = binding.recovery;
      if (request.issueRevision !== recovery.issueRevision)
        throw new Error("Stale preparation issue; refresh before deciding");
      const previous = recovery.decision;
      const repairAction = ["verify", "claimRepair", "repairFailed"].includes(request.action);
      if (repairAction) {
        if (previous?.id !== request.decisionId || previous.action !== "repair")
          throw new Error("Repair decision no longer owns this issue");
        if (previous.sessionId && previous.sessionId !== request.repairSessionId)
          throw new Error("Repair decision belongs to another session");
        if (request.action === "verify" && !previous.sessionId)
          throw new Error("Repair session must claim its decision before verification");
        if (previous.completed) return { binding };
        if (request.action === "verify" && recovery.environmentStatus === "verifying")
          return resume(binding);
        if (recovery.environmentStatus !== "repairing")
          throw new Error("Repair decision is already verifying");
        await ready(binding);
        if (request.action === "repairFailed") {
          await assertRepairStopped(binding);
          binding = preparationIssue(
            binding,
            request.instructions || "AI repair stopped or failed; choose how to continue",
          );
        } else {
          binding = {
            ...binding,
            recovery: {
              ...recovery,
              environmentStatus: request.action === "verify" ? "verifying" : "repairing",
              decision: { ...previous, sessionId: request.repairSessionId },
            },
          };
        }
      } else {
        if (previous?.id === request.decisionId) {
          if (
            previous.action !== request.action ||
            previous.instructions !== request.instructions ||
            JSON.stringify(previous.setupCommands) !== JSON.stringify(request.setupCommands)
          )
            throw new Error("Preparation decision id reused with different content");
          if (
            previous.action === "retry" &&
            !previous.completed &&
            recovery.environmentStatus === "verifying"
          )
            return resume(binding, previous.setupCommands);
          return { binding };
        }
        if (request.expectedDecisionId !== previous?.id)
          throw new Error("Stale preparation decision; refresh before choosing another option");
        if (["repairing", "verifying", "preparing"].includes(recovery.environmentStatus))
          throw new Error("Another preparation decision is active");
        if (!recovery.issue || recovery.environmentStatus === "ready")
          throw new Error("Preparation has no unresolved issue");
        if (request.action === "continueLocal" && binding.environmentPolicy === "managed")
          throw new Error("Managed preparation cannot continue as local");
        if (["repair", "continueLocal"].includes(request.action)) {
          if (!binding.creationReceipt)
            throw new Error("Checkout is not created; retry creation first");
          await ready(binding);
        }
        const status =
          request.action === "repair"
            ? "repairing"
            : request.action === "retry"
              ? "verifying"
              : request.action === "continueLocal"
                ? "ready"
                : "deferred";
        binding = {
          ...binding,
          recovery: {
            ...recovery,
            environmentStatus: status,
            history: decisionHistory(binding, "replaced"),
            ...(request.action === "continueLocal" ? { dependenciesUnverified: true } : {}),
            decision: {
              id: request.decisionId,
              action: request.action as "repair" | "retry" | "defer" | "continueLocal",
              instructions: request.instructions,
              ...(request.setupCommands ? { setupCommands: request.setupCommands } : {}),
              completed: !["repair", "retry"].includes(request.action),
            },
          },
        };
        if (request.action === "continueLocal") {
          // 用户只跳过当前 checkout 的 setup；不切回源目录、不改变托管策略，也不伪造安装成功。
          binding = { ...binding, status: "ready", error: undefined };
          binding = await preparationProgress(
            context,
            binding,
            "ready",
            "Continuing locally without completing setup, as requested.\n",
          );
        }
      }
      binding = { ...binding, updatedAt: new Date().toISOString() };
      await store.saveBinding(binding);
      if (request.action !== "retry" && request.action !== "verify") return { binding };
      return resume(binding, request.setupCommands);
    });
    // 先提交决策再运行准备；用户等待时不持有目录 writer，验证沿原 owner 的唯一写入路径执行。
    return "plan" in selected
      ? prepare(selected.plan)
      : ((await store.readBinding(request.bindingId)) ?? selected.binding);
  };
}

export function createCancelledWorktreeResumer(
  context: WorktreeContext,
  prepare: (request: WorktreePreparationRequest) => Promise<WorktreeBinding>,
) {
  const { store } = context;
  const key = (path: string, identity?: string) => identity?.trim() || resolve(path);
  return async (request: {
    workspacePath: string;
    workspaceIdentity?: string;
    bindingId: string;
  }): Promise<WorktreeBinding> => {
    const binding = await store.readBinding(request.bindingId);
    if (!binding) throw new Error("Worktree binding not found");
    if (
      key(request.workspacePath, request.workspaceIdentity) !==
        key(binding.originalWorkspacePath, binding.originalWorkspaceIdentity) ||
      resolve(request.workspacePath) !== resolve(binding.originalWorkspacePath)
    ) {
      throw new Error("Preparation resume scope mismatch");
    }
    if (binding.external) throw new Error("External worktrees do not run preparation");
    if (binding.ownerRef?.kind === "executionSet") {
      throw new Error("Execution set members must be resumed through their execution set");
    }
    if (
      ["deleting", "deleted", "archiving", "archived", "restoring", "updating"].includes(
        binding.status,
      )
    ) {
      throw new Error("Worktree has a pending lifecycle operation; finish it before continuing");
    }
    if (binding.status === "ready") return binding;
    const savedPlan = await store.readPreparationPlan(binding.id);
    const plan: WorktreePreparationRequest = savedPlan
      ? {
          ...savedPlan,
          retrySetup: true,
          cancel: undefined,
          checkoutOnly: undefined,
          resumeBindingId: binding.id,
        }
      : {
          workspacePath: binding.originalWorkspacePath,
          ...(binding.originalWorkspaceIdentity
            ? { workspaceIdentity: binding.originalWorkspaceIdentity }
            : {}),
          ...(binding.projectId ? { projectId: binding.projectId } : {}),
          ...(binding.taskId ? { taskId: binding.taskId } : {}),
          requestId: binding.requestId,
          ...(binding.ownerRef ? { ownerRef: binding.ownerRef } : {}),
          ...(binding.creationRequest ? { creationRequest: binding.creationRequest } : {}),
          ...(binding.environmentPolicy ? { environmentPolicy: binding.environmentPolicy } : {}),
          ...(binding.recovery?.version ? { recoveryVersion: binding.recovery.version } : {}),
          setupCommands: binding.setup?.commands ?? [],
          copyIgnoredPaths: binding.setup?.copyIgnoredPaths ?? [],
          retrySetup: true,
          resumeBindingId: binding.id,
        };
    return prepare(plan);
  };
}
