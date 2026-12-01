import type { SessionInfo, SessionStorePort, SessionTaskType } from "@lcode/contracts";
import type { LCodeProtocolAgentServerContext } from "./server-types.js";
import { collectSessionFileScopePaths } from "./session-file-scope-paths.js";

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

/**
 * fileScopeOnly 轻量结果：跳过父子会话全量消息与 part 反序列化，仅返回持久化谱系 ID；
 * 当 includeFilePaths=true 时，在单次 RPC 内一并返回未回退的会话修改文件路径列表。
 */
export async function buildFileScopeOnlySubagentsResult(
  context: LCodeProtocolAgentServerContext,
  options: {
    includeFilePaths?: boolean;
    parentSession: SessionInfo;
    revision: number;
    resolveWorkspaceKey: (session: SessionInfo) => Promise<string>;
  },
) {
  const store = context.deps.sessionStore!;
  const fileScopeSessionIds = await collectSessionFileScope(
    store,
    options.parentSession,
    options.resolveWorkspaceKey,
  );
  const fileScopePaths = options.includeFilePaths
    ? await collectSessionFileScopePaths({
        context,
        store,
        parentSession: options.parentSession,
        fileScopeSessionIds,
      })
    : undefined;
  return {
    revision: options.revision,
    childSessionIds: fileScopeSessionIds.filter((id) => id !== options.parentSession.id),
    fileScopeSessionIds,
    ...(fileScopePaths !== undefined ? { fileScopePaths } : {}),
    running: [],
    ended: { total: 0, items: [] },
  };
}

export async function loadPersistedSubagentChildren(
  context: LCodeProtocolAgentServerContext,
  store: SessionStorePort,
  parentSessionId: SessionInfo["id"],
  childSessionIds: readonly string[],
) {
  const childEntries = await Promise.all(
    childSessionIds.map(async (childSessionId) => {
      const childSession = await store.getSession(childSessionId as SessionInfo["id"]);
      if (
        !childSession ||
        childSession.taskType !== "subagent_child" ||
        childSession.parentID !== parentSessionId
      ) {
        return null;
      }
      const childMessages = await store.messages({ sessionID: childSession.id });
      const liveChild = context.sessions.get(childSessionId);
      const childProjection = liveChild
        ? await liveChild.app.runtime.getProjection().catch(() => undefined)
        : undefined;
      return { childMessages, childProjection, childSession, childSessionId };
    }),
  );
  return childEntries.filter((entry): entry is NonNullable<typeof entry> => entry !== null);
}
