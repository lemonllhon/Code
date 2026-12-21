import { z } from "zod";
import {
  isRemoteWorkspaceIdentity,
  localProjectPathKey,
  type LCodeSessionTaskCleanupParams,
  type LCodeSessionTaskCleanupResult,
} from "@lcode/shared";
import type { SqliteStoreAccess } from "./store-access.js";

const JOURNAL_NAMESPACE = "task-cleanup";
const JOURNAL_KEY_PREFIX = "session-ids:";
const WORKTREE_BINDING_ENTRY = "runtime/worktree_binding";
const journalSchema = z.array(z.string().min(1));
const TOP_LEVEL_TASK_TYPES = new Set(["interactive", "fork", "workflow_parent"]);

function matchesScopeKey(
  candidatePath: string | null | undefined,
  candidateIdentity: string | null | undefined,
  expectedPath: string,
  expectedIdentity: string | undefined,
): boolean {
  const candidateKey = candidateIdentity?.trim() || candidatePath?.trim() || "";
  const expectedKey = expectedIdentity?.trim() || expectedPath.trim();
  if (!candidateKey || !expectedKey) return false;
  if (candidateKey === expectedKey) return true;
  if (isRemoteWorkspaceIdentity(candidateKey) || isRemoteWorkspaceIdentity(expectedKey)) {
    return false;
  }
  return localProjectPathKey(candidateKey) === localProjectPathKey(expectedKey);
}

/**
 * 单任务物理清理：只展开该顶层任务拥有的内部隐藏子会话（subagent / workflow child / side chat / repair）
 * 与 dwf_actor 运行记录，绝不连带删除已分叉出去的独立顶层会话（fork / interactive / workflow_parent）。
 */
const SELECT_OWNED_INTERNAL_DESCENDANTS = `
  with recursive owned(id) as (
    select ?
    union
    select c.id
    from session c
    join owned p on (
      c.parent_id = p.id
      or exists (
        select 1 from session_task_link l
        where l.parent_session_id = p.id and l.child_session_id = c.id
      )
      or exists (
        select 1 from workflow_activity a
        join workflow_run r on r.id = a.run_id
        where r.parent_session_id = p.id and a.child_session_id = c.id
      )
    )
    where coalesce(c.task_type, 'interactive') not in ('interactive', 'fork', 'workflow_parent')
  )
  select id from owned order by id
`;

const SELECT_DWF_ACTOR_SESSIONS = `
  select distinct a.session_id as id
  from dwf_actor a
  join dwf_run r on r.id = a.run_id
  where r.parent_session_id = ?
    and a.session_id is not null
    and trim(a.session_id) <> ''
`;

export const taskCleanupMethods = {
  async taskCleanup(
    this: SqliteStoreAccess,
    input: LCodeSessionTaskCleanupParams,
  ): Promise<LCodeSessionTaskCleanupResult> {
    const scope = input.workspaceIdentity?.trim() || input.workspacePath;
    const rootId = input.rootSessionId;
    const journalKey = `${JOURNAL_KEY_PREFIX}${rootId}`;

    const read = (): string[] => {
      const journalRow = this.db
        .prepare(
          "select value from local_setting where scope='global' and scope_id=? and namespace=? and key=?",
        )
        .get(scope, JOURNAL_NAMESPACE, journalKey) as { value: string } | undefined;
      const journalIds = journalRow ? journalSchema.parse(JSON.parse(journalRow.value)) : [];

      const root = this.db
        .prepare("select id, directory, workspace_id, task_type from session where id = ?")
        .get(rootId) as
        | { id: string; directory: string; workspace_id: string | null; task_type: string | null }
        | undefined;
      if (!root) {
        return [...new Set(journalIds)].sort();
      }
      if (!TOP_LEVEL_TASK_TYPES.has(root.task_type || "interactive")) {
        throw new Error("Target session is not a standalone top-level task");
      }

      const bindingRow = this.db
        .prepare(
          "select data from session_entry where session_id = ? and type = ? order by time_created desc, rowid desc limit 1",
        )
        .get(rootId, WORKTREE_BINDING_ENTRY) as { data: string } | undefined;
      let bindingMatches = false;
      if (bindingRow?.data) {
        try {
          const parsed = JSON.parse(bindingRow.data) as {
            originWorkspacePath?: string;
            originWorkspaceIdentity?: string;
            workspacePath?: string;
            workspaceIdentity?: string;
            executionSetRef?: { origin?: { workspacePath?: string; workspaceIdentity?: string } };
          };
          bindingMatches =
            matchesScopeKey(
              parsed.originWorkspacePath,
              parsed.originWorkspaceIdentity,
              input.workspacePath,
              input.workspaceIdentity,
            ) ||
            matchesScopeKey(
              parsed.workspacePath,
              parsed.workspaceIdentity,
              input.workspacePath,
              input.workspaceIdentity,
            ) ||
            matchesScopeKey(
              parsed.executionSetRef?.origin?.workspacePath,
              parsed.executionSetRef?.origin?.workspaceIdentity,
              input.workspacePath,
              input.workspaceIdentity,
            );
        } catch {
          bindingMatches = false;
        }
      }
      const directMatches = matchesScopeKey(
        root.directory,
        root.workspace_id,
        input.workspacePath,
        input.workspaceIdentity,
      );
      if (!directMatches && !bindingMatches) {
        throw new Error("Session is outside the confirmed task cleanup scope");
      }

      const ownedRows = this.db
        .prepare(SELECT_OWNED_INTERNAL_DESCENDANTS)
        .all(rootId) as { id: string }[];
      const actorIds: string[] = [];
      const actorStmt = this.db.prepare(SELECT_DWF_ACTOR_SESSIONS);
      for (const row of ownedRows) {
        const actors = actorStmt.all(row.id) as { id: string }[];
        for (const actor of actors) actorIds.push(actor.id);
      }
      return [
        ...new Set([...ownedRows.map((row) => row.id), ...actorIds, ...journalIds]),
      ].sort();
    };

    if (input.includeMessageCount) {
      // 预览只读，先校验工作区归属。读不到根会话时不能通过裸 ID 统计其他项目消息。
      if (input.sessionIds !== undefined) throw new Error("Message count is query-only");
      const sessionIds = read();
      const count = sessionIds.includes(rootId)
        ? (this.db
            .prepare("select count(*) as total from message where session_id = ?")
            .get(rootId) as { total: number })
        : undefined;
      return { sessionIds, messageCount: count?.total ?? 0 };
    }
    if (input.sessionIds === undefined) return { sessionIds: read() };

    this.throwBeforeWrite();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const allowed = read();
      const ids = [...new Set(input.sessionIds)].sort();
      if (ids.some((id) => !allowed.includes(id))) {
        throw new Error("Session is outside the confirmed task cleanup scope");
      }
      if (ids.length !== allowed.length) {
        throw new Error("Task cleanup set changed; query again before deleting");
      }
      if (ids.length > 0) {
        const now = Date.now();
        this.db
          .prepare(
            `insert into local_setting(scope,scope_id,namespace,key,value,schema_version,time_created,time_updated)
             values('global',?,?,?,?,1,?,?)
             on conflict(scope,scope_id,namespace,key) do update set value=excluded.value,time_updated=excluded.time_updated`,
          )
          .run(scope, JOURNAL_NAMESPACE, journalKey, JSON.stringify(ids), now, now);
      }
      for (const id of ids) {
        this.db.prepare("delete from input_history where session_id = ?").run(id);
        this.db.prepare("delete from dwf_run where parent_session_id = ?").run(id);
        this.db.prepare("delete from workflow_run where parent_session_id = ?").run(id);
        this.db.prepare("delete from session where id = ?").run(id);
      }
      this.db.exec("COMMIT");
      return { sessionIds: ids };
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  },
};
