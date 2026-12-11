import { randomUUID } from "node:crypto";
import {
  projectDefinitionSchema,
  projectMemberKey,
  isSameLocalProjectPath,
  projectMemberIsInOrigin,
  orderProjectMembers,
  type ProjectDefinition,
  type ProjectMember,
} from "@lcode/shared";
export function withMembers(
  project: ProjectDefinition,
  previous?: ProjectDefinition,
): ProjectDefinition {
  const requestedMembers: ProjectMember[] =
    project.members ??
    project.sourceFolderPaths.map(
      (path) =>
        previous?.members?.find(
          (member) =>
            projectMemberIsInOrigin(member, project.workspaceIdentity) &&
            isSameLocalProjectPath(member.path, path),
        ) ?? {
          id: randomUUID(),
          path,
          role: "",
          label: "",
          description: "",
          enabled: true,
        },
    );
  const members = requestedMembers.map((requested) => {
    const existing = previous?.members?.find(
      (member) =>
        projectMemberKey(member, previous.workspaceIdentity) ===
        projectMemberKey(requested, project.workspaceIdentity),
    );
    return {
      ...requested,
      id: existing?.id ?? requested.id,
      role: requested?.role ?? "",
      label: requested?.label ?? "",
      description: requested?.description ?? "",
      enabled: requested?.enabled ?? true,
    };
  });
  const requestedOrder = project.memberOrder ?? requestedMembers.map((member) => member.id);
  const remap = (id: string) =>
    members[requestedMembers.findIndex((member) => member.id === id)]?.id;
  const order = requestedOrder.flatMap((id) => remap(id) ?? []);
  const primaryMemberId =
    (project.primaryMemberId && remap(project.primaryMemberId)) ||
    members.find(
      (member) =>
        projectMemberIsInOrigin(member, project.workspaceIdentity) &&
        isSameLocalProjectPath(member.path, project.primaryFolderPath),
    )?.id;
  return projectDefinitionSchema.parse({
    ...project,
    members,
    primaryMemberId,
    // 中文依据：显式显示顺序可以将主要目录移到其它行；仅旧记录没有顺序时按主要目录置顶。
    memberOrder: orderProjectMembers(
      members,
      order,
      project.memberOrder ? undefined : primaryMemberId,
    ).map((member) => member.id),
  });
}
