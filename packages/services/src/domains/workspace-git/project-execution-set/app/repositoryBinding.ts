import { relative } from "node:path";
import {
  resolveWorkspaceKey,
  supportsLocalExecutionSet,
  type ExecutionSetSnapshot,
} from "@lcode/shared";
import { executionSetMemberScope, executionSetOwner } from "../domain/identity.js";
import type { ExecutionSetPorts } from "./ports.js";

type Repository = ExecutionSetSnapshot["repositories"][number];

/** 借用绑定继续归原 owner；读取时仍核对仓库与原始工作区。 */
export async function readExecutionSetBinding(
  ports: ExecutionSetPorts,
  snapshot: ExecutionSetSnapshot,
  plan: Repository,
  metadataOnly = false,
) {
  const choice = plan.worktreeChoice;
  if (choice?.kind !== "reuse") {
    return ports.worktrees.getOwnedBinding({
      ...executionSetMemberScope(snapshot, plan.repositoryRoot),
      ownerRef: executionSetOwner(snapshot.id, plan.id),
      ...(metadataOnly ? { metadataOnly: true } : {}),
    });
  }
  const source = executionSetMemberScope(snapshot, plan.reuseSourcePath ?? plan.repositoryRoot);
  const binding = await ports.worktrees.getBinding({ ...source, bindingId: choice.bindingId });
  if (!binding) return null;
  if (
    binding.id !== choice.bindingId ||
    binding.ownerRef?.kind !== "worktree" ||
    relative(plan.commonDirectory, binding.commonDirectory) ||
    relative(plan.repositoryRoot, binding.repositoryRoot) ||
    resolveWorkspaceKey(source) !==
      resolveWorkspaceKey({
        workspacePath: binding.originalWorkspacePath,
        workspaceIdentity: binding.originalWorkspaceIdentity,
      })
  )
    throw new Error(
      `${source.workspacePath}: the selected worktree belongs to a different repository or owner`,
    );
  if (!metadataOnly && binding.status !== "ready")
    throw new Error(`${source.workspacePath}: the selected worktree is ${binding.status}`);
  if (!metadataOnly && !supportsLocalExecutionSet(binding))
    throw new Error(
      `${source.workspacePath}: select a worktree using the local environment for this execution set`,
    );
  return binding;
}
