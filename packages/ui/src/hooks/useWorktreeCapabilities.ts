import { useEffect, useMemo, useState } from "react";
import type { WorktreeCapabilities } from "@lcode/services";
import { useServices } from "./useServices.js";
import { getErrorMessage } from "@/lib/errorMessage.js";
import {
  findProjectDefinition,
  projectContextForDefinition,
  replaceRemoteWorkspaceIdentityPath,
} from "@lcode/shared";
import { useBaseWorkspaceServices } from "./useWorkspaceServices.js";
import { useSettings } from "./useSettingService.js";
export interface CollaborationRepositorySource {
  workspacePath: string;
  workspaceIdentity?: string;
  memberIds: string[];
  currentBranch: string | null;
}

export function useWorktreeCapabilities(
  workspacePath: string,
  workspaceIdentity?: string,
  revision?: string,
  enabled = true,
  projectId?: string,
) {
  const { worktreeService, projectExecutionSetService } = useServices();
  const { settings, loading: projectLoading } = useSettings(useBaseWorkspaceServices());
  const project = findProjectDefinition(
    settings?.projectDefinitions?.projects ?? settings?.localProjects ?? [],
    workspacePath,
    workspaceIdentity,
    projectId,
  );
  const members = useMemo(
    () =>
      project
        ? projectContextForDefinition(project, { workspacePath, workspaceIdentity }).members
        : [],
    [project, workspacePath, workspaceIdentity],
  );
  const sourceFolderPaths = useMemo(
    () => (project ? members.map((member) => member.sourcePath) : undefined),
    [project, members],
  );
  const collaboration = (sourceFolderPaths?.length ?? 0) > 1;
  const scope = workspaceIdentity?.trim() || workspacePath;
  const [refreshRevision, setRefreshRevision] = useState(0);
  const observationKey = JSON.stringify([
    scope,
    project?.id,
    project?.revision,
    sourceFolderPaths,
    revision,
    refreshRevision,
    enabled,
  ]);
  const observation = { scope, key: observationKey, worktreeService, projectExecutionSetService };
  const [state, setState] = useState<{
    scope: string;
    key: string;
    worktreeService: typeof worktreeService;
    projectExecutionSetService: typeof projectExecutionSetService;
    capabilities?: WorktreeCapabilities;
    repositories?: CollaborationRepositorySource[];
    error?: string;
    loading: boolean;
  }>({ ...observation, loading: true });
  useEffect(() => {
    if (!enabled) return;
    let current = true;
    if (!worktreeService) {
      setState({ ...observation, loading: false });
      return;
    }
    setState({ ...observation, loading: true });
    let repositories: CollaborationRepositorySource[] | undefined;
    const read = async () => {
      if (!collaboration)
        return worktreeService.getCapabilities({
          workspacePath,
          workspaceIdentity,
          sourceFolderPaths,
        });
      if (
        !projectExecutionSetService ||
        (await projectExecutionSetService.capabilities()).protocolVersion !== 1
      )
        // 缺少协作协议属于确认不支持，可以按优先级顺延；调用失败仍由外层保留为查询错误。
        return {
          supported: false,
          create: false,
          integrate: false,
          archive: false,
          restore: false,
        };
      const capabilities: WorktreeCapabilities[] = [];
      for (let offset = 0; offset < sourceFolderPaths!.length; offset += 4)
        capabilities.push(
          ...(await Promise.all(
            sourceFolderPaths!.slice(offset, offset + 4).map(async (path) => {
              const value = await worktreeService.getCapabilities({
                workspacePath: path,
                workspaceIdentity: workspaceIdentity
                  ? (replaceRemoteWorkspaceIdentityPath(workspaceIdentity, path) ?? undefined)
                  : undefined,
              });
              return {
                ...value,
                reason: value.create
                  ? undefined
                  : `${path}: ${value.reason ?? "Repository unavailable"}`,
              };
            }),
          )),
        );
      const grouped = new Map<string, CollaborationRepositorySource>();
      for (const [index, value] of capabilities.entries()) {
        if (!value.repositoryRoot) continue;
        let repository = grouped.get(value.repositoryRoot);
        if (!repository) {
          repository = {
            workspacePath: value.repositoryRoot,
            workspaceIdentity: workspaceIdentity
              ? (replaceRemoteWorkspaceIdentityPath(workspaceIdentity, value.repositoryRoot) ??
                undefined)
              : undefined,
            memberIds: [],
            currentBranch: value.currentBranch || null,
          };
          grouped.set(value.repositoryRoot, repository);
        }
        repository.memberIds.push(members[index]!.memberId);
      }
      repositories = [...grouped.values()];
      return {
        ...capabilities[0]!,
        supported: capabilities.every((value) => value.supported),
        create: capabilities.every((value) => value.create),
        reason: capabilities.find((value) => !value.create)?.reason,
      };
    };
    void read().then(
      (capabilities) => {
        if (current) setState({ ...observation, capabilities, repositories, loading: false });
      },
      (error) => {
        if (current) setState({ ...observation, error: getErrorMessage(error), loading: false });
      },
    );
    return () => {
      current = false;
    };
  }, [
    scope,
    workspacePath,
    workspaceIdentity,
    worktreeService,
    projectExecutionSetService,
    revision,
    sourceFolderPaths,
    collaboration,
    observationKey,
    members,
    enabled,
  ]);
  // 新版本或新服务的首帧不能沿用旧读取的否定结论；effect 开始前也保持未知态。
  const current =
    state.key === observationKey &&
    state.worktreeService === worktreeService &&
    state.projectExecutionSetService === projectExecutionSetService;
  return {
    scope,
    // 打开设置会触发同一 owner 的后台重读，已知项目与能力应保留到新版本生效。
    loading: enabled && ((projectLoading && !settings) || !current || state.loading),
    capabilities: current ? state.capabilities : undefined,
    repositories: current ? state.repositories : undefined,
    error: current ? state.error : undefined,
    collaboration,
    folderCount: sourceFolderPaths?.length ?? 1,
    refresh: () => setRefreshRevision((value) => value + 1),
  };
}
