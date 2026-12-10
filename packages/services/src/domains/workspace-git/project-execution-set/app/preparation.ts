import {
  executionSetPrepareRequestSchema,
  MAX_EXECUTION_SET_BINDING_HISTORY,
  resolveWorkspaceKey,
  type ExecutionSetPrepareRequest,
  type ExecutionSetSnapshot,
} from "@lcode/shared";
import type { ExecutionSetPorts } from "./ports.js";
import {
  assertExecutionSetMemberInOrigin,
  executionSetMemberScope,
  executionSetOwner,
} from "../domain/identity.js";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { readExecutionSetBinding } from "./repositoryBinding.js";
export function createExecutionSetPreparation(
  ports: ExecutionSetPorts,
  save: (snapshot: ExecutionSetSnapshot) => Promise<ExecutionSetSnapshot>,
) {
  const { store, worktrees } = ports;
  async function continuePreparation(
    snapshot: ExecutionSetSnapshot,
    retrySetup = false,
    options?: { replan?: boolean; preserveReady?: boolean },
  ): Promise<ExecutionSetSnapshot> {
    if (snapshot.deletedAt) throw new Error("Execution set was deleted");
    if (snapshot.deletion) throw new Error("Execution set deletion is in progress");
    if (["archived", "archiving", "restoring"].includes(snapshot.status))
      throw new Error("Finish the execution set archive/restore operation before preparing");
    if (options?.replan || !snapshot.repositories.length || snapshot.preflightFailures?.length) {
      let inspecting: (typeof snapshot.projectContext.members)[number] | undefined;
      const failures: NonNullable<ExecutionSetSnapshot["preflightFailures"]> = [];
      try {
        const repositories = new Map<string, ExecutionSetSnapshot["repositories"][number]>();
        const choiceFor = (member: (typeof snapshot.projectContext.members)[number]) =>
          options?.replan && !snapshot.forkSource
            ? member.worktreeChoices?.[snapshot.id]
            : undefined;
        const members = snapshot.projectContext.members.toSorted(
          (a, b) => Number(Boolean(choiceFor(b))) - Number(Boolean(choiceFor(a))),
        );
        for (const member of members) {
          inspecting = member;
          try {
            assertExecutionSetMemberInOrigin(snapshot, member);
            const info = await worktrees.inspectOwnedRepository(
              executionSetMemberScope(snapshot, member.sourcePath),
            );
            // 中文依据：绝对 symlink/junction 可在新 checkout 中继续指向原库，不能只用词法前缀证明隔离。
            if (relative(info.canonicalPath, resolve(member.sourcePath)))
              throw new Error(
                `${member.sourcePath}: select the canonical source directory ${info.canonicalPath}`,
              );
            const suffix = relative(info.root, resolve(member.sourcePath));
            if (suffix === ".." || suffix.startsWith(`..${sep}`) || isAbsolute(suffix))
              throw new Error(`${member.sourcePath}: member is outside its repository source`);
            let repository = repositories.get(info.commonDirectory);
            const choice = choiceFor(member);
            if (!repository) {
              // 中文依据：Git 公共目录相同只说明同库，不能用新 checkout 的路径读取旧绑定。
              const sameRepository = snapshot.repositories.filter(
                (repository) => repository.commonDirectory === info.commonDirectory,
              );
              const frozen = sameRepository.find(
                (repository) =>
                  repository.repositoryRoot === info.root &&
                  JSON.stringify(repository.worktreeChoice) === JSON.stringify(choice),
              );
              const id = store.key(
                JSON.stringify([
                  resolveWorkspaceKey(snapshot.origin),
                  info.commonDirectory,
                  ...(choice || sameRepository.some((entry) => entry.repositoryRoot !== info.root)
                    ? [info.root, choice ?? null]
                    : []),
                ]),
              );
              const baseRef =
                choice?.kind === "create"
                  ? choice.baseRef
                  : (snapshot.baseRefs?.[frozen?.id ?? id] ?? snapshot.baseRefs?.[member.memberId]);
              const source = snapshot.forkSource?.bindings.find(
                (binding) => binding.repositoryId === (member.repositoryId ?? id),
              );
              if (snapshot.forkSource && !source)
                throw new Error(`${member.sourcePath}: fork source repository is missing`);
              const head =
                frozen?.baseRef ??
                (source
                  ? (
                      await worktrees.inspectOwnedRepository({
                        workspacePath: source.workspacePath,
                        workspaceIdentity: source.workspaceIdentity,
                      })
                    ).head
                  : baseRef
                    ? (
                        await worktrees.inspectOwnedRepository({
                          ...executionSetMemberScope(snapshot, member.sourcePath),
                          baseRef,
                        })
                      ).head
                    : info.head);
              repository = {
                ...(options?.preserveReady ? frozen : {}),
                // fork 的冻结成员携带父计划 ID，同组新 owner 可沿用它定位对应来源。
                id: source?.repositoryId ?? frozen?.id ?? id,
                repositoryRoot: info.root,
                commonDirectory: info.commonDirectory,
                baseRef: head,
                branchName:
                  choice?.kind === "create"
                    ? choice.branchName
                    : (frozen?.branchName ?? snapshot.branchNames?.[id]),
                ...(choice ? { worktreeChoice: choice } : {}),
                ...(choice?.kind === "reuse"
                  ? { reuseSourcePath: choice.sourcePath ?? member.sourcePath }
                  : {}),
                memberIds: [],
                status: options?.preserveReady && frozen?.status === "ready" ? "ready" : "planned",
              };
              repositories.set(info.commonDirectory, repository);
            }
            if (repository.repositoryRoot !== info.root)
              throw new Error(
                `${member.sourcePath}: members of one repository must use the same source checkout`,
              );
            if (choice && JSON.stringify(repository.worktreeChoice) !== JSON.stringify(choice))
              throw new Error(
                `${member.sourcePath}: members of one repository must use one worktree choice`,
              );
            const requestedBase = repository.worktreeChoice
              ? undefined
              : (snapshot.baseRefs?.[repository.id] ?? snapshot.baseRefs?.[member.memberId]);
            if (
              requestedBase &&
              (
                await worktrees.inspectOwnedRepository({
                  ...executionSetMemberScope(snapshot, member.sourcePath),
                  baseRef: requestedBase,
                })
              ).head !== repository.baseRef
            )
              throw new Error(
                `${member.sourcePath}: members of one repository must use one base commit`,
              );
            if (suffix && !snapshot.forkSource && repository.worktreeChoice?.kind !== "reuse")
              await worktrees.inspectOwnedRepository({
                ...executionSetMemberScope(snapshot, member.sourcePath),
                baseRef: repository.baseRef,
                requireDirectoryAtRef: true,
              });
            repository.memberIds.push(member.memberId);
          } catch (error) {
            if (!snapshot.recoveryVersion) throw error;
            for (const [key, repository] of repositories)
              if (!repository.memberIds.length) repositories.delete(key);
            failures.push({
              memberId: member.memberId,
              sourcePath: member.sourcePath,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }
        for (const repository of repositories.values()) {
          if (repository.worktreeChoice?.kind === "reuse") {
            // 借用不兼容时先返回可替换的候选；否则其他库已分配的 checkout 会锁住错误选择。
            inspecting = members.find((member) => member.memberId === repository.memberIds[0]);
            if (!(await readExecutionSetBinding(ports, snapshot, repository)))
              throw new Error(`${repository.repositoryRoot}: selected worktree is missing`);
          }
          const names = new Set(
            [
              repository.branchName,
              ...repository.memberIds.map((id) => snapshot.branchNames?.[id]),
            ].filter((name): name is string => Boolean(name)),
          );
          // 同库只有一个分支；在逐库 checkout 之前统一校验，恢复模式也不能为矛盾选择创建半棵树。
          if (names.size > 1)
            throw new Error(
              `${repository.repositoryRoot}: members of one repository must use one new branch name`,
            );
          repository.branchName = [...names][0];
        }
        const known = new Set(
          [...repositories.values()].flatMap((repository) => [
            repository.id,
            ...repository.memberIds,
          ]),
        );
        if (snapshot.recoveryVersion)
          for (const member of snapshot.projectContext.members) known.add(member.memberId);
        if (Object.keys(snapshot.baseRefs ?? {}).some((key) => !known.has(key)))
          throw new Error("A requested base ref does not belong to this execution set");
        if (Object.keys(snapshot.branchNames ?? {}).some((key) => !known.has(key)))
          throw new Error("A requested branch name does not belong to this execution set");
        if (
          new Set([
            ...snapshot.repositories.map(({ id }) => id),
            ...[...repositories.values()].map(({ id }) => id),
          ]).size > MAX_EXECUTION_SET_BINDING_HISTORY
        )
          throw new Error(
            "This workset has reached its historical binding limit. Create a new workset to continue.",
          );
        snapshot = await save({
          ...snapshot,
          repositories: [...repositories.values()].sort((a, b) => a.id.localeCompare(b.id)),
          status: "preparing",
          error: undefined,
          preflightFailure: undefined,
          preflightFailures: failures,
        });
      } catch (error) {
        return save({
          ...snapshot,
          status: "failed",
          error: error instanceof Error ? error.message : String(error),
          preflightFailure: inspecting
            ? {
                memberId: inspecting.memberId,
                sourcePath: inspecting.sourcePath,
                error: error instanceof Error ? error.message : String(error),
              }
            : undefined,
        });
      }
    }
    // 两阶段保证安装失败不会阻断其它库的目录创建；失败成员绝不映射回源目录。
    for (const checkoutOnly of snapshot.recoveryVersion ? [true, false] : [false]) {
      for (const repository of snapshot.repositories) {
        const ownerRef = executionSetOwner(snapshot.id, repository.id);
        const members = snapshot.projectContext.members.filter((member) =>
          repository.memberIds.includes(member.memberId),
        );
        const scope = executionSetMemberScope(snapshot, repository.repositoryRoot);
        try {
          const info = await worktrees.inspectOwnedRepository(scope);
          if (
            info.commonDirectory !== repository.commonDirectory ||
            relative(info.root, repository.repositoryRoot)
          )
            throw new Error("Repository identity changed after planning");
          if (repository.worktreeChoice?.kind === "reuse") {
            const binding = await readExecutionSetBinding(ports, snapshot, repository);
            if (!binding)
              throw new Error(`${repository.repositoryRoot}: selected worktree is missing`);
            repository.bindingId = binding.id;
            repository.branchName = binding.branch;
            repository.environmentStatus = binding.recovery?.environmentStatus;
            repository.status = "ready";
            repository.error = undefined;
            continue;
          }
          // 项目追加成员时原 binding 的创建指纹和文件必须保持原样，只读验证后复用。
          if (options?.preserveReady && repository.status === "ready") {
            const binding = await worktrees.getOwnedBinding({ ...scope, ownerRef });
            if (!binding || binding.id !== repository.bindingId || binding.status !== "ready")
              throw new Error(`${repository.repositoryRoot}: worktree is no longer ready`);
            repository.environmentStatus = binding.recovery?.environmentStatus;
            repository.error = undefined;
            continue;
          }
          if (repository.status !== "ready") {
            repository.status = "preparing";
            repository.error = undefined;
            snapshot = await save({ ...snapshot, status: "preparing" });
          }
          const binding = await worktrees.prepareOwnedBinding({
            ...scope,
            ownerRef,
            requestId: snapshot.requestId,
            ...(snapshot.recoveryVersion
              ? { recoveryVersion: snapshot.recoveryVersion, checkoutOnly }
              : {}),
            // 用户已通过工作集 retry 明确继续准备；不传递此意图会被底层失败步骤的重试保护永久挡住。
            ...(retrySetup ? { retrySetup: true } : {}),
            projectId: snapshot.projectContext.projectId,
            taskName: snapshot.preparationName,
            baseRef: repository.baseRef,
            branchName: repository.branchName,
            ...(snapshot.forkSource
              ? {
                  forkSource: (() => {
                    const source = snapshot.forkSource!.bindings.find(
                      (binding) =>
                        binding.repositoryId === (members[0]?.repositoryId ?? repository.id),
                    )!;
                    return {
                      workspacePath: source.workspacePath,
                      workspaceIdentity: source.workspaceIdentity,
                    };
                  })(),
                }
              : {}),
            sourceFolderPaths: members.map((member) => member.sourcePath),
          });
          repository.bindingId = binding.id;
          repository.checkoutCreated =
            Boolean(binding.creationReceipt) || binding.status === "ready";
          repository.environmentStatus = binding.recovery?.environmentStatus;
          if (checkoutOnly && binding.creationReceipt && !binding.recovery?.issue) {
            snapshot = await save(snapshot);
            continue;
          }
          if (binding.status !== "ready")
            throw new Error(binding.error ?? `Worktree is ${binding.status}`);
          repository.bindingId = binding.id;
          repository.status = "ready";
          repository.error = undefined;
          snapshot = await save(snapshot);
        } catch (error) {
          repository.status = "failed";
          repository.error = error instanceof Error ? error.message : String(error);
          snapshot = await save({
            ...snapshot,
            status: "failed",
            error: `${repository.repositoryRoot}: ${repository.error}`,
          });
          if (!snapshot.recoveryVersion) return snapshot;
        }
      }
    }
    if (
      snapshot.repositories.some((repository) => repository.status !== "ready") ||
      snapshot.preflightFailures?.length
    )
      return save({
        ...snapshot,
        status: "failed",
        error:
          snapshot.repositories.find((repository) => repository.error)?.error ??
          snapshot.preflightFailures?.[0]?.error,
      });
    return save({ ...snapshot, status: "ready", error: undefined });
  }
  return {
    continuePreparation,
    async prepare(raw: ExecutionSetPrepareRequest) {
      const input = executionSetPrepareRequestSchema.parse(raw);
      const id = store.key(
        JSON.stringify([resolveWorkspaceKey(input.projectContext.origin), input.operationId]),
      );
      const fingerprint = store.key(JSON.stringify(input));
      return store.lock(id, async () => {
        let snapshot = await store.read(id);
        if (snapshot && snapshot.fingerprint !== fingerprint)
          throw new Error("Execution set operationId reused with different content");
        if (!snapshot) {
          const now = ports.now();
          snapshot = await save({
            version: 1,
            recoveryVersion: input.recoveryVersion,
            id,
            name: input.name,
            preparationName: input.name,
            revision: 0,
            requestId: input.operationId,
            fingerprint,
            origin: input.projectContext.origin,
            projectContext: input.projectContext,
            baseRefs: input.baseRefs,
            branchNames: input.branchNames,
            forkSource: input.forkSource,
            status: "preflighting",
            repositories: [],
            sessions: [],
            createdAt: now,
            updatedAt: now,
          });
        }
        // 创建重放只对账既有已发布计划；后续成员扩展拥有独立候选日志。
        return continuePreparation(snapshot, false, { preserveReady: snapshot.status === "ready" });
      });
    },
  };
}
