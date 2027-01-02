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
        if (binding.status === "deleted") return binding;
        if (
          binding.status !== "ready" ||
          binding.consumers?.length ||
          binding.environmentRef ||
          binding.ownedBranch
        )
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
        // 列表的 missing 也可能是分支变更。锁内重新核对目录，保留已恢复的目录和断开的链接。
        if (await store.exists(binding.checkoutPath))
          throw new Error("External worktree directory exists; refresh before removing the record");
        // 外部树只解除登记，绝不调用清理 Git 和会话的 discard。原别名继续指向原绑定，防止串到新会话。
        const detached: WorktreeBinding = {
          ...binding,
          status: "deleted",
          updatedAt: new Date().toISOString(),
        };
        await store.saveBinding(detached);
        return detached;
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
          if (existing.status === "deleted")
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
