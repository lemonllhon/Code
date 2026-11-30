import type { SessionInfo, SessionStorePort, SessionTaskType } from "@lcode/contracts";

const EXECUTION_CHILD_TYPES: SessionTaskType[] = [
  "subagent_child",
  "workflow_child",
  "nested_workflow_child",
];

/** Host 只沿持久化的修改谱系读取，actor 预分配或已失效的 ID 不是会话事实。 */
export async function collectSessionFileScope(
  store: Pick<SessionStorePort, "listSessions">,
  parent: SessionInfo,
  resolveWorkspaceKey: (session: SessionInfo) => Promise<string>,
): Promise<string[]> {
  const sessions = [parent];
  const workspaceKey = await resolveWorkspaceKey(parent);
  const visited = new Set<string>([parent.id]);
  for (let index = 0; index < sessions.length; index++) {
    const owner = sessions[index]!;
    const children = await store.listSessions({
      parentID: owner.id,
      taskTypes: EXECUTION_CHILD_TYPES,
      includeArchived: true,
    });
    for (const child of children) {
      // 测试/嵌入 adapter 也必须满足关系与 identity，不能把宽查询结果当成权威范围。
      if (
        child.parentID !== owner.id ||
        !EXECUTION_CHILD_TYPES.includes(child.taskType) ||
        visited.has(child.id)
      )
        continue;
      // 旧 child 没有 workspaceID 时，沿用历史读取的父绑定/origin 解析，不能被 SQL identity 过滤漏掉。
      if ((await resolveWorkspaceKey(child)) !== workspaceKey) continue;
      visited.add(child.id);
      sessions.push(child);
    }
  }
  return sessions.map((session) => session.id);
}

/** fileScopeOnly 轻量结果：跳过父子会话全量消息与 part 反序列化，仅返回持久化谱系 ID。 */
export async function buildFileScopeOnlySubagentsResult(options: {
  store: Pick<SessionStorePort, "listSessions">;
  parentSession: SessionInfo;
  revision: number;
  resolveWorkspaceKey: (session: SessionInfo) => Promise<string>;
}) {
  const fileScopeSessionIds = await collectSessionFileScope(
    options.store,
    options.parentSession,
    options.resolveWorkspaceKey,
  );
  return {
    revision: options.revision,
    childSessionIds: fileScopeSessionIds.filter((id) => id !== options.parentSession.id),
    fileScopeSessionIds,
    running: [],
    ended: { total: 0, items: [] },
  };
}
