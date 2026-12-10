import type { ProjectExecutionSetHostService } from "./contract.js";
import type { ProjectContextSnapshot } from "@lcode/shared";
export async function listWorksetsWithMemberChoices(
  service: ProjectExecutionSetHostService,
  projectContext: ProjectContextSnapshot,
) {
  if (!(await service.capabilities()).memberWorktreeChoices) return [];
  return (await service.list(projectContext.origin)).filter(
    (set) => set.status === "ready" && set.projectContext.projectId === projectContext.projectId,
  );
}
export async function prepareCollaboration(
  service: ProjectExecutionSetHostService,
  projectContext: ProjectContextSnapshot,
) {
  const set = await service.prepare({
    operationId: "example-request",
    name: "Frontend and backend",
    projectContext,
    branchNames: Object.fromEntries(
      projectContext.members.map((member) => [member.memberId, "feature/example"]),
    ),
  });
  if (set.status !== "ready") throw new Error(set.error ?? "A repository could not be prepared");
  const reference = await service.attachSession({
    ...set.origin,
    executionSetId: set.id,
    sessionId: "example-session",
    operationId: "example-attach",
  });
  // 后续输入由可信 admission 传入最新项目定义，owner 自动补齐新增目录。
  await service.synchronizeProject({
    ...set.origin,
    executionSetId: set.id,
    sessionId: "example-session",
    projectContext,
  });
  return reference;
}

export async function previewAttachedSession(
  service: ProjectExecutionSetHostService,
  reference: import("@lcode/shared").ExecutionSetRef,
  sessionId: string,
) {
  if (!(await service.capabilities()).sessionPreviewScope) return;
  return service.getSessionPreviewScope!({
    ...reference.origin,
    executionSetId: reference.executionSetId,
    reference,
    sessionId,
  });
}

export async function deleteEmptyArchivedPlan(
  service: ProjectExecutionSetHostService,
  executionSetId: string,
  origin: { workspacePath: string; workspaceIdentity?: string },
) {
  if (!(await service.capabilities()).emptyDeletion)
    throw new Error("Empty deletion is unavailable");
  const snapshot = await service.get({ ...origin, executionSetId });
  if (snapshot)
    await service.deleteEmpty!({ ...origin, executionSetId, expectedRevision: snapshot.revision });
}

export async function deleteConfirmedWorkset(
  service: ProjectExecutionSetHostService,
  snapshot: import("@lcode/shared").ExecutionSetSnapshot,
  operationId: string,
) {
  if (!(await service.capabilities()).deletion) throw new Error("Workset deletion is unavailable");
  await service.delete!({
    ...snapshot.origin,
    executionSetId: snapshot.id,
    expectedRevision: snapshot.revision,
    operationId: snapshot.deletion?.operationId ?? operationId,
  });
}
