export interface SidebarScopeDiff {
  /** 首次挂载或全局刷新维度变化，需全量拉取当前全部工作区。 */
  fullRefresh: boolean;
  /** 新增或签名（服务实例、连接会话、lifecycle revision 等）发生变化的 scopeKey 列表。 */
  changedScopes: string[];
  /** 已从当前工作区列表移除的 scopeKey 列表。 */
  removedScopes: string[];
}

/**
 * 计算侧栏工作树 / 协作集按 scope 粒度的增量刷新计划。
 * 修复原因：原先把全部 20+ 个工作区拼成单一全局签名，单个远端工作区连接或单个项目的 lifecycle revision 递增时，
 * 会无条件对全部未变化本地工作区重发 `worktree.list` 与 `projectExecutionSet.list` 并取消其它在途请求。
 */
export function diffSidebarScopeSignatures(
  previous: ReadonlyMap<string, string> | null,
  next: ReadonlyMap<string, string>,
): SidebarScopeDiff {
  if (!previous) {
    return {
      fullRefresh: true,
      changedScopes: [...next.keys()],
      removedScopes: [],
    };
  }
  const changedScopes: string[] = [];
  for (const [key, signature] of next) {
    if (previous.get(key) !== signature) {
      changedScopes.push(key);
    }
  }
  const removedScopes: string[] = [];
  for (const key of previous.keys()) {
    if (!next.has(key)) {
      removedScopes.push(key);
    }
  }
  return {
    fullRefresh: false,
    changedScopes,
    removedScopes,
  };
}
