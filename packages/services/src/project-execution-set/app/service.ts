import type { SessionPreviewMember } from "../contract.js";
import { z } from "zod";
import { createMemberReuse } from "./memberReuse.js";
import {
  executionSetScopeSchema,
  executionSetRefSchema,
  isExecutionSetReferenceExtension,
  executionSetRepositoryPlans,
  executionSetResourcePlans,
  projectContextSnapshotSchema,
  resolveWorkspaceKey,
  type ExecutionSetSnapshot,
} from "@lcode/shared";
import {
  ExecutionSetSessionNotAttachedError,
  type ProjectExecutionSetHostService,
} from "../contract.js";
import type { ExecutionSetPorts } from "./ports.js";
import { assertExecutionSetScope } from "../domain/identity.js";
import { createExecutionSetPreparation } from "./preparation.js";
import {
  acquireExecutionSetPermits,
  ExecutionSetMemberUnavailableError,
  resolveExecutionSetContext,
} from "./execution.js";
import { archiveExecutionSet } from "./archive.js";
import { restoreExecutionSet } from "./restoration.js";
import { synchronizeExecutionSetProject } from "./projectSync.js";
import { deleteEmptyExecutionSet } from "./emptyDeletion.js";
import { deleteExecutionSet } from "./deletion.js";
import { readExecutionSetBinding } from "./repositoryBinding.js";
const text = z.string().trim().min(1).max(32768);
const target = executionSetScopeSchema.extend({
  executionSetId: z.string().regex(/^[a-f0-9]{32}$/),
});
const sessionTarget = target.extend({ sessionId: text });
export function createExecutionSetApplication(
  ports: ExecutionSetPorts,
): Omit<ProjectExecutionSetHostService, "onDidChange"> {
  const { store, worktrees } = ports;
  const save = async (snapshot: ExecutionSetSnapshot) => {
    const next = { ...snapshot, revision: snapshot.revision + 1, updatedAt: ports.now() };
    await store.write(next);
    ports.changed(structuredClone(next));
    return next;
  };
  const requireSet = async (request: z.infer<typeof target>, deletionRead = false) => {
    const snapshot = await store.read(request.executionSetId);
    if (!snapshot) throw new Error("Execution set not found");
    assertExecutionSetScope(snapshot, request);
    if (snapshot.deletedAt) throw new Error("Execution set was deleted");
    if (snapshot.deletion && !deletionRead)
      throw new Error("Execution set deletion is in progress; retry its deletion operation");
    return snapshot;
  };
  const preparation = createExecutionSetPreparation(ports, save);
  const memberReuse = createMemberReuse(ports, save);
  return {
    admitMemberSession: memberReuse.admit,
    assertMemberExecution: memberReuse.assert,
    capabilities: async () => ({
      protocolVersion: 1,
      multiRepository: true,
      emptyDeletion: true,
      deletion: true,
      memberWorktreeChoices: true,
      sessionPreviewScope: true,
    }),
    async delete(raw) {
      const input = target
        .extend({ expectedRevision: z.number().int().nonnegative(), operationId: text })
        .parse(raw);
      await deleteExecutionSet(ports, input, save);
    },
    async deleteEmpty(raw) {
      const input = target.extend({ expectedRevision: z.number().int().nonnegative() }).parse(raw);
      await deleteEmptyExecutionSet(ports, input, save);
    },
    prepare: preparation.prepare,
    async synchronizeProject(raw) {
      const input = sessionTarget
        .extend({ projectContext: projectContextSnapshotSchema })
        .parse(raw);
      return store.lock(
        input.executionSetId,
        async () => {
          const snapshot = await requireSet(input);
          if (
            !snapshot.sessions.some(
              (session) => session.sessionId === input.sessionId && !session.memberBindingId,
            )
          )
            throw new Error("Session is not attached to this execution set");
          return synchronizeExecutionSetProject(ports, snapshot, input.projectContext, save);
        },
        // 并发输入等待同一 owner 的准备事务，普通元数据命令保留原有锁等待上限。
        15 * 60_000,
      );
    },
    async getPreparation(raw) {
      const input = executionSetScopeSchema.extend({ operationId: text }).parse(raw);
      const snapshot = await store.read(
        store.key(JSON.stringify([resolveWorkspaceKey(input), input.operationId])),
      );
      if (snapshot) assertExecutionSetScope(snapshot, input);
      return snapshot?.deletedAt ? null : snapshot;
    },
    async get(raw) {
      const input = target.parse(raw);
      const snapshot = await store.read(input.executionSetId);
      if (snapshot) assertExecutionSetScope(snapshot, input);
      return snapshot?.deletedAt ? null : snapshot;
    },
    async list(raw) {
      const scope = executionSetScopeSchema.parse(raw);
      return (await store.list()).filter((snapshot) => {
        if (snapshot.deletedAt) return false;
        try {
          assertExecutionSetScope(snapshot, scope);
          return true;
        } catch {
          return false;
        }
      });
    },
    async getSessionPreviewScope(raw) {
      const input = sessionTarget.extend({ reference: executionSetRefSchema }).parse(raw);
      return store.lock(input.executionSetId, async () => {
        const snapshot = await requireSet(input);
        if (
          input.workspacePath !== snapshot.origin.workspacePath ||
          !snapshot.sessions.some(
            (s) => s.sessionId === input.sessionId && !s.memberBindingId && s.status === "attached",
          )
        )
          return { status: "unattached" };
        if (snapshot.status !== "ready") return { status: "unavailable" };
        const members: SessionPreviewMember[] = [];
        try {
          // 活动映射和历史证明来自同一快照；旧绑定不能作为当前目录的就绪条件。
          const resolved = await resolveExecutionSetContext(ports, snapshot, {
            previewMembers: members,
          });
          if (!isExecutionSetReferenceExtension(input.reference, resolved.reference))
            return { status: "referenceMismatch" };
          return {
            status: "ready",
            revision: snapshot.revision,
            execution: resolved.context.execution,
            members,
          };
        } catch (error) {
          if (error instanceof ExecutionSetMemberUnavailableError)
            return { status: "unavailable", member: error.member };
          throw error;
        }
      });
    },
    async bindings(raw) {
      // 删除失败后详情仍须读取原 journal；只有事实查询可越过删除 fence，不能重新 admission。
      const snapshot = await requireSet(target.parse(raw), true);
      return Promise.all(
        (snapshot.deletion
          ? executionSetResourcePlans(snapshot)
          : executionSetRepositoryPlans(snapshot)
        ).map(async (repository) => {
          try {
            const binding = await readExecutionSetBinding(
              ports,
              snapshot,
              repository,
              Boolean(snapshot.deletion),
            );
            const operation =
              !snapshot.deletion && binding?.latestIntegrationId
                ? await worktrees.getIntegration({ operationId: binding.latestIntegrationId })
                : null;
            // 中文依据：收据必须属于实际成员 binding，禁止拼接其它仓库结果或在刷新时重发发布。
            if (operation && operation.bindingId !== binding!.id)
              throw new Error("Integration receipt belongs to a different binding");
            return {
              repositoryId: repository.id,
              binding,
              ...(operation
                ? {
                    integration: {
                      operationId: operation.id,
                      bindingId: operation.bindingId,
                      status: operation.status,
                      sourceHead: operation.sourceHead,
                      targetHead: operation.targetHead,
                      targetBranch: operation.targetBranch,
                      candidateHead: operation.candidateHead,
                      updatedAt: operation.updatedAt,
                      error: operation.error,
                    },
                  }
                : {}),
            };
          } catch (error) {
            return {
              repositoryId: repository.id,
              binding: null,
              error: error instanceof Error ? error.message : String(error),
            };
          }
        }),
      );
    },
    async retry(raw) {
      const input = target.extend({ operationId: text }).parse(raw);
      return store.lock(input.executionSetId, async () => {
        const snapshot = await requireSet(input);
        if (snapshot.requestId !== input.operationId)
          throw new Error("Retry must use the original preparation operationId");
        if (snapshot.projectUpdate)
          return synchronizeExecutionSetProject(
            ports,
            snapshot,
            snapshot.projectUpdate.projectContext,
            save,
            true,
          );
        return preparation.continuePreparation(snapshot, true);
      });
    },
    async rename(raw) {
      const input = target
        .extend({
          name: text.max(120),
          expectedRevision: z.number().int().nonnegative(),
          operationId: text,
        })
        .parse(raw);
      return store.lock(input.executionSetId, async () => {
        const snapshot = await requireSet(input);
        if (snapshot.metadataOperation?.operationId === input.operationId) {
          if (snapshot.metadataOperation.name !== input.name)
            throw new Error("Rename operationId reused");
          return snapshot;
        }
        if (snapshot.revision !== input.expectedRevision)
          throw new Error("Execution set was changed in another window");
        return save({
          ...snapshot,
          name: input.name,
          metadataOperation: { operationId: input.operationId, name: input.name },
        });
      });
    },
    async attachSession(raw) {
      const input = sessionTarget
        .extend({ operationId: text, projectContext: projectContextSnapshotSchema.optional() })
        .parse(raw);
      return store.lock(input.executionSetId, async () => {
        let snapshot = await requireSet(input);
        if (
          snapshot.sessions.some(
            (session) => session.sessionId === input.sessionId && session.memberBindingId,
          )
        )
          throw new Error("Member session cannot attach as a full execution set session");
        // 已删除的旧成员不能先于最新项目配置阻断恢复；只由可信准备入口提供新快照。
        if (input.projectContext)
          snapshot = await synchronizeExecutionSetProject(
            ports,
            snapshot,
            input.projectContext,
            save,
          );
        const resolved = await resolveExecutionSetContext(ports, snapshot);
        if (
          snapshot.sessions.find((session) => session.sessionId === input.sessionId)?.status ===
          "attached"
        )
          return resolved.reference;
        if (!snapshot.sessions.some((session) => session.sessionId === input.sessionId))
          snapshot = await save({
            ...snapshot,
            sessions: [
              ...snapshot.sessions,
              { sessionId: input.sessionId, operationId: input.operationId, status: "attaching" },
            ],
          });
        else
          snapshot = await save({
            ...snapshot,
            sessions: snapshot.sessions.map((session) =>
              session.sessionId === input.sessionId ? { ...session, status: "attaching" } : session,
            ),
          });
        for (const repository of snapshot.repositories.filter(
          (repo) =>
            repo.worktreeChoice?.kind !== "reuse" &&
            resolved.context.members.some((member) => member.repositoryId === repo.id),
        ))
          await worktrees.attachBindingConsumer({
            bindingId: repository.bindingId!,
            owner: { kind: "session", sessionId: input.sessionId },
            operationId: input.operationId,
          });
        await save({
          ...snapshot,
          sessions: snapshot.sessions.map((session) =>
            session.sessionId === input.sessionId ? { ...session, status: "attached" } : session,
          ),
        });
        return resolved.reference;
      });
    },
    async resolveContext(raw) {
      const input = sessionTarget.extend({ metadataOnly: z.literal(true).optional() }).parse(raw);
      const snapshot = await requireSet(input);
      if (
        !snapshot.sessions.some(
          (session) =>
            session.sessionId === input.sessionId &&
            !session.memberBindingId &&
            (input.metadataOnly || session.status === "attached"),
        )
      )
        throw new ExecutionSetSessionNotAttachedError();
      return resolveExecutionSetContext(ports, snapshot, { metadataOnly: input.metadataOnly });
    },
    async acquireExecution(raw, permits = worktrees) {
      const input = sessionTarget
        .extend({ ownerId: text, projectContext: projectContextSnapshotSchema.optional() })
        .parse(raw);
      const snapshot = await requireSet(input);
      if (
        !snapshot.sessions.some(
          (session) =>
            session.sessionId === input.sessionId &&
            !session.memberBindingId &&
            session.status === "attached",
        )
      )
        throw new Error("Session is not attached to this execution set");
      return acquireExecutionSetPermits(
        ports,
        snapshot,
        input.ownerId,
        permits,
        input.projectContext,
      );
    },
    async archive(raw) {
      const input = target
        .extend({ operationId: text, acknowledgeIgnoredFiles: z.boolean().optional() })
        .parse(raw);
      return store.lock(input.executionSetId, async () =>
        archiveExecutionSet(
          ports,
          await requireSet(input),
          input.operationId,
          save,
          input.acknowledgeIgnoredFiles,
        ),
      );
    },
    async restore(raw) {
      const input = target.extend({ operationId: text }).parse(raw);
      return store.lock(input.executionSetId, async () =>
        restoreExecutionSet(ports, await requireSet(input), input.operationId, save),
      );
    },
  };
}
