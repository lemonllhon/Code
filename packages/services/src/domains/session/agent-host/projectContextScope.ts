import { prepareNativeProjectContext } from "./projectNativeOwner.js";
import { realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import {
  projectContextSnapshotSchema,
  executionSetRecoveryFaultSchema,
  createWorktreeBindingFault,
  replaceRemoteWorkspaceIdentityPath,
  resolveWorkspaceKey,
  isExecutionSetReferenceExtension,
  type LCodeWorkspaceRef,
  type ProjectContextSnapshot,
} from "@lcode/shared";
import type {
  IWorktreeService,
  WorktreeBinding,
} from "#src/domains/workspace-git/worktree/contract.js";
import {
  ExecutionSetSessionNotAttachedError,
  type ProjectExecutionSetHostService,
} from "#src/domains/workspace-git/project-execution-set/contract.js";
import {
  authorizeRuntimeBindingIdentity,
  sameRuntimeWorkspacePath,
} from "./runtimeEnvironmentAuthorization.js";

class ExecutionSetRecoveryRequiredError extends Error {
  readonly data;

  constructor(cause: unknown) {
    const message =
      (cause instanceof Error ? cause.message : String(cause)).trim().slice(0, 4096) ||
      "The collaboration worktrees are not ready.";
    super(message, { cause });
    this.data = executionSetRecoveryFaultSchema.parse({
      reasonCode: "guard.worktreeRecoveryRequired",
      message,
      ...(cause instanceof ExecutionSetSessionNotAttachedError
        ? { missingSessionAttachment: true }
        : {}),
    });
  }
}

class WorktreeBindingError extends Error {
  readonly data;

  constructor(health: NonNullable<WorktreeBinding["health"]>) {
    const data = createWorktreeBindingFault(health);
    super(data.message);
    this.data = data;
  }
}

export function projectContextErrorData(error: unknown) {
  return error instanceof ExecutionSetRecoveryRequiredError || error instanceof WorktreeBindingError
    ? { data: error.data }
    : {};
}

function requireReadyBinding(binding: WorktreeBinding) {
  if (binding.status === "ready") return;
  // 健康投影把切走分支也标为 missing。只在身份核验通过后转交真实原因，不能据此推断目录已删除。
  if (binding.health) throw new WorktreeBindingError(binding.health);
  throw new Error("Project worktree binding is no longer ready");
}

export async function authorizeProjectContextRequest(
  workspace: LCodeWorkspaceRef,
  sessionId: string,
  attached: { workspacePath: string; workspaceIdentity?: string; remoteSessionId?: string },
  worktrees?: IWorktreeService,
  executionSets?: ProjectExecutionSetHostService,
): Promise<void> {
  if (workspace.executionSetRef) {
    if (
      !executionSets ||
      resolveWorkspaceKey(workspace.executionSetRef.origin) !== resolveWorkspaceKey(attached)
    )
      throw new Error("scope-mismatch: execution set belongs to another attached source");
    const current = await executionSets
      .resolveContext({
        ...workspace.executionSetRef.origin,
        executionSetId: workspace.executionSetRef.executionSetId,
        sessionId,
        metadataOnly: true,
      })
      .catch((error: unknown) => {
        // 缺少已验证来源的会话关联时允许 CLI 单独核验历史。外部身份及绑定拒绝仍须原样失败。
        if (error instanceof ExecutionSetSessionNotAttachedError)
          throw new ExecutionSetRecoveryRequiredError(error);
        throw error;
      });
    if (
      !isExecutionSetReferenceExtension(workspace.executionSetRef, current.reference) ||
      ![
        ...current.reference.bindings,
        ...current.context.members,
        ...(current.historicalScopes ?? []),
      ].some(
        (binding) =>
          binding.workspacePath === workspace.workspacePath &&
          resolveWorkspaceKey(binding) === resolveWorkspaceKey(workspace),
      )
    )
      throw new Error("scope-mismatch: execution set reference changed");
    return;
  }
  if (!workspace.executionBindingId) {
    if (
      !sameRuntimeWorkspacePath(workspace.workspacePath, attached.workspacePath) ||
      resolveWorkspaceKey(workspace) !== resolveWorkspaceKey(attached)
    )
      throw new Error("scope-mismatch: project context differs from attached workspace");
    return;
  }
  if (!worktrees) throw new Error("Project context requires worktree capability");
  const binding = await authorizeRuntimeBindingIdentity(worktrees, attached, {
    sessionId,
    executionBindingId: workspace.executionBindingId,
    workspaceIdentity: workspace.workspaceIdentity,
    remoteSessionId: attached.remoteSessionId,
  });
  if (
    !sameRuntimeWorkspacePath(binding.workspacePath, workspace.workspacePath) ||
    binding.originalWorkspacePath !== workspace.originWorkspacePath ||
    (binding.originalWorkspaceIdentity ?? "") !== (workspace.originWorkspaceIdentity ?? "")
  )
    throw new Error("scope-mismatch: project context binding differs");
  requireReadyBinding(binding);
}

async function canonicalMemberSourcePath(sourcePath: string): Promise<string> {
  // 根因：单目录项目若以祖先软链接路径保存（如 /home -> /data/home 或 /var -> /private/var），
  // 直接与 realpath 后的 binding.repositoryRoot 做 relative 会误判为仓库外而阻断首条消息准入。
  // 修复依据：对存在的源目录先执行 realpath 规范化，既兼容合法祖先软链接，也拦截仓内逃逸软链接；
  // 目录缺失（ENOENT）时保留词法路径交给后续存在性检查统一报错。
  try {
    return await realpath(sourcePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return resolve(sourcePath);
    throw error;
  }
}

/** 设置 owner 提供逻辑成员；实际执行 Host 唯一负责映射和路径可用性。 */
export async function materializeProjectContext(
  snapshot: ProjectContextSnapshot | null,
  workspace: LCodeWorkspaceRef,
  sessionId: string,
  worktrees?: IWorktreeService,
  executionSets?: ProjectExecutionSetHostService,
): Promise<ProjectContextSnapshot | null> {
  if (workspace.executionSetRef) {
    if (!executionSets) throw new Error("Execution set context capability is unavailable");
    // 先同步最新成员并对账会话消费者；已恢复的工作集不能因旧会话处于 released 而在重新附着前失败。
    const target = {
      ...workspace.executionSetRef.origin,
      executionSetId: workspace.executionSetRef.executionSetId,
      sessionId,
    };
    try {
      await executionSets.attachSession({
        ...target,
        operationId: `project-admission:${sessionId}`,
        ...(snapshot ? { projectContext: snapshot } : {}),
      });
      snapshot = (await executionSets.resolveContext(target)).context;
    } catch (cause) {
      // 这个入口已通过历史绑定授权。只标记执行恢复失败，CLI 仍独立验证历史读取范围。
      throw new ExecutionSetRecoveryRequiredError(cause);
    }
  }
  if (!snapshot) return null;
  const next = projectContextSnapshotSchema.parse(snapshot);
  const origin =
    workspace.executionSetRef?.origin ??
    (workspace.executionBindingId && workspace.originWorkspacePath
      ? {
          workspacePath: workspace.originWorkspacePath,
          workspaceIdentity: workspace.originWorkspaceIdentity,
        }
      : workspace);
  if (resolveWorkspaceKey(origin) !== resolveWorkspaceKey(next.origin))
    throw new Error("scope-mismatch: project definition belongs to another source");
  if (workspace.projectCombinationId && next.projectId !== workspace.projectCombinationId)
    throw new Error("scope-mismatch: project combination differs from the session workspace");
  if (
    workspace.executionBindingId &&
    next.members.some((member) => {
      const key = (identity?: string) =>
        identity ? replaceRemoteWorkspaceIdentityPath(identity, "/") : "local";
      return key(member.workspaceIdentity) !== key(next.origin.workspaceIdentity);
    })
  )
    throw new Error(
      "Mixed device projects use their source folders; a single worktree cannot span devices",
    );
  if (workspace.executionBindingId) {
    const binding = await worktrees?.getBinding({ ...origin, taskId: sessionId });
    if (
      !binding ||
      binding.id !== workspace.executionBindingId ||
      (binding.workspaceIdentity?.trim() ?? "") !== (workspace.workspaceIdentity?.trim() ?? "") ||
      !sameRuntimeWorkspacePath(binding.workspacePath, workspace.workspacePath)
    )
      throw new Error("Project worktree binding is no longer ready");
    requireReadyBinding(binding);
    for (const member of next.members) {
      const canonicalSource = await canonicalMemberSourcePath(member.sourcePath);
      const child = relative(binding.repositoryRoot, canonicalSource);
      if (child === ".." || child.startsWith(`..${sep}`) || isAbsolute(child))
        throw new Error(
          `${member.sourcePath}: member is outside this worktree repository; create a collaboration execution set`,
        );
      member.workspacePath = resolve(binding.checkoutPath, child);
      member.workspaceIdentity = binding.workspaceIdentity
        ? (replaceRemoteWorkspaceIdentityPath(binding.workspaceIdentity, member.workspacePath) ??
          undefined)
        : undefined;
    }
    next.executionBindingId = binding.id;
  } else if (workspace.workspaceIdentity) {
    for (const member of next.members)
      if (!member.source)
        member.workspaceIdentity =
          replaceRemoteWorkspaceIdentityPath(workspace.workspaceIdentity, member.workspacePath) ??
          workspace.workspaceIdentity;
  }
  // 中文依据：历史身份路径仅负责会话隔离，普通输入的默认 cwd 必须来自本次 admission 固定的主要成员。
  // 工作树/工作集保留原执行绑定，不能因后来编辑项目而切回源目录。
  next.execution = !workspace.executionBindingId
    ? next.execution
    : {
        workspacePath: workspace.workspacePath,
        ...(workspace.workspaceIdentity ? { workspaceIdentity: workspace.workspaceIdentity } : {}),
      };
  const routed = await prepareNativeProjectContext(next);
  if (routed?.members.every((member) => member.routeToken)) return routed;
  // 中文依据：新增/排队输入固定范围前检查目标 Host 的真实目录；缺失成员必须明确失败，不静默降成主目录。
  for (let offset = 0; offset < next.members.length; offset += 4)
    await Promise.all(
      next.members.slice(offset, offset + 4).map(async (member) => {
        if (
          member.source &&
          (member.workspaceIdentity ?? "") !==
            (replaceRemoteWorkspaceIdentityPath(
              workspace.workspaceIdentity ?? "",
              member.workspacePath,
            ) ?? "")
        )
          throw new Error("Mixed device execution requires the window project router");
        if (!(await stat(member.workspacePath)).isDirectory())
          throw new Error(`${member.workspacePath}: Not a directory`);
      }),
    );
  if (!(await stat(next.execution.workspacePath)).isDirectory())
    throw new Error(`${next.execution.workspacePath}: Not a directory`);
  return next;
}
