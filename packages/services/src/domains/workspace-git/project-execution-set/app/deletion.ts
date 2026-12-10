import type { ExecutionSetSnapshot } from "@lcode/shared";
import type { WorktreeBinding } from "#src/domains/workspace-git/worktree/contract.js";
import type { ExecutionSetPorts } from "./ports.js";
import { readExecutionSetBinding } from "./repositoryBinding.js";
import {
  assertExecutionSetScope,
  executionSetMemberScope,
  executionSetOwner,
  executionSetRepositories,
} from "../domain/identity.js";

/** 整组生命周期仍由一个 owner 串行裁决；文件/分支删除委托原 WorktreeService 的独占租约和 journal。 */
export async function deleteExecutionSet(
  ports: ExecutionSetPorts,
  input: {
    workspacePath: string;
    workspaceIdentity?: string;
    executionSetId: string;
    expectedRevision: number;
    operationId: string;
  },
  save: (snapshot: ExecutionSetSnapshot) => Promise<ExecutionSetSnapshot>,
) {
  await ports.store.lock(input.executionSetId, async () => {
    let snapshot = await ports.store.read(input.executionSetId);
    if (!snapshot) throw new Error("Execution set not found");
    assertExecutionSetScope(snapshot, input);
    if (snapshot.deletedAt) return;
    if (snapshot.deletion) {
      if (snapshot.deletion.operationId !== input.operationId)
        throw new Error("Retry the original deletion operation");
      if (
        input.expectedRevision !== snapshot.deletion.expectedRevision &&
        input.expectedRevision !== snapshot.revision
      )
        throw new Error("Execution set revision changed; refresh before deleting");
    } else {
      if (snapshot.revision !== input.expectedRevision)
        throw new Error("Execution set revision changed; refresh before deleting");
      if (
        (snapshot.sessions.length || snapshot.archiveSessionIds?.length) &&
        !executionSetRepositories(snapshot).length
      )
        throw new Error(
          "Execution set session resource plan is missing; cannot prove permanent cleanup",
        );
      if ((snapshot.sessions.length || snapshot.archiveSessionIds?.length) && !ports.deleteSessions)
        throw new Error("Execution set session deletion is unavailable");
      snapshot = await save({
        ...snapshot,
        status: snapshot.status === "archived" ? "archived" : "archiving",
        error: undefined,
        deletion: { operationId: input.operationId, expectedRevision: input.expectedRevision },
      });
    }
    try {
      if (!snapshot.deletion!.stopped) {
        const active = snapshot.sessions
          .filter((s) => s.status !== "released")
          .map((s) => s.sessionId);
        const receipt = active.length
          ? await ports.stopSessions(snapshot)
          : { stopped: true, sessionIds: [] as string[] };
        if (receipt.stopped !== true || active.some((id) => !receipt.sessionIds.includes(id)))
          throw new Error("Execution set sessions have not all stopped");
        snapshot = await save({ ...snapshot, deletion: { ...snapshot.deletion!, stopped: true } });
      }
      const bindings = new Map<string, WorktreeBinding>();
      let hasBorrowedBinding = false;
      const plans = executionSetRepositories(snapshot);
      for (const plan of plans) {
        if (plan.worktreeChoice?.kind === "reuse") {
          // 只有候选收据中的复用 ID 可能已经登记消费者，失败的选择不能阻断删除。
          if (!plan.bindingId) continue;
          const binding = await readExecutionSetBinding(ports, snapshot, plan, true);
          if (binding && binding.status !== "deleted") {
            const operationId = input.operationId;
            await ports.worktrees.detachBindingConsumer({
              bindingId: binding.id,
              owner: executionSetOwner(snapshot.id, plan.id),
              operationId,
              stopReceipt: { stopped: true, operationId },
            });
          }
          hasBorrowedBinding = true;
          continue;
        }
        // ACK 丢失或 checkout 被用户手动删除时，以稳定 owner 读取元数据，不能用目录存在性代替删除对账。
        const binding = await ports.worktrees.getOwnedBinding({
          ...executionSetMemberScope(snapshot, plan.repositoryRoot),
          ownerRef: executionSetOwner(snapshot.id, plan.id),
          metadataOnly: true,
        });
        if (plan.bindingId && (!binding || binding.id !== plan.bindingId))
          throw new Error("Execution set binding ownership changed");
        if (binding) bindings.set(binding.id, binding);
      }
      // 旧版本可能留下未回填到计划的资源；仍只接受同组 owner，不能遗留活树再提交空墓碑。
      const paths = new Set([
        ...snapshot.projectContext.members.map((m) => m.sourcePath),
        ...plans.map((p) => p.repositoryRoot),
      ]);
      for (const path of paths)
        for (const binding of await ports.worktrees.list(executionSetMemberScope(snapshot, path)))
          if (
            binding.ownerRef?.kind === "executionSet" &&
            binding.ownerRef.executionSetId === snapshot.id
          )
            bindings.set(binding.id, binding);
      for (let binding of bindings.values()) {
        if (binding.status === "deleted") continue;
        const owner = binding.ownerRef;
        if (owner?.kind !== "executionSet" || owner.executionSetId !== snapshot.id)
          throw new Error("Execution set binding owner differs");
        for (const consumer of [
          owner,
          ...snapshot.sessions.map((s) => ({ kind: "session" as const, sessionId: s.sessionId })),
        ])
          binding = await ports.worktrees.detachBindingConsumer({
            bindingId: binding.id,
            owner: consumer,
            operationId: input.operationId,
            stopReceipt: { stopped: true, operationId: input.operationId },
          });
        await ports.worktrees.archive({
          bindingId: binding.id,
          requestId: input.operationId,
          discard: { branch: binding.branch, checkoutPath: binding.checkoutPath },
        });
      }
      if (
        (snapshot.sessions.length || snapshot.archiveSessionIds?.length) &&
        !bindings.size &&
        !hasBorrowedBinding
      )
        throw new Error(
          "Execution set session bindings are missing; cannot prove permanent cleanup",
        );
      if ((snapshot.sessions.length || snapshot.archiveSessionIds?.length) && !ports.deleteSessions)
        throw new Error("Execution set session deletion is unavailable");
      await ports.deleteSessions?.(snapshot);
      await save({
        ...snapshot,
        status: "archived",
        repositories: [],
        projectUpdate: undefined,
        sessions: [],
        archiveSessionIds: [],
        error: undefined,
        deletedAt: ports.now(),
      });
    } catch (error) {
      await save({ ...snapshot, error: error instanceof Error ? error.message : String(error) });
      throw error;
    }
  });
}
