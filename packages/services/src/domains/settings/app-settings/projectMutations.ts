import { withMembers } from "./projectMutationMembers.js";
import { stat } from "node:fs/promises";
import {
  isSameLocalProjectPath,
  localProjectPathKey,
  projectDefinitionKey,
  supportsProjectCombinationRule,
  projectMutationRequestSchema,
  projectMemberKey,
  projectMemberIsInOrigin,
  projectMemberWorkspaceIdentity,
  buildRemoteWorkspaceIdentity,
  type RemoteTarget,
  type AppSettings,
  type ProjectDefinition,
  type ProjectMember,
  type ProjectMutationRequest,
  type ProjectMutationResult,
} from "@lcode/shared";

/** 只由 SettingService 在既有文件锁、队列内调用；没有第二个设置文件写入者。 */
export async function applyProjectMutation(
  current: AppSettings,
  input: ProjectMutationRequest,
): Promise<{ next?: AppSettings; result: ProjectMutationResult }> {
  const request = projectMutationRequestSchema.parse(input);
  const signature = JSON.stringify(request);
  const receipt = current.projectMutationReceipts?.find(
    (item) => item.operationId === request.operationId,
  );
  if (receipt) {
    if (receipt.request !== signature)
      throw new Error("Project operationId reused with different content");
    return { result: receipt.result };
  }
  const projects: ProjectDefinition[] =
    current.projectDefinitions?.projects ??
    current.localProjects.map((project) =>
      // 首次保存协同规则必须保留 UI 读到的 legacy-N，待选中成员映射完成再分配稳定 ID。
      request.type === "setCombinationRule" && project.id === request.projectId
        ? project
        : withMembers(project),
    );
  const index = projects.findIndex((project) => project.id === request.projectId);
  const previous = projects[index];
  const result = (status: ProjectMutationResult["status"], reason?: string) => ({
    status,
    project: previous ?? null,
    ...(reason ? { reason } : {}),
  });
  if (
    request.type === "remove" &&
    previous &&
    projects.some(({ baseProjectId }) => baseProjectId === previous.id)
  )
    return {
      result: result(
        "conflict",
        "Delete the project combinations before deleting their base project",
      ),
    };
  if (request.type === "remove" && request.workspace) {
    const scopeKey =
      request.workspace.workspaceIdentity ?? localProjectPathKey(request.workspace.workspacePath);
    // 删除确认期间可能发生重新登记；有 ID 的命令也必须匹配原工作区身份。
    if (previous && projectDefinitionKey(previous) !== scopeKey)
      return { result: result("conflict", "Project no longer belongs to this source") };
    if (!previous && projects.some((project) => projectDefinitionKey(project) === scopeKey))
      return {
        result: result(
          "conflict",
          "A project was registered for this source; refresh before deleting",
        ),
      };
  }
  if (
    request.expectedRevision === null
      ? Boolean(previous)
      : !previous || (previous.revision ?? 0) !== request.expectedRevision
  )
    return {
      result: result(
        "conflict",
        previous ? "Project was changed in another window" : "Project no longer exists",
      ),
    };
  let saved: ProjectDefinition | null = null;
  if (request.type === "archive" || request.type === "hide") {
    const candidate = previous ?? request.project;
    if (
      candidate.id !== request.projectId ||
      projects.some(
        (project) =>
          project.id !== request.projectId &&
          !candidate.baseProjectId &&
          !project.baseProjectId &&
          projectDefinitionKey(project) === projectDefinitionKey(candidate),
      )
    )
      return { result: result("conflict", "Project source already exists") };
    // 中文依据：移除/归档只保存导航事实，不能用 stat 或删除依赖门禁阻止旧 recent、离线来源被隐藏。
    saved = withMembers(
      {
        ...candidate,
        revision: (previous?.revision ?? 0) + 1,
        ...(request.type === "archive"
          ? { archivedAt: previous?.archivedAt ?? Date.now() }
          : { sidebarHiddenAt: previous?.sidebarHiddenAt ?? Date.now() }),
      },
      previous,
    );
  }
  if (request.type === "restore") {
    if (!previous) return { result: result("conflict", "Project no longer exists") };
    const { archivedAt: _archivedAt, ...active } = previous;
    saved = { ...active, revision: (previous.revision ?? 0) + 1 };
  }
  if (request.type === "show") {
    if (!previous) return { result: result("conflict", "Project no longer exists") };
    const { sidebarHiddenAt: _sidebarHiddenAt, ...visible } = previous;
    saved = { ...visible, revision: (previous.revision ?? 0) + 1 };
  }
  if (request.type === "setCombinationRule") {
    if (!previous || previous.archivedAt || !supportsProjectCombinationRule(previous))
      return {
        result: result("validation_failed", "Project is not eligible for collaboration rules"),
      };
    // 旧项目首次维护规则时分配稳定成员 ID；先用原列表映射选择，之后按已保存的身份校验。
    const normalized = withMembers(previous, previous);
    const selected = request.memberIds.map((id) =>
      previous.members
        ? normalized.members!.find((m) => m.id === id)
        : normalized.members!.find(
            (m) => id === `legacy-${previous.sourceFolderPaths.indexOf(m.path)}`,
          ),
    );
    if (
      request.content &&
      (!selected.length ||
        selected.some((m) => !m || (!m.enabled && m.id !== normalized.primaryMemberId)) ||
        new Set(request.memberIds).size !== selected.length)
    )
      return { result: result("validation_failed", "Select participating members") };
    const members = selected
      .filter((member) => member !== undefined)
      .map((member) => ({
        id: member.id,
        key: projectMemberKey(member, previous.workspaceIdentity),
        ...(member.source?.kind === "remote" ? { deviceId: member.source.deviceId } : {}),
      }));
    const { combinationRule: _old, ...fields } = normalized;
    saved = {
      ...fields,
      revision: (previous.revision ?? 0) + 1,
      ...(request.content ? { combinationRule: { content: request.content, members } } : {}),
    };
  }
  if (request.type === "save") {
    const candidate = request.project;
    if (previous?.combinationRule && !supportsProjectCombinationRule(candidate))
      return {
        result: result(
          "validation_failed",
          "Clear the collaboration rule before removing the last additional member",
        ),
      };
    if (
      !candidate.members &&
      previous?.members?.some(
        (member) => !projectMemberIsInOrigin(member, previous.workspaceIdentity),
      )
    )
      return {
        result: result(
          "validation_failed",
          "This project contains device folders; update the client before editing its sources",
        ),
      };
    if (candidate.id !== request.projectId)
      return { result: result("validation_failed", "Project id does not match") };
    if (
      previous &&
      (projectDefinitionKey(previous) !== projectDefinitionKey(candidate) ||
        previous.baseProjectId !== candidate.baseProjectId ||
        !isSameLocalProjectPath(previous.primaryFolderPath, candidate.primaryFolderPath))
    )
      return {
        result: result(
          "validation_failed",
          "The primary folder and source identity cannot be changed",
        ),
      };
    // 组合复用基础项目的真实来源，以独立 ID 写入；无 ID 的旧入口仍只识别基础项目。
    if (!previous && candidate.baseProjectId) {
      const base = projects.find((project) => project.id === candidate.baseProjectId);
      if (
        !base ||
        base.baseProjectId ||
        projectDefinitionKey(base) !== projectDefinitionKey(candidate)
      )
        return {
          result: result(
            "conflict",
            "The combination's main project is unavailable for this source",
          ),
        };
    }
    const duplicate =
      !candidate.baseProjectId &&
      projects.find(
        (project) =>
          project.id !== request.projectId &&
          !project.baseProjectId &&
          projectDefinitionKey(project) === projectDefinitionKey(candidate),
      );
    if (duplicate)
      return {
        result: {
          status: "conflict",
          project: duplicate,
          reason: "A project already exists for this source",
        },
      };
    // 中文依据：历史目录可能临时离线，只检查新增本地目录；远端目录必须由目标服务探测，不能在本机 stat。
    {
      const members: Pick<ProjectMember, "path" | "source">[] =
        candidate.members ?? candidate.sourceFolderPaths.map((path) => ({ path }));
      for (const member of members) {
        if (member.source?.kind !== "remote") continue;
        const source = member.source;
        const profile = current.remoteDevices?.devices.find(
          (device) => device.id === source.deviceId,
        );
        const retained = previous?.members?.some(
          (existing) =>
            projectMemberKey(existing, previous.workspaceIdentity) ===
            projectMemberKey(member, candidate.workspaceIdentity),
        );
        if (
          (!profile && !retained) ||
          (profile &&
            buildRemoteWorkspaceIdentity(member.path, profile.target as RemoteTarget) !==
              source.workspaceIdentity)
        )
          return {
            result: result("validation_failed", "Remote member does not match its saved device"),
          };
      }
      const added = members
        .filter(
          (member) =>
            member.source?.kind === "local" || (!member.source && !candidate.workspaceIdentity),
        )
        .filter(
          (member) =>
            !previous?.members?.some(
              (existing) =>
                projectMemberKey(existing, previous.workspaceIdentity) ===
                projectMemberKey(member, candidate.workspaceIdentity),
            ) &&
            !previous?.sourceFolderPaths.some(
              (path) => !candidate.workspaceIdentity && isSameLocalProjectPath(path, member.path),
            ),
        )
        .map((member) => member.path);
      for (let offset = 0; offset < added.length; offset += 4) {
        const checks = await Promise.all(
          added.slice(offset, offset + 4).map(async (path) => {
            try {
              return (await stat(path)).isDirectory() ? null : `${path}: Not a directory`;
            } catch (error) {
              return `${path}: ${error instanceof Error ? error.message : String(error)}`;
            }
          }),
        );
        const failure = checks.find(Boolean);
        if (failure) return { result: result("validation_failed", failure) };
      }
    }
    // 中文依据：旧编辑表单不能清除隐藏/归档事实，生命周期只由对应命令改变。
    const {
      archivedAt: _archivedAt,
      sidebarHiddenAt: _sidebarHiddenAt,
      combinationRule: _combinationRule,
      ...editable
    } = candidate;
    saved = withMembers(
      {
        ...editable,
        ...(previous?.combinationRule && { combinationRule: previous.combinationRule }),
        ...(previous?.archivedAt ? { archivedAt: previous.archivedAt } : {}),
        ...(previous?.sidebarHiddenAt ? { sidebarHiddenAt: previous.sidebarHiddenAt } : {}),
        revision: (previous?.revision ?? 0) + 1,
      },
      previous,
    );
  }
  const nextProjects = [...projects];
  if (previous) nextProjects.splice(index, 1, ...(saved ? [saved] : []));
  else if (saved) nextProjects.unshift(saved);
  const removedProject =
    request.type === "remove"
      ? (previous ??
        (request.workspace
          ? {
              id: request.projectId,
              primaryFolderPath: request.workspace.workspacePath,
              sourceFolderPaths: [request.workspace.workspacePath],
              workspaceIdentity: request.workspace.workspaceIdentity,
            }
          : undefined))
      : undefined;
  const remoteIdentity = removedProject?.workspaceIdentity?.trim();
  const sharedScope = Boolean(
    removedProject &&
    nextProjects.some(
      (project) => projectDefinitionKey(project) === projectDefinitionKey(removedProject),
    ),
  );
  const applied: ProjectMutationResult = { status: "applied", project: saved };
  const next: AppSettings = {
    ...current,
    projectDefinitions: { version: 1, projects: nextProjects },
    localProjects: nextProjects
      .filter((project) => !project.workspaceIdentity && !project.baseProjectId)
      .map(
        ({
          workspaceIdentity: _identity,
          baseProjectId: _base,
          combinationRule: _rule,
          ...project
        }) => project,
      ),
    projectMutationReceipts: [
      // 删除项目应移除旧 save/archive 收据中的完整定义；仅保留去重和复原校验所需的删除信息。
      ...(current.projectMutationReceipts ?? []).filter(
        (receipt) => request.type !== "remove" || receipt.result.project?.id !== request.projectId,
      ),
      {
        operationId: request.operationId,
        request: signature,
        result: applied,
        ...(removedProject && {
          removal: {
            projectId: removedProject.id,
            removedAt: Date.now(),
            workspaceIdentity: sharedScope ? undefined : remoteIdentity,
          },
        }),
      },
    ].slice(-256),
  };
  if (!removedProject) return { next, result: applied };
  // 本机混合项目没有独立的本机会话或偏好作用域，只能清除明确绑定到项目 ID 的记录。
  const retainLocalHistory =
    !remoteIdentity && previous?.members?.some((member) => projectMemberWorkspaceIdentity(member));
  if (current.projectExecutionPreferences && !retainLocalHistory && !sharedScope) {
    const removedKey = remoteIdentity || removedProject.primaryFolderPath;
    next.projectExecutionPreferences = Object.fromEntries(
      Object.entries(current.projectExecutionPreferences).filter(([key]) => key !== removedKey),
    );
  }
  const removedPaths = new Set<string>();
  // 组合是已登记目录的独立配置；删除组合不能清理基础项目的 recent 和复原记录。
  if (!remoteIdentity && !retainLocalHistory && !previous?.baseProjectId) {
    const retained = new Set(
      nextProjects
        .filter((project) => !project.workspaceIdentity)
        .flatMap((project) => project.sourceFolderPaths.map(localProjectPathKey)),
    );
    for (const path of removedProject.sourceFolderPaths.map(localProjectPathKey))
      if (!retained.has(path)) removedPaths.add(path);
    next.recentProjects = current.recentProjects.filter(
      (path) => !removedPaths.has(localProjectPathKey(path)),
    );
  }
  // 删除定义和会话复原索引必须是同一设置提交；项目成员可以来自任意环境。
  const retainedProjectIds = new Set(nextProjects.map(({ id }) => id));
  next.lastWorkspaceSession = (current.lastWorkspaceSession ?? []).filter((entry) => {
    if (entry.localProjectId === removedProject.id) return false;
    if (entry.kind === "local") return !removedPaths.has(localProjectPathKey(entry.workspacePath));
    // 历史中的项目 ID 可能早已失效。只有仍登记的项目才能保留同一远程身份的关联记录。
    if (
      !remoteIdentity ||
      sharedScope ||
      (entry.localProjectId && retainedProjectIds.has(entry.localProjectId))
    )
      return true;
    return (
      (entry.workspaceIdentity?.trim() ||
        buildRemoteWorkspaceIdentity(entry.workspacePath, entry.target)) !== remoteIdentity
    );
  });
  next.lastActiveTabIndex = Math.min(
    current.lastActiveTabIndex ?? 0,
    Math.max(0, next.lastWorkspaceSession.length - 1),
  );
  return { next, result: applied };
}
