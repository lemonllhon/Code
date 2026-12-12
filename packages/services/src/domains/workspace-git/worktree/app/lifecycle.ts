import { resolve } from "node:path";
import { preparationIssue } from "./recovery.js";
import { createBindingReadiness } from "./bindingHealth.js";
import { replaceRemoteWorkspaceIdentityPath, runtimeEnvironmentErrorSchema } from "@lcode/shared";
import type { CheckoutLease, WorktreeBinding, WorktreeScope } from "../contract.js";
import type { WorktreePreparationRequest } from "../ownedBindingContract.js";
import type { WorktreeContext } from "./ports.js";
import { prepareBindingEnvironment } from "./bindingEnvironment.js";
import { registerWorktreeSessionAlias } from "./sessionAliases.js";
import type { CheckoutCoordinator } from "../nodeTypes.js";
import {
  assertPreparationActive,
  preparationProgress,
  resumeCancelledBinding,
} from "./preparation.js";
import { captureForkSource } from "./forkSource.js";
import { reserveTaskBranch } from "./branchNaming.js";
import { worktreeCapability, mappedSourcePath, canonicalSourcePath } from "./capability.js";
import { bindingKey, createWorktreeBindingLookup } from "./bindingLookup.js";
import { resolveBindingRuntime, cancelBindingRuntime } from "./runtimeEnvironment.js";
export function createWorktreeLifecycle(context: WorktreeContext, checkout: CheckoutCoordinator) {
  const { git, store } = context;
  const capability = (params: WorktreeScope & { sourceFolderPaths?: string[] }) =>
    worktreeCapability(git, params);
  const ready = createBindingReadiness(context);
  async function prepare(params: WorktreePreparationRequest): Promise<WorktreeBinding> {
    if (
      (!params.taskId?.trim() &&
        params.ownerRef?.kind !== "executionSet" &&
        params.ownerRef?.kind !== "worktree") ||
      !params.requestId.trim()
    )
      throw new Error("Worktree request and explicit owner are required");
    if (params.ownerRef?.kind === "executionSet" && params.taskId)
      throw new Error("Execution set bindings cannot use a synthetic task ID");
    const id = params.resumeBindingId || bindingKey(context, params);
    if (params.cancel) {
      const cancelled = await store.lock(store.key(`preparation-claim:${id}`), async () => {
        const binding = await store.readBinding(id);
        if (!binding || binding.requestId !== params.requestId)
          throw new Error("Preparation request does not match its owner");
        if (binding.status === "ready" || binding.status === "cancelled") return binding;
        if (!["preparing", "failed"].includes(binding.status))
          throw new Error("Worktree cannot be cancelled in its current state");
        await store.cancelPreparation(id);
        if (binding.status === "failed") {
          try {
            await assertPreparationActive(context, binding);
          } catch {
            /* 取消标记已持久化。 */
          }
          return (await store.readBinding(id))!;
        }
        return {
          ...binding,
          preparation: binding.preparation
            ? { ...binding.preparation, cancelRequested: true }
            : undefined,
        };
      });
      if (cancelled.status !== "ready") await cancelBindingRuntime(context, cancelled);
      return cancelled;
    }
    if (params.parentBinding && params.taskId) {
      const request = { ...params, taskId: params.taskId };
      const register = () =>
        registerWorktreeSessionAlias(context, request, id, async (binding) => {
          await ready(binding);
          await resolveBindingRuntime(context, binding);
        });
      const parent = await store.readBinding(params.parentBinding.bindingId);
      if (parent?.ownerRef?.kind === "executionSet") {
        // 成员复用必须先取得原工作集 admission，不能仅放开 alias 判断而漏掉停止/删除关联。
        if (!context.memberReuse) throw new Error("Execution set member reuse is unavailable");
        return context.memberReuse.admit(request, parent, register);
      }
      return register();
    }
    const creationFingerprint = store.key(
      JSON.stringify({
        workspacePath: resolve(params.workspacePath),
        workspaceIdentity: params.workspaceIdentity?.trim() || "",
        projectId: params.projectId ?? "",
        baseRef: params.baseRef?.trim() || "HEAD",
        branchName: params.branchName,
        rootDirectory: params.rootDirectory,
        directoryName: params.directoryName,
        sourceFolderPaths: (params.sourceFolderPaths ?? []).map((path) => resolve(path)),
        forkSource: params.forkSource,
        ...(params.creationRequest ? { creationRequest: params.creationRequest } : {}),
      }),
    );
    return store.lock(id, async () => {
      let binding = await store.readBinding(id);
      if (binding && ["deleting", "deleted"].includes(binding.status))
        throw new Error("Worktree has been deleted; create a new task");
      if (await store.readAlias(id))
        throw new Error("Forked session already uses its parent worktree");
      if (binding && !params.resumeBindingId && binding.creationFingerprint !== creationFingerprint)
        throw new Error(
          "Worktree creation scope or base changed; use the original immutable binding",
        );
      const isCancelled =
        Boolean(binding) &&
        (binding!.status === "cancelled" || (await store.isPreparationCancelled(id)));
      const canResumeCancelled =
        Boolean(params.resumeBindingId) ||
        (Boolean(params.retrySetup) &&
          binding?.ownerRef?.kind === "worktree" &&
          Boolean(binding.creationRequest));
      if (isCancelled && !canResumeCancelled)
        throw new Error("Worktree preparation cancelled; submit a new request");
      const policy = binding
        ? binding.environmentRef
          ? "managed"
          : (binding.environmentPolicy ?? "local")
        : params.environmentPolicy === "managed"
          ? "managed"
          : "local";
      if (
        binding &&
        params.environmentPolicy &&
        params.environmentPolicy !== "inherit" &&
        params.environmentPolicy !== policy
      )
        throw new Error("Worktree environment policy cannot change on an existing binding");
      if (
        policy === "managed" &&
        (!context.prepareRuntimeEnvironment || !context.resolveRuntimeEnvironment) &&
        !params.recoveryVersion &&
        !binding?.recovery
      )
        throw new Error("Managed runtime environment capability is unavailable");
      if (binding && ["archiving", "archived", "restoring", "updating"].includes(binding.status))
        throw new Error(
          "Worktree is archived or has a pending lifecycle operation; finish it before continuing",
        );
      if (binding?.status === "ready") {
        await ready(binding);
        await resolveBindingRuntime(context, binding);
        return binding;
      }
      if (isCancelled && binding && canResumeCancelled) {
        binding = await resumeCancelledBinding(context, binding);
      } else if (
        binding?.recovery &&
        !params.resumeBindingId &&
        ["needsDecision", "repairing", "deferred"].includes(binding.recovery.environmentStatus)
      )
        return binding;
      if (!binding) {
        const capabilities = await capability(params);
        if (!capabilities.supported) throw new Error(capabilities.reason);
        const info = await git.inspect(params.workspacePath);
        const { checkoutPath, checkoutRoot, checkoutName } = await store.allocateCheckout(
          id,
          info.root,
          info.commonDirectory,
          { ...params },
        );
        const baseRef = params.baseRef?.trim() || "HEAD";
        if (baseRef.startsWith("-") || [...baseRef].some((char) => char.charCodeAt(0) <= 32))
          throw new Error("Invalid worktree base ref");
        const baseCommit = await git.command(info.root, [
          "rev-parse",
          "--verify",
          `${baseRef}^{commit}`,
        ]);
        // 先规范化软链接下的源路径再映射工作树；originalWorkspacePath 保留原值供 CLI 校验 origin。
        const canonicalWorkspacePath = await canonicalSourcePath(git, params.workspacePath);
        const canonicalSourceFolders = await Promise.all(
          (params.sourceFolderPaths ?? []).map((path) => canonicalSourcePath(git, path)),
        );
        const workspacePath = mappedSourcePath(info.root, checkoutPath, canonicalWorkspacePath);
        const workspaceIdentity = params.workspaceIdentity?.startsWith("remote:")
          ? (replaceRemoteWorkspaceIdentityPath(params.workspaceIdentity, workspacePath) ??
            undefined)
          : params.workspaceIdentity?.trim() || undefined;
        if (params.workspaceIdentity?.startsWith("remote:") && !workspaceIdentity)
          throw new Error("Invalid remote workspace identity");
        const now = new Date().toISOString();
        binding = {
          id,
          creationFingerprint,
          creationRequest: params.creationRequest,
          displayName: params.creationRequest?.displayName,
          taskId: params.taskId,
          requestId: params.requestId,
          projectId: params.projectId,
          ...(params.ownerRef
            ? {
                ownerRef: params.ownerRef,
                ...(params.ownerRef.kind === "executionSet"
                  ? { consumers: [{ owner: params.ownerRef, operationId: params.requestId }] }
                  : {}),
              }
            : {}),
          environmentPolicy: policy,
          originalWorkspacePath: params.workspacePath,
          originalWorkspaceIdentity: params.workspaceIdentity,
          repositoryRoot: info.root,
          commonDirectory: info.commonDirectory,
          checkoutPath,
          checkoutRoot,
          checkoutName,
          workspacePath,
          workspaceIdentity,
          branch: `lcode/task-${id}`,
          baseCommit,
          targetBranch: info.branch,
          sourceFolderPaths: canonicalSourceFolders.map((path) =>
            mappedSourcePath(info.root, checkoutPath, path),
          ),
          status: "preparing",
          ...(params.recoveryVersion
            ? {
                recovery: {
                  version: 1 as const,
                  environmentStatus: "notPrepared" as const,
                  issueRevision: 0,
                },
              }
            : {}),
          preparation: {
            stage: "workspace",
            log: "Preparing workspace.\n",
            logTruncated: false,
            cancelRequested: false,
            environmentSource: params.setupCommands ? "explicit" : "none",
          },
          setup: {
            commands: params.setupCommands ?? [],
            copyIgnoredPaths: params.copyIgnoredPaths ?? [],
            copied: false,
            status: "pending",
            nextCommand: 0,
            results: [],
          },
          createdAt: now,
          updatedAt: now,
        };
        binding = await reserveTaskBranch(context, binding, params.taskName, params.branchName);
      }
      if (!params.resumeBindingId) {
        const { checkoutOnly: _c, resumeBindingId: _r, ...plan } = params;
        await store.savePreparationPlan(id, plan);
      }
      if (binding.recovery) {
        binding = {
          ...binding,
          status: "preparing",
          error: undefined,
          preparation: binding.preparation
            ? { ...binding.preparation, cancelRequested: false, runtimeError: undefined }
            : undefined,
          recovery: { ...binding.recovery, environmentStatus: "preparing", issue: undefined },
        };
        await store.saveBinding(binding);
      }
      await store.savePreparationRequest(
        params.workspaceIdentity?.trim() || resolve(params.workspacePath),
        params.requestId,
        id,
      );
      let setupLease: CheckoutLease | undefined;
      try {
        await assertPreparationActive(context, binding);
        if (params.forkSource && !binding.forkSnapshot) {
          binding = await captureForkSource(context, checkout, binding, params.forkSource);
          await store.saveBinding(binding);
        }
        await store.assertManagedPath(binding.checkoutPath);
        const registered = await git.registered(binding.repositoryRoot, binding.checkoutPath);
        if (!registered) {
          if (await store.exists(binding.checkoutPath))
            throw new Error("Worktree destination already exists and is not registered");
          if (binding.status !== "preparing")
            throw new Error("Worktree directory is missing; explicit recovery is required");
          const ref = await git.run({
            cwd: binding.repositoryRoot,
            args: ["show-ref", "--verify", `refs/heads/${binding.branch}`],
          });
          if (ref.exitCode === 0)
            throw new Error(
              "Task branch exists without its managed worktree; manual reconciliation required",
            );
          binding = await preparationProgress(
            context,
            binding,
            "checkout",
            `Checking out ${binding.baseCommit}.\n`,
          );
          await assertPreparationActive(context, binding);
          await git.command(binding.repositoryRoot, [
            "worktree",
            "add",
            "-b",
            binding.branch,
            binding.checkoutPath,
            binding.baseCommit,
          ]);
          // 保留分支名不等于已创建它；只有 Git 成功后才能授权删除，防止失败时认领外部同名 ref。
          binding = { ...binding, ownedBranch: true };
          await store.saveBinding(binding);
          await context.fault("prepare.after-add");
        }
        // fork 文件、工具和 setup 共用唯一独占许可；可信环境 port 复用该 writer，避免二次获取锁。
        setupLease = await checkout.acquire({
          workspacePath: binding.checkoutPath,
          ownerId: `setup:${binding.id}`,
        });
        if (binding.forkSnapshot && !binding.forkFilesRestored) {
          await git.restoreFiles({ ...binding, snapshot: binding.forkSnapshot });
          binding = { ...binding, forkFilesRestored: true };
          await store.saveBinding(binding);
        }
        await ready(binding);
        if (binding.recovery) {
          binding = {
            ...binding,
            creationReceipt: binding.creationReceipt ?? {
              createdAt: new Date().toISOString(),
              baseCommit: binding.baseCommit,
            },
          };
          await store.saveBinding(binding);
          if (params.checkoutOnly) return binding;
        }
        await assertPreparationActive(context, binding);
        binding = await preparationProgress(
          context,
          binding,
          "environment",
          `Worktree created at ${binding.checkoutPath}.\n`,
        );
        binding = await prepareBindingEnvironment(context, binding, params, setupLease);
        binding = await store.lock(store.key(`preparation-claim:${id}`), async () => {
          await assertPreparationActive(context, binding!);
          return preparationProgress(
            context,
            {
              ...binding!,
              status: "ready",
              error: undefined,
              ...(binding!.recovery
                ? {
                    recovery: {
                      ...binding!.recovery,
                      environmentStatus: "ready" as const,
                      issue: undefined,
                      dependenciesUnverified: binding!.environmentPolicy !== "managed",
                      decision: binding!.recovery.decision
                        ? { ...binding!.recovery.decision, completed: true }
                        : undefined,
                    },
                  }
                : {}),
            },
            "ready",
            "Workspace ready. Task checks have not run.\n",
          );
        });
        return binding;
      } catch (error) {
        let latest = (await store.readBinding(id)) ?? binding;
        const runtimeError = runtimeEnvironmentErrorSchema.safeParse(
          error && typeof error === "object" && "runtimeEnvironmentError" in error
            ? error.runtimeEnvironmentError
            : undefined,
        );
        if (runtimeError.success && latest.preparation) {
          latest = {
            ...latest,
            preparation: { ...latest.preparation, runtimeError: runtimeError.data },
          };
          await store.saveBinding(latest);
        }
        if (await store.isPreparationCancelled(id)) await assertPreparationActive(context, latest);
        if (latest.status !== "cancelled") {
          const message = error instanceof Error ? error.message : String(error);
          const failed = latest.recovery
            ? preparationIssue(latest, error)
            : { ...latest, status: "failed" as const, error: message };
          const result = await preparationProgress(
            context,
            failed,
            "failed",
            `Preparation failed: ${message}\n`,
          );
          if (result.recovery) return result;
        }
        throw error;
      } finally {
        if (setupLease) await checkout.release(setupLease);
      }
    });
  }
  const getBinding = createWorktreeBindingLookup(context, ready);
  return { capability, prepare, getBinding, ready };
}
