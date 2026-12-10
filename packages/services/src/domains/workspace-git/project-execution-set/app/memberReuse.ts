import {
  resolveWorkspaceKey,
  executionSetRepositoryPlans,
  executionSetResourcePlans,
  type ExecutionSetSnapshot,
} from "@lcode/shared";
import type {
  WorktreeMemberReuse,
  WorktreeBinding,
} from "#src/domains/workspace-git/worktree/contract.js";
import type { ExecutionSetPorts } from "./ports.js";

/** 原工作集拥有成员会话；先持有 set 锁再登记 alias，避免与归档/删除反向取锁。 */
export function createMemberReuse(
  ports: ExecutionSetPorts,
  save: (snapshot: ExecutionSetSnapshot) => Promise<ExecutionSetSnapshot>,
): WorktreeMemberReuse {
  const read = async (binding: WorktreeBinding, active = false) => {
    const owner = binding.ownerRef;
    if (owner?.kind !== "executionSet") throw new Error("Not an execution set member");
    const snapshot = await ports.store.read(owner.executionSetId);
    if (
      !snapshot ||
      snapshot.status !== "ready" ||
      snapshot.deletedAt ||
      snapshot.deletion ||
      snapshot.projectUpdate
    )
      throw new Error("Execution set is not ready for member execution");
    const plan = (
      active ? executionSetRepositoryPlans(snapshot) : executionSetResourcePlans(snapshot)
    ).find((plan) => plan.id === owner.repositoryId);
    if (
      !plan ||
      plan.bindingId !== binding.id ||
      plan.commonDirectory !== binding.commonDirectory ||
      plan.repositoryRoot !== binding.repositoryRoot
    )
      throw new Error("Execution set member binding mapping changed");
    return snapshot;
  };
  return {
    assert: async (binding) => {
      await read(binding);
    },
    admit: async (request, binding, register) => {
      if (binding.ownerRef?.kind !== "executionSet") throw new Error("Not an execution set member");
      return ports.store.lock(binding.ownerRef.executionSetId, async () => {
        let snapshot = await read(binding, true);
        if (
          resolveWorkspaceKey(request) !==
          resolveWorkspaceKey({
            workspacePath: binding.originalWorkspacePath,
            workspaceIdentity: binding.originalWorkspaceIdentity,
          })
        )
          throw new Error("Member reuse scope does not match the original workspace");
        const memberScope = {
          workspacePath: binding.originalWorkspacePath,
          ...(binding.originalWorkspaceIdentity
            ? { workspaceIdentity: binding.originalWorkspaceIdentity }
            : {}),
        };
        const existing = snapshot.sessions.find((session) => session.sessionId === request.taskId);
        if (
          existing &&
          (existing.memberBindingId !== binding.id ||
            !existing.memberScope ||
            resolveWorkspaceKey(existing.memberScope) !== resolveWorkspaceKey(memberScope))
        )
          throw new Error("Session already belongs to another execution set scope");
        snapshot = await save({
          ...snapshot,
          sessions: [
            ...snapshot.sessions.filter((session) => session.sessionId !== request.taskId),
            {
              sessionId: request.taskId,
              operationId: existing?.operationId ?? request.requestId,
              status: "attaching",
              memberBindingId: binding.id,
              memberScope,
            },
          ],
        });
        const value = await register();
        await ports.worktrees.attachBindingConsumer({
          bindingId: binding.id,
          owner: { kind: "session", sessionId: request.taskId },
          operationId: existing?.operationId ?? request.requestId,
        });
        await save({
          ...snapshot,
          sessions: snapshot.sessions.map((session) =>
            session.sessionId === request.taskId ? { ...session, status: "attached" } : session,
          ),
        });
        return value;
      });
    },
  };
}
