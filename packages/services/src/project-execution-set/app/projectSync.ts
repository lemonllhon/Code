import {
  executionSetPrepareRequestSchema,
  projectContextSnapshotSchema,
  resolveWorkspaceKey,
  executionSetRepositoryPlans,
  type ExecutionSetSnapshot,
  type ProjectContextSnapshot,
} from "@lcode/shared";
import type { ExecutionSetPorts } from "./ports.js";
import { createExecutionSetPreparation } from "./preparation.js";
import { resolveExecutionSetContext } from "./execution.js";
import { executionSetOwner, executionSetMemberScope } from "../domain/identity.js";
import { relative, resolve } from "node:path";

/** 调用方持有工作集锁；候选进度先落盘，全部就绪才替换已发布范围。 */
export async function synchronizeExecutionSetProject(
  ports: ExecutionSetPorts,
  initial: ExecutionSetSnapshot,
  latest: ProjectContextSnapshot,
  save: (snapshot: ExecutionSetSnapshot) => Promise<ExecutionSetSnapshot>,
  retrySetup = false,
) {
  if (initial.status !== "ready")
    throw new Error(
      "Finish the execution set preparation/archive/restore before synchronizing members",
    );
  if (
    latest.projectId !== initial.projectContext.projectId ||
    latest.origin.workspacePath !== initial.origin.workspacePath ||
    resolveWorkspaceKey(latest.origin) !== resolveWorkspaceKey(initial.origin)
  )
    throw new Error("scope-mismatch: project update belongs to another project source");
  let snapshot = initial;
  while (latest.revision > snapshot.projectContext.revision || snapshot.projectUpdate) {
    const current = snapshot.projectContext;
    for (const member of current.members) {
      const replacement = latest.members.find((next) => next.memberId === member.memberId);
      if (
        replacement &&
        (replacement.sourcePath !== member.sourcePath ||
          resolveWorkspaceKey(replacement) !== resolveWorkspaceKey(member))
      )
        throw new Error(
          `${member.sourcePath}: existing project member path or device changed; create a new execution set`,
        );
    }
    // 纯检查失败尚未分配新资源时，可用用户修正后的配置替换候选；已有资源的候选必须先完成对账。
    if (
      snapshot.projectUpdate &&
      latest.revision > snapshot.projectUpdate.projectContext.revision
    ) {
      let allocated = false;
      for (const repo of snapshot.projectUpdate.repositories.filter(
        (repo) => !snapshot.repositories.some((old) => old.id === repo.id),
      ))
        if (
          repo.bindingId ||
          (await ports.worktrees.getOwnedBinding({
            ...executionSetMemberScope(snapshot, repo.repositoryRoot),
            ownerRef: executionSetOwner(snapshot.id, repo.id),
          }))
        )
          allocated = true;
      if (!allocated)
        snapshot = await save({ ...snapshot, projectUpdate: undefined, error: undefined });
    }
    let update = snapshot.projectUpdate;
    if (!update) {
      if (latest.revision <= current.revision) break;
      const members = [
        ...current.members.map(
          (member) => latest.members.find((next) => next.memberId === member.memberId) ?? member,
        ),
        ...latest.members.filter(
          (member) => !current.members.some((old) => old.memberId === member.memberId),
        ),
      ].map(
        ({ routeToken: _token, bindingId: _binding, repositoryId: _repo, ...member }) => member,
      );
      const projectContext = projectContextSnapshotSchema.parse({
        ...latest,
        origin: current.origin,
        execution: current.execution,
        members,
      });
      executionSetPrepareRequestSchema.parse({
        operationId: snapshot.requestId,
        name: snapshot.preparationName,
        projectContext,
      });
      update = {
        projectContext,
        repositories: structuredClone(snapshot.repositories),
        status: "preflighting",
      };
      snapshot = await save({ ...snapshot, projectUpdate: update });
    }
    const persistCandidate = async (candidate: ExecutionSetSnapshot) => {
      const { projectContext, repositories, error, preflightFailure, preflightFailures } =
        candidate;
      const status = candidate.status as NonNullable<
        ExecutionSetSnapshot["projectUpdate"]
      >["status"];
      snapshot = await save({
        ...snapshot,
        error,
        projectUpdate: {
          projectContext,
          repositories,
          status,
          error,
          preflightFailure,
          preflightFailures,
        },
      });
      return candidate;
    };
    const replan =
      update.status === "preflighting" ||
      Boolean(update.preflightFailure) ||
      Boolean(update.preflightFailures?.length);
    const candidate = await createExecutionSetPreparation(
      ports,
      persistCandidate,
    ).continuePreparation(
      {
        ...snapshot,
        ...update,
        repositories: replan ? executionSetRepositoryPlans(snapshot) : update.repositories,
        // 原来的 main/tag 可能已前进；追加成员只复用冻结 commit，不能按旧符号重新选基线。
        baseRefs: {
          ...snapshot.baseRefs,
          ...Object.fromEntries(
            snapshot.repositories.flatMap((repository) =>
              [repository.id, ...repository.memberIds].map((id) => [id, repository.baseRef]),
            ),
          ),
        },
        projectUpdate: undefined,
        forkSource: undefined,
      },
      retrySetup,
      { replan, preserveReady: true },
    );
    if (candidate.status !== "ready")
      throw new Error(
        `Project member synchronization failed: ${candidate.error ?? "repository is not ready"}`,
      );
    try {
      const resolved = await resolveExecutionSetContext(ports, candidate);
      // 同库新增目录还必须实际存在于原 checkout，不能把源目录中的新内容当成工作树内容。
      for (const member of resolved.context.members)
        if (!current.members.some((old) => old.memberId === member.memberId)) {
          const info = await ports.worktrees.inspectOwnedRepository({
            workspacePath: member.workspacePath,
            workspaceIdentity: member.workspaceIdentity,
          });
          if (
            relative(info.canonicalPath, resolve(member.workspacePath)) ||
            info.commonDirectory !==
              candidate.repositories.find((repository) => repository.id === member.repositoryId)
                ?.commonDirectory
          )
            throw new Error(
              `${member.workspacePath}: new project member escaped its worktree repository`,
            );
        }
      for (const repository of candidate.repositories)
        for (const session of snapshot.sessions.filter((session) => session.status !== "released"))
          await ports.worktrees.attachBindingConsumer({
            bindingId: repository.bindingId!,
            owner: { kind: "session", sessionId: session.sessionId },
            operationId: session.operationId,
          });
      snapshot = await save({
        ...snapshot,
        projectContext: candidate.projectContext,
        repositories: candidate.repositories,
        projectUpdate: undefined,
        error: undefined,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await save({
        ...snapshot,
        error: message,
        projectUpdate: { ...snapshot.projectUpdate!, error: message },
      });
      throw error;
    }
  }
  return snapshot;
}
