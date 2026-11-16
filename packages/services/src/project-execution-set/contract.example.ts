import type { ProjectExecutionSetHostService } from "./contract.js";
import type { ProjectContextSnapshot } from "@lcode/shared";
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
