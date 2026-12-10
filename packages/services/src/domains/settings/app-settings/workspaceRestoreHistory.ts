import {
  buildRemoteWorkspaceIdentity,
  type AppSettings,
  type PersistedWorkspaceSessionEntry,
} from "@lcode/shared";

function remoteIdentity(entry: Extract<PersistedWorkspaceSessionEntry, { kind: "remote" }>) {
  return (
    entry.workspaceIdentity?.trim() ||
    buildRemoteWorkspaceIdentity(entry.workspacePath, entry.target)
  );
}

/** 在设置写锁内校验整块复原快照，防止仍开着的窗口把已删除项目写回。 */
export function reconcileWorkspaceRestoreAfterRemoval(
  current: AppSettings,
  patch: Partial<Pick<AppSettings, "lastWorkspaceSession" | "lastActiveTabIndex">>,
): Partial<Pick<AppSettings, "lastWorkspaceSession" | "lastActiveTabIndex">> {
  const incoming = patch.lastWorkspaceSession;
  if (!incoming || !current.projectMutationReceipts?.some((receipt) => receipt.removal)) return {};

  const liveProjectIds = new Set(current.projectDefinitions?.projects.map(({ id }) => id));
  const removedProjectIds = new Set<string>();
  const remoteCutoffs = new Map<string, number>();
  for (const { removal } of current.projectMutationReceipts) {
    if (!removal) continue;
    if (!liveProjectIds.has(removal.projectId)) removedProjectIds.add(removal.projectId);
    const key = removal.workspaceIdentity;
    if (key) remoteCutoffs.set(key, Math.max(remoteCutoffs.get(key) ?? 0, removal.removedAt));
  }

  function isRemoved(entry: PersistedWorkspaceSessionEntry): boolean {
    if (entry.localProjectId && removedProjectIds.has(entry.localProjectId)) return true;
    if (
      entry.kind !== "remote" ||
      (entry.localProjectId && liveProjectIds.has(entry.localProjectId))
    )
      return false;
    const cutoff = remoteCutoffs.get(remoteIdentity(entry));
    return cutoff !== undefined && entry.lastOpenedAt <= cutoff;
  }
  if (!incoming.some(isRemoved)) return {};

  // 同身份新连接已经写入时，以旧快照中的位置恢复它。缺席的条目仍允许被显式关闭。
  const incomingRemote = new Set(
    incoming.flatMap((entry) =>
      entry.kind === "remote" && !isRemoved(entry) ? [remoteIdentity(entry)] : [],
    ),
  );
  const freshRemote = new Map(
    (current.lastWorkspaceSession ?? []).flatMap((entry) => {
      if (entry.kind !== "remote" || isRemoved(entry)) return [];
      const key = remoteIdentity(entry);
      const cutoff = remoteCutoffs.get(key);
      return cutoff !== undefined && entry.lastOpenedAt > cutoff ? [[key, entry] as const] : [];
    }),
  );
  const lastWorkspaceSession = incoming.flatMap((entry) => {
    if (!isRemoved(entry)) return [entry];
    if (entry.kind !== "remote") return [];
    const key = remoteIdentity(entry);
    const fresh = freshRemote.get(key);
    if (!fresh || incomingRemote.has(key)) return [];
    incomingRemote.add(key);
    return [fresh];
  });
  return {
    lastWorkspaceSession,
    lastActiveTabIndex: Math.min(
      patch.lastActiveTabIndex ?? current.lastActiveTabIndex ?? 0,
      Math.max(0, lastWorkspaceSession.length - 1),
    ),
  };
}
