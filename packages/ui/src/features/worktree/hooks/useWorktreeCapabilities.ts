import { useEffect, useMemo, useRef, useState } from "react";
import type { WorktreeCapabilities } from "@lcode/services";
import { useServices } from "@/shared/hooks/useServices.js";
import { getErrorMessage } from "@/shared/lib/errorMessage.js";
import {
  findProjectDefinition,
  projectContextForDefinition,
  projectMemberIsInOrigin,
  replaceRemoteWorkspaceIdentityPath,
} from "@lcode/shared";
import { logger } from "@/shared/lib/logger.js";
import { useBaseWorkspaceServices } from "@/shared/hooks/useWorkspaceServices.js";
import { useSettings } from "@/shared/hooks/useSettingService.js";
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
  const memberScopes = useMemo(
    () =>
      project
        ? members.map((member) => [
            member.sourcePath,
            member.workspaceIdentity ?? "",
            member.source?.kind ?? "",
          ])
        : undefined,
    [project, members],
  );
  const collaboration = (sourceFolderPaths?.length ?? 0) > 1;
  const scope = workspaceIdentity?.trim() || workspacePath;
  const [refreshRevision, setRefreshRevision] = useState(0);
  const observationKey = JSON.stringify([
    scope,
    project?.id,
    project?.revision,
    memberScopes,
    revision,
    refreshRevision,
    enabled,
  ]);
  const sourceFolderPathsRef = useRef(sourceFolderPaths);
  sourceFolderPathsRef.current = sourceFolderPaths;
  const membersRef = useRef(members);
  membersRef.current = members;
  const lastLoggedIssueRef = useRef<string | null>(null);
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
    const currentSourceFolderPaths = sourceFolderPathsRef.current;
    const currentMembers = membersRef.current;
    if (!worktreeService) {
      setState({ ...observation, loading: false });
      return;
    }
    setState({ ...observation, loading: true });
    let repositories: CollaborationRepositorySource[] | undefined;
    const read = async () => {
      // 根因：混合设备项目（本地 + 远程或跨多台远程设备）曾把所有成员路径一律发往 origin Host 探测，
      // 既会产生误导性的路径不存在报错，也会在双端同名路径时误探测另一台设备的仓库。
      // 修复依据：在发起任何 Host RPC 前先按 projectMemberIsInOrigin 拦截异端成员，明确返回不可用原因。
      const hasExternalMember = currentMembers.some(
        (member) =>
          !projectMemberIsInOrigin(
            { path: member.sourcePath, source: member.source },
            workspaceIdentity,
          ),
      );
      if (hasExternalMember) {
        return {
          supported: false,
          create: false,
          integrate: false,
          archive: false,
          restore: false,
          reason:
            "Cross-device projects cannot use a worktree; keep all active folders on one device to create a worktree.",
        };
      }
      if (!collaboration)
        return worktreeService.getCapabilities({
          workspacePath,
          workspaceIdentity,
          sourceFolderPaths: currentSourceFolderPaths,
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
      for (let offset = 0; offset < currentMembers.length; offset += 4)
        capabilities.push(
          ...(await Promise.all(
            currentMembers.slice(offset, offset + 4).map(async (member) => {
              const path = member.sourcePath;
              const value = await worktreeService.getCapabilities({
                workspacePath: path,
                workspaceIdentity:
                  member.workspaceIdentity ??
                  (workspaceIdentity
                    ? (replaceRemoteWorkspaceIdentityPath(workspaceIdentity, path) ?? undefined)
                    : undefined),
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
        repository.memberIds.push(currentMembers[index]!.memberId);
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
        if (!current) return;
        if (capabilities.supported && capabilities.create) {
          lastLoggedIssueRef.current = null;
        } else {
          const issueKey = `unsupported:${scope}:${capabilities.reason ?? ""}`;
          if (lastLoggedIssueRef.current !== issueKey) {
            lastLoggedIssueRef.current = issueKey;
            logger.warn("[worktree] 能力探测不可用", {
              isRemote: Boolean(workspaceIdentity),
              collaboration,
              reason: capabilities.reason ?? "unavailable",
            });
          }
        }
        setState({ ...observation, capabilities, repositories, loading: false });
      },
      (error) => {
        if (!current) return;
        const message = getErrorMessage(error);
        const issueKey = `error:${scope}:${message}`;
        if (lastLoggedIssueRef.current !== issueKey) {
          lastLoggedIssueRef.current = issueKey;
          logger.warn("[worktree] 能力探测失败", {
            isRemote: Boolean(workspaceIdentity),
            collaboration,
            error: message,
          });
        }
        setState({ ...observation, error: message, loading: false });
      },
    );
    return () => {
      current = false;
    };
  }, [
    // 修复依据：sourceFolderPaths 与 members 每次 settings 刷新都会产生新数组引用；
    // 值变化已完整编码在 observationKey 中，移除不稳定数组引用依赖避免无关设置更新重复调 worktree.getCapabilities。
    scope,
    workspacePath,
    workspaceIdentity,
    worktreeService,
    projectExecutionSetService,
    revision,
    collaboration,
    observationKey,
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
