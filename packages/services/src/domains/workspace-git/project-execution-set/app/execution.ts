import type { SessionPreviewMember } from "../contract.js";
import { isAbsolute, relative, resolve, sep } from "node:path";
import {
  replaceRemoteWorkspaceIdentityPath,
  type ExecutionSetSnapshot,
  type ExecutionSetRef,
  type ProjectContextSnapshot,
  resolveWorkspaceKey,
} from "@lcode/shared";
import type {
  CheckoutLease,
  IWorktreeHostService,
  WorktreeScope,
} from "#src/domains/workspace-git/worktree/contract.js";
import type { ExecutionSetPorts } from "./ports.js";
import { readExecutionSetBinding } from "./repositoryBinding.js";

export class ExecutionSetMemberUnavailableError extends Error {
  constructor(
    readonly member: string,
    message: string,
    cause?: unknown,
  ) {
    super(message, { cause });
  }
}

export async function resolveExecutionSetContext(
  ports: ExecutionSetPorts,
  snapshot: ExecutionSetSnapshot,
  options?: {
    metadataOnly?: true;
    projectContext?: ProjectContextSnapshot;
    previewMembers?: SessionPreviewMember[];
  },
) {
  if (snapshot.status !== "ready" || !snapshot.repositories.length)
    throw new Error(snapshot.error ?? "All execution set repositories must be ready");
  const context = structuredClone(options?.projectContext ?? snapshot.projectContext);
  if (!options?.projectContext && !options?.metadataOnly && snapshot.activeMemberIds)
    context.members = context.members.filter((member) =>
      snapshot.activeMemberIds!.includes(member.memberId),
    );
  if (
    context.projectId !== snapshot.projectContext.projectId ||
    (context.executionSetId && context.executionSetId !== snapshot.id) ||
    context.origin.workspacePath !== snapshot.origin.workspacePath ||
    new Set(context.members.map((member) => member.memberId)).size !== context.members.length ||
    resolveWorkspaceKey(context.origin) !== resolveWorkspaceKey(snapshot.origin)
  )
    throw new Error("scope-mismatch: frozen project context belongs to another execution set");
  const reference: ExecutionSetRef = {
    executionSetId: snapshot.id,
    projectId: context.projectId,
    origin: snapshot.origin,
    bindings: [],
  };
  const mapped = new Set<string>();
  const historicalScopes: WorktreeScope[] = [];
  for (const repository of snapshot.repositories) {
    if (repository.status !== "ready" || !repository.bindingId)
      throw new Error(`${repository.repositoryRoot}: repository is not ready`);
    const binding = await readExecutionSetBinding(ports, snapshot, repository, true);
    if (!binding || binding.id !== repository.bindingId)
      throw new Error(`${repository.repositoryRoot}: worktree is no longer ready`);
    const members = context.members.filter(
      (member) =>
        repository.memberIds.includes(member.memberId) &&
        (!member.repositoryId || member.repositoryId === repository.id) &&
        !mapped.has(member.memberId),
    );
    if (members.length && !options?.metadataOnly) {
      try {
        if (binding.status !== "ready") throw new Error(`Worktree is ${binding.status}`);
        await readExecutionSetBinding(ports, snapshot, repository);
      } catch (error) {
        throw new ExecutionSetMemberUnavailableError(
          members[0]!.label || repository.repositoryRoot,
          `${repository.repositoryRoot} (${binding.checkoutPath}): worktree is missing or unavailable; restore the worktree, or remove this directory from the project before sending again. ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    reference.bindings.push({
      repositoryId: repository.id,
      bindingId: binding.id,
      workspacePath: binding.workspacePath,
      ...(binding.workspaceIdentity ? { workspaceIdentity: binding.workspaceIdentity } : {}),
    });
    if (options?.metadataOnly || options?.previewMembers)
      for (const member of snapshot.projectContext.members) {
        if (!repository.memberIds.includes(member.memberId)) continue;
        const child = relative(repository.repositoryRoot, resolve(member.sourcePath));
        if (child === ".." || child.startsWith(`..${sep}`) || isAbsolute(child)) continue;
        const workspacePath = resolve(binding.checkoutPath, child);
        const workspaceIdentity = snapshot.origin.workspaceIdentity
          ? (replaceRemoteWorkspaceIdentityPath(snapshot.origin.workspaceIdentity, workspacePath) ??
            undefined)
          : undefined;
        if (options.metadataOnly) historicalScopes.push({ workspacePath, workspaceIdentity });
        // 历史目录仅用于识别失效链接。活动标志来自本修订经校验的成员和绑定。
        options.previewMembers?.push({
          memberId: member.memberId,
          repositoryId: repository.id,
          bindingId: binding.id,
          sourcePath: member.sourcePath,
          workspacePath,
          workspaceIdentity,
          active: members.some((active) => active.memberId === member.memberId),
        });
      }
    for (const member of members) {
      if (
        snapshot.projectContext.members.find((known) => known.memberId === member.memberId)
          ?.sourcePath !== member.sourcePath
      )
        throw new Error("scope-mismatch: frozen project member source mapping changed");
      const child = relative(repository.repositoryRoot, resolve(member.sourcePath));
      if (child === ".." || child.startsWith(`..${sep}`) || isAbsolute(child)) {
        // 中文依据：恢复准入先读取原绑定证明，再同步最新成员。坏路径不能成为证明，也不能阻断同步移除它。
        if (options?.metadataOnly) continue;
        throw new Error(`${member.sourcePath}: member moved outside its repository`);
      }
      const mappedPath = resolve(binding.checkoutPath, child);
      const mappedIdentity = snapshot.origin.workspaceIdentity
        ? (replaceRemoteWorkspaceIdentityPath(snapshot.origin.workspaceIdentity, mappedPath) ??
          undefined)
        : undefined;
      if (
        options?.projectContext &&
        (member.bindingId !== binding.id ||
          member.repositoryId !== repository.id ||
          member.workspacePath !== mappedPath ||
          (member.workspaceIdentity?.trim() || mappedPath) !==
            (mappedIdentity?.trim() || mappedPath))
      )
        throw new Error("scope-mismatch: frozen project member binding mapping changed");
      member.workspacePath = mappedPath;
      member.workspaceIdentity = snapshot.origin.workspaceIdentity
        ? (replaceRemoteWorkspaceIdentityPath(
            snapshot.origin.workspaceIdentity,
            member.workspacePath,
          ) ?? undefined)
        : undefined;
      member.bindingId = binding.id;
      member.repositoryId = repository.id;
      delete member.worktreeChoices;
      mapped.add(member.memberId);
    }
  }
  if (options?.metadataOnly)
    context.members = context.members.filter((member) => mapped.has(member.memberId));
  else if (context.members.some((member) => !mapped.has(member.memberId)))
    throw new Error("An execution set member has no repository binding");
  const primary =
    context.members.find((member) => member.sourcePath === context.origin.workspacePath) ??
    context.members[0] ??
    reference.bindings[0]!;
  context.execution = {
    workspacePath: primary.workspacePath,
    ...(primary.workspaceIdentity ? { workspaceIdentity: primary.workspaceIdentity } : {}),
  };
  context.executionSetId = snapshot.id;
  return { reference, context, ...(options?.metadataOnly ? { historicalScopes } : {}) };
}

export async function acquireExecutionSetPermits(
  ports: ExecutionSetPorts,
  snapshot: ExecutionSetSnapshot,
  ownerId: string,
  permits: Pick<IWorktreeHostService, "acquireCheckout" | "releaseCheckout">,
  projectContext?: ProjectContextSnapshot,
) {
  const { reference, context } = await resolveExecutionSetContext(ports, snapshot, {
    projectContext,
  });
  const required = new Set(context.members.map((member) => member.repositoryId));
  const leases: CheckoutLease[] = [];
  try {
    for (const binding of reference.bindings
      .filter((binding) => required.has(binding.repositoryId))
      .sort((a, b) => a.workspacePath.localeCompare(b.workspacePath)))
      leases.push(
        await permits.acquireCheckout({
          workspacePath: binding.workspacePath,
          workspaceIdentity: binding.workspaceIdentity,
          ownerId,
          mode: "shared",
        }),
      );
    return leases;
  } catch (error) {
    for (const lease of leases.reverse())
      await permits.releaseCheckout({ token: lease.token, ownerId: lease.ownerId });
    throw error;
  }
}
