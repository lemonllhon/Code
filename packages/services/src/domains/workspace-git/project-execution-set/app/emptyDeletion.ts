import type { ExecutionSetSnapshot } from "@lcode/shared";
import type { ExecutionSetPorts } from "./ports.js";
import { assertExecutionSetScope, executionSetMemberScope } from "../domain/identity.js";

export async function deleteEmptyExecutionSet(
  ports: ExecutionSetPorts,
  input: {
    workspacePath: string;
    workspaceIdentity?: string;
    executionSetId: string;
    expectedRevision: number;
  },
  save: (snapshot: ExecutionSetSnapshot) => Promise<ExecutionSetSnapshot>,
) {
  await ports.store.lock(input.executionSetId, async () => {
    const snapshot = await ports.store.read(input.executionSetId);
    if (!snapshot) throw new Error("Execution set not found");
    assertExecutionSetScope(snapshot, input);
    if (snapshot.deletedAt) return;
    if (snapshot.deletion) throw new Error("Retry the original execution set deletion operation");
    if (snapshot.revision !== input.expectedRevision)
      throw new Error("Execution set revision changed; refresh before deleting");
    if (
      snapshot.status !== "archived" ||
      snapshot.repositories.length ||
      snapshot.projectUpdate ||
      snapshot.sessions.length ||
      snapshot.archiveSessionIds?.length
    )
      throw new Error(
        "Only an empty archived execution set without resources or sessions can be deleted",
      );
    // 中文依据：计划先于资源分配落盘；空归档计划可移除，额外检查旧版本遗留的同 owner 绑定，绝不借此删除文件。
    for (const member of snapshot.projectContext.members) {
      const bindings = await ports.worktrees.list(
        executionSetMemberScope(snapshot, member.sourcePath),
      );
      if (
        bindings.some(
          (binding) =>
            binding.ownerRef?.kind === "executionSet" &&
            binding.ownerRef.executionSetId === snapshot.id,
        )
      )
        throw new Error("Execution set still has an owned binding");
    }
    await save({ ...snapshot, deletedAt: ports.now() });
  });
}
