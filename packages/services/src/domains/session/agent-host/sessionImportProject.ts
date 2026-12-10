import { createHash, randomUUID } from "node:crypto";
import { basename } from "node:path";
import {
  localProjectPathKey,
  normalizeLocalProjectFolderPaths,
  projectMemberWorkspaceIdentity,
  replaceRemoteWorkspaceIdentityPath,
  type LCodeImportableSessionCandidate,
  type ProjectDefinition,
  type SessionImportRequest,
} from "@lcode/shared";
import type { ISettingService } from "#src/domains/settings/app-settings/setting.js";
import type { SessionImportTarget } from "#src/domains/session/task-index/contract.js";

/** 项目事实只通过 SettingService CAS 提交；迁移不能用临时 tab 代替项目持久化。 */
export async function resolveSessionImportProject(
  settingService: Pick<ISettingService, "get" | "mutateProject">,
  candidate: LCodeImportableSessionCandidate,
  context: Pick<SessionImportRequest, "workspacePath" | "workspaceIdentity">,
): Promise<SessionImportTarget> {
  const originIdentity = context.workspacePath ? context.workspaceIdentity?.trim() : undefined;
  const sameOrigin = (identity?: string) => {
    if (!originIdentity) return !identity;
    return Boolean(
      identity &&
      (replaceRemoteWorkspaceIdentityPath(identity, "/") ?? identity) ===
        (replaceRemoteWorkspaceIdentityPath(originIdentity, "/") ?? originIdentity),
    );
  };
  const paths = normalizeLocalProjectFolderPaths([
    ...(candidate.sourceProject?.workspacePaths ?? []),
    candidate.workspacePath,
  ]);
  const settings = await settingService.get();
  const projects: ProjectDefinition[] =
    settings.projectDefinitions?.projects ?? settings.localProjects;
  const matches = projects.filter(
    (project) =>
      sameOrigin(project.workspaceIdentity) &&
      paths.some((path) =>
        (project.members ?? project.sourceFolderPaths.map((folder) => ({ path: folder }))).some(
          (member) =>
            sameOrigin(projectMemberWorkspaceIdentity(member, project.workspaceIdentity)) &&
            localProjectPathKey(member.path) === localProjectPathKey(path),
        ),
      ),
  );
  if (matches.length > 1)
    throw new Error("import_project_ambiguous: multiple target projects match source folders");
  let project = matches[0];
  if (
    !project &&
    projects.some(
      (existing) =>
        !sameOrigin(existing.workspaceIdentity) &&
        existing.members?.some(
          (member) =>
            sameOrigin(projectMemberWorkspaceIdentity(member, existing.workspaceIdentity)) &&
            paths.some((path) => localProjectPathKey(path) === localProjectPathKey(member.path)),
        ),
    )
  ) {
    throw new Error("import_project_other_host: target project belongs to another Host");
  }
  if (project?.archivedAt || project?.sidebarHiddenAt)
    throw new Error("import_project_inactive: restore the target project before importing");
  const workspaceIdentity = originIdentity
    ? (replaceRemoteWorkspaceIdentityPath(originIdentity, paths[0]!) ?? originIdentity)
    : undefined;
  const desiredPaths = normalizeLocalProjectFolderPaths([
    ...(project?.sourceFolderPaths ?? []),
    ...paths,
  ]);
  if (!project || desiredPaths.length !== project.sourceFolderPaths.length) {
    const id =
      project?.id ??
      `import-${createHash("sha256")
        .update(
          JSON.stringify([
            candidate.provider,
            candidate.sourceProject?.id ?? localProjectPathKey(candidate.workspacePath),
            originIdentity ?? "local",
          ]),
        )
        .digest("hex")
        .slice(0, 24)}`;
    const addedMembers = project?.members
      ? paths
          .filter(
            (path) =>
              !project!.sourceFolderPaths.some(
                (existing) => localProjectPathKey(existing) === localProjectPathKey(path),
              ),
          )
          .map((path) => ({
            id: randomUUID(),
            path,
            role: "",
            label: "",
            description: "",
            enabled: true,
            ...(!project!.workspaceIdentity ? { source: { kind: "local" as const } } : {}),
          }))
      : [];
    const saved: ProjectDefinition = project
      ? {
          ...project,
          sourceFolderPaths: desiredPaths,
          ...(project.members
            ? {
                members: [...project.members, ...addedMembers],
                ...(project.memberOrder
                  ? {
                      memberOrder: [
                        ...project.memberOrder,
                        ...addedMembers.map((member) => member.id),
                      ],
                    }
                  : {}),
              }
            : {}),
        }
      : {
          id,
          name: (
            candidate.sourceProject?.name?.trim() ||
            basename(candidate.workspacePath) ||
            "Imported project"
          ).slice(0, 100),
          primaryFolderPath: paths[0]!,
          sourceFolderPaths: paths,
          ...(workspaceIdentity ? { workspaceIdentity } : {}),
        };
    const result = await settingService.mutateProject({
      type: "save",
      operationId: randomUUID(),
      projectId: id,
      expectedRevision: project?.revision ?? (project ? 0 : null),
      project: saved,
    });
    if (result.status !== "applied" || !result.project)
      throw new Error(
        `import_project_${result.status}: ${result.reason ?? "project was not saved"}`,
      );
    project = result.project;
  }
  return {
    workspacePath: project.primaryFolderPath,
    workspaceIdentity: project.workspaceIdentity,
    project,
  };
}
