import { dirname, resolve } from "node:path";
import { replaceRemoteWorkspaceIdentityPath, resolveWorkspaceKey } from "@lcode/shared";
import type {
  WorktreeCreateRequest,
  WorktreeAttachRequest,
  WorktreeCreationOptions,
} from "@lcode/shared";
import type { IWorktreeService, WorktreeBinding, WorktreeScope } from "../contract.js";
import type { WorktreePreparationRequest } from "../ownedBindingContract.js";
import type { WorktreeContext } from "./ports.js";
import { bindingKey } from "./bindingLookup.js";
import { createBindingReadiness } from "./bindingHealth.js";
import type { CheckoutCoordinator } from "../nodeTypes.js";

export function createIndependentWorktrees(
  context: WorktreeContext,
  prepare: (params: WorktreePreparationRequest) => Promise<WorktreeBinding>,
  coordinator: CheckoutCoordinator,
) {
  const { store, git } = context;
  async function worktrees(root: string) {
    const entries = await git.listWorktrees(root);
    const primary = entries[0]?.path ?? "";
    return entries.flatMap((entry) =>
      entry.branch && entry.path !== primary ? [{ path: entry.path, branch: entry.branch }] : [],
    );
  }
  return {
    async getCreationOptions(scope: WorktreeScope): Promise<WorktreeCreationOptions> {
      const info = await git.inspect(scope.workspacePath);
      const refs = await git.command(info.root, [
        "for-each-ref",
        "--format=%(refname)",
        "refs/heads",
        "refs/remotes",
        "refs/tags",
      ]);
      const bindings = await store.listBindings();
      const location = await store.allocateCheckout(
        store.key("creation-preview"),
        info.root,
        info.commonDirectory,
        { ...scope, previewOnly: true },
      );
      return {
        refs: refs
          .split(/\r?\n/)
          .filter(Boolean)
          .map((ref) => ({
            ref,
            label: ref.replace(/^refs\/(heads|remotes|tags)\//, ""),
            kind: ref.startsWith("refs/heads/")
              ? "branch"
              : ref.startsWith("refs/tags/")
                ? "tag"
                : "remote",
          })),
        externalWorktrees: (await worktrees(info.root)).filter(
          (entry) =>
            entry.path !== info.root &&
            !bindings.some((b) => b.status !== "deleted" && b.checkoutPath === entry.path),
        ),
        defaultRoot: dirname(location.checkoutPath),
      };
    },
    async createWorkspace(params: WorktreeCreateRequest) {
      const { retrySetup: _retry, cancel: _cancel, ...creationRequest } = params;
      const binding = await prepare({
        ...params,
        creationRequest,
        taskName: params.displayName,
        ownerRef: { kind: "worktree", worktreeId: params.requestId },
        environmentPolicy: params.environmentPolicy ?? "local",
        ...(params.copyWorkingChanges
          ? {
              forkSource: {
                workspacePath: params.workspacePath,
                workspaceIdentity: params.workspaceIdentity,
              },
            }
          : {}),
      });
      // 显示名在首次绑定落盘时保存；请求重放不能覆盖用户后来通过 rename 修改的名称。
      return binding;
    },
    async detachMissingWorkspace(
      params: Parameters<IWorktreeService["detachMissingWorkspace"]>[0],
    ) {
      return store.lock(params.bindingId, async () => {
        const binding = await store.readBinding(params.bindingId);
        if (
          params.deleteHistory !== true ||
          !binding?.external ||
          binding.ownerRef?.kind !== "worktree" ||
          binding.originalWorkspacePath !== params.workspacePath ||
          resolveWorkspaceKey({
            workspacePath: binding.originalWorkspacePath,
            workspaceIdentity: binding.originalWorkspaceIdentity,
          }) !== resolveWorkspaceKey(params) ||
          binding.checkoutPath !== params.checkoutPath ||
          binding.branch !== params.branch
        )
          throw new Error("External worktree removal confirmation does not match its binding");
        const requestId = `detach:${binding.id}`;
        const confirmed = binding.deletion?.requestId === requestId;
        if (binding.status === "deleted") {
          // 旧版只解除登记，不能凭一次过期的重放请求补删历史或报告清理成功。
          if (confirmed && binding.deletion?.sessionIds) return binding;
          throw new Error("External worktree was already detached without history deletion");
        }
        if (
          !(binding.status === "ready" && !binding.deletion) &&
          !(binding.status === "deleting" && confirmed)
        )
          throw new Error("External worktree removal is not available");
        if (binding.consumers?.length || binding.environmentRef || binding.ownedBranch)
          throw new Error("External worktree is in use");
        if (binding.latestIntegrationId) {
          const operation = await store.readOperation(binding.latestIntegrationId);
          if (
            operation &&
            !["published", "up-to-date", "failed", "cancelled", "source-commit-failed"].includes(
              operation.status,
            )
          )
            throw new Error("Finish the existing integration before removing the worktree record");
        }
        if (!context.collectDiscardSessions || !context.discardSessions)
          throw new Error("Worktree session cleanup ports are unavailable");
        let pending = binding;
        if (binding.status === "ready") {
          // 列表的 missing 也可能是分支变更。首次确认时在锁内排除已恢复的目录和断开的链接。
          if (await store.exists(binding.checkoutPath))
            throw new Error(
              "External worktree directory exists; refresh before removing the record",
            );
          // 先阻止新会话。外部目录不归 LCode 管理，不能调用会删除 Git 资源的受管树 discard。
          pending = {
            ...binding,
            status: "deleting",
            deletion: { requestId },
            updatedAt: new Date().toISOString(),
          };
          await store.saveBinding(pending);
        }
        const prior = pending.deletion?.sessionIds ?? [];
        const originalKey =
          binding.originalWorkspaceIdentity?.trim() || resolve(binding.originalWorkspacePath);
        const executionKey = binding.workspaceIdentity?.trim() || resolve(binding.workspacePath);
        // 根聊天可能已被旧版清掉。用同一绑定的别名找回遗留子会话，仍由 SessionStore 校验归属。
        const aliases = (await store.listAliases())
          .filter(
            (alias) =>
              alias.bindingId === binding.id &&
              alias.originalKey === originalKey &&
              alias.executionKey === executionKey,
          )
          .map((alias) => alias.taskId);
        const seeds = [...new Set([...prior, ...aliases])];
        const collected = await context.collectDiscardSessions({
          ...pending,
          deletion: { requestId, sessionIds: seeds },
        });
        // 正文和诊断分步删除。先保存完整范围，重试时保留已从数据库消失的 ID。
        const sessionIds = [...new Set([...prior, ...collected, ...aliases])];
        pending = {
          ...pending,
          deletion: { requestId, sessionIds },
          updatedAt: new Date().toISOString(),
        };
        await store.saveBinding(pending);
        const writer = await coordinator.acquire({
          workspacePath: binding.checkoutPath,
          missingRepository: { commonDirectory: binding.commonDirectory },
          ownerId: requestId,
          waitMs: 250,
        });
        try {
          await context.discardSessions(pending, sessionIds, writer);
          const detached: WorktreeBinding = {
            ...pending,
            status: "deleted",
            updatedAt: new Date().toISOString(),
          };
          await store.saveBinding(detached);
          return detached;
        } finally {
          await coordinator.release(writer);
        }
      });
    },
    async attachWorkspace(params: WorktreeAttachRequest) {
      const info = await git.inspect(params.workspacePath);
      return store.lock(store.key(`external-attachment:${info.commonDirectory}`), async () => {
        const ownerRef = { kind: "worktree" as const, worktreeId: params.requestId };
        const id = bindingKey(context, { ...params, ownerRef });
        const existing = await store.readBinding(id);
        const path = resolve(params.checkoutPath);
        if (existing) {
          if (
            !existing.external ||
            existing.checkoutPath !== path ||
            existing.originalWorkspacePath !== params.workspacePath ||
            (params.expectedBranch !== undefined && existing.branch !== params.expectedBranch)
          )
            throw new Error("Attachment request changed");
          if (existing.status !== "ready")
            throw new Error("External worktree was detached; use a new attachment request");
          await createBindingReadiness(context)(existing);
          return existing;
        }
        const writer = await coordinator.acquire({
          workspacePath: path,
          ownerId: `attach:${id}`,
          resource: "repository-checkout",
        });
        try {
          const primary = (await git.listWorktrees(info.root))[0]?.path;
          const target = await git.inspect(path);
          if (
            target.root !== path ||
            path === info.root ||
            (primary && path === resolve(primary)) ||
            target.commonDirectory !== info.commonDirectory ||
            !target.branch ||
            !(await git.registered(info.root, path))
          )
            throw new Error(
              "Only a registered linked worktree in the same repository can be attached",
            );
          // 分支列表读取后目录可能已换分支。持有 checkout writer 时重验，避免登记用户未选中的树。
          if (params.expectedBranch !== undefined && target.branch !== params.expectedBranch)
            throw new Error("Selected worktree branch changed; refresh and choose again");
          const superproject = await git.command(path, [
            "rev-parse",
            "--show-superproject-working-tree",
          ]);
          if (superproject && superproject !== "--show-superproject-working-tree")
            throw new Error("Submodule worktrees are not supported");
          if (
            (await store.listBindings()).some(
              (b) => b.status !== "deleted" && b.checkoutPath === path,
            )
          )
            throw new Error("Worktree already belongs to a binding");
          const identity = params.workspaceIdentity?.startsWith("remote:")
            ? replaceRemoteWorkspaceIdentityPath(params.workspaceIdentity, path)
            : params.workspaceIdentity;
          if (params.workspaceIdentity?.startsWith("remote:") && !identity)
            throw new Error("Invalid remote workspace identity");
          const now = new Date().toISOString();
          const binding: WorktreeBinding = {
            id,
            ownerRef,
            requestId: params.requestId,
            originalWorkspacePath: params.workspacePath,
            originalWorkspaceIdentity: params.workspaceIdentity,
            workspacePath: path,
            workspaceIdentity: identity ?? undefined,
            repositoryRoot: info.root,
            commonDirectory: info.commonDirectory,
            checkoutPath: path,
            branch: target.branch,
            baseCommit: target.head,
            targetBranch: info.branch,
            sourceFolderPaths: [path],
            status: "ready",
            external: true,
            protected: true,
            environmentPolicy: "local",
            displayName: params.displayName,
            createdAt: now,
            updatedAt: now,
          };
          await store.saveBinding(binding);
          await store.savePreparationRequest(
            params.workspaceIdentity?.trim() || resolve(params.workspacePath),
            params.requestId,
            id,
          );
          return binding;
        } finally {
          await coordinator.release(writer);
        }
      });
    },
  };
}
