import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type { JournalStorePort, WorkflowJournalOwnerLease } from "@lcode/dynamic-workflow";
import {
  currentWorkflowProcessIdentity,
  probeWorkflowOwner,
  type WorkflowProcessIdentity,
} from "../../workflow-process-owner.js";

const OWNER_NAMESPACE = "workflow.execution";
const OWNER_KEY = "owner";
const SAVEPOINT = "workflow_owner_write";
const WRITES = new Set([
  "createRun",
  "updateRunStatus",
  "updateRunUsage",
  "putActor",
  "putNode",
  "appendEvent",
]);
const ownerSchema = z
  .object({
    version: z.literal(1),
    token: z.string().min(1),
    generation: z.number().int().positive(),
    workspaceKey: z.string().min(1),
    state: z.enum(["active", "retired"]),
    hostId: z.string().min(1),
    processId: z.number().int().positive(),
    startedAt: z.number().finite(),
  })
  .strict();

export class WorkflowExecutionOwnerError extends Error {
  constructor(
    readonly code: "owner_active" | "owner_unknown" | "owner_changed",
    readonly unknownCause?:
      | "invalid_binding"
      | "workspace_mismatch"
      | "process_unverified"
      | "legacy_run_without_binding",
  ) {
    super(`Workflow execution unavailable: ${code}`);
    this.name = "WorkflowExecutionOwnerError";
  }
}

/**
 * 只读探测该父会话是否存在真实的 workflow execution owner 冲突或未收口 run。
 *
 * 根因：会话关闭时 release() 会把 local_setting 中的 workflow.execution/owner 更新为
 * state="retired" 而非删除该行；原先只查 "select 1 ... limit 1" 会把 100% 曾打开过的
 * 历史会话都判为需要同步完整激活，导致 Read-First 冷订阅完全未命中。
 * 修复依据：复用 acquireWorkflowJournalOwner 同一校验口径（纯只读、不写库、不获取 lease）：
 * 仅当存在未收口 pending/running run、损坏/跨工作区绑定，或 active owner 仍指向存活/未知进程时返回 true；
 * 正常 retired 或旧进程已退出（ESRCH/已回收）的同工作区记录安全返回 false，放行 Read-First。
 */
export async function hasWorkflowJournalOwnerOrActiveRun(
  db: DatabaseSync,
  input: {
    parentSessionId: string;
    workspaceKey: string;
    processIdentity?: WorkflowProcessIdentity;
    probeOwner?: (
      owner: WorkflowProcessIdentity,
      current: WorkflowProcessIdentity,
    ) => Promise<"alive" | "retired" | "unknown">;
  },
): Promise<boolean> {
  const { parentSessionId, workspaceKey } = input;
  const activeRun = db
    .prepare(
      "select 1 from dwf_run where parent_session_id = ? and status in ('pending', 'running') limit 1",
    )
    .get(parentSessionId);
  if (activeRun !== undefined) return true;
  const ownerRow = db
    .prepare(
      "select value from local_setting where scope = 'session' and scope_id = ? and namespace = ? and key = ? limit 1",
    )
    .get(parentSessionId, OWNER_NAMESPACE, OWNER_KEY) as { value: string } | undefined;
  if (ownerRow === undefined) return false;
  let parsed: ReturnType<typeof ownerSchema.safeParse>;
  try {
    parsed = ownerSchema.safeParse(JSON.parse(ownerRow.value));
  } catch {
    return true;
  }
  if (!parsed.success) return true;
  if (parsed.data.workspaceKey !== workspaceKey) return true;
  if (parsed.data.state === "retired") return false;
  const identity = input.processIdentity ?? currentWorkflowProcessIdentity();
  const state = await (input.probeOwner ?? probeWorkflowOwner)(parsed.data, identity);
  return state !== "retired";
}

/** 现有 KV 中保存一个执行 lease；没有 schema migration，也不复制 run 状态。 */
export async function acquireWorkflowJournalOwner(options: {
  db: DatabaseSync;
  journal: JournalStorePort;
  parentSessionId: string;
  workspaceKey: string;
  processIdentity?: WorkflowProcessIdentity;
  probeOwner?: (
    owner: WorkflowProcessIdentity,
    current: WorkflowProcessIdentity,
  ) => Promise<"alive" | "retired" | "unknown">;
}): Promise<WorkflowJournalOwnerLease> {
  const { db, journal, parentSessionId, workspaceKey } = options;
  const read = () =>
    (
      db
        .prepare(
          "select value from local_setting where scope = 'session' and scope_id = ? and namespace = ? and key = ?",
        )
        .get(parentSessionId, OWNER_NAMESPACE, OWNER_KEY) as { value: string } | undefined
    )?.value;
  const expected = read();
  const identity = options.processIdentity ?? currentWorkflowProcessIdentity();
  let generation = 1;
  if (expected !== undefined) {
    let parsed: ReturnType<typeof ownerSchema.safeParse>;
    try {
      parsed = ownerSchema.safeParse(JSON.parse(expected));
    } catch {
      throw new WorkflowExecutionOwnerError("owner_unknown", "invalid_binding");
    }
    if (!parsed.success) throw new WorkflowExecutionOwnerError("owner_unknown", "invalid_binding");
    if (parsed.data.workspaceKey !== workspaceKey)
      throw new WorkflowExecutionOwnerError("owner_unknown", "workspace_mismatch");
    const owner = parsed.data;
    if (owner.state === "active") {
      const state = await (options.probeOwner ?? probeWorkflowOwner)(owner, identity);
      if (state === "alive") throw new WorkflowExecutionOwnerError("owner_active");
      if (state === "unknown")
        throw new WorkflowExecutionOwnerError("owner_unknown", "process_unverified");
    }
    generation = owner.generation + 1;
  } else {
    // 旧版本未携带 owner 时，空本地注册表不能证明 journal 中的运行已经死亡。
    const active = db
      .prepare(
        "select 1 from dwf_run where parent_session_id = ? and status in ('pending', 'running') limit 1",
      )
      .get(parentSessionId);
    if (active)
      throw new WorkflowExecutionOwnerError("owner_unknown", "legacy_run_without_binding");
  }
  const record = {
    version: 1 as const,
    token: randomUUID(),
    generation,
    workspaceKey,
    state: "active" as const,
    ...identity,
  };
  const value = JSON.stringify(record);
  const now = Date.now();
  const claimed = db
    .prepare(`insert into local_setting (scope, scope_id, namespace, key, value, schema_version, time_created, time_updated)
    values ('session', ?, ?, ?, ?, 1, ?, ?)
    on conflict(scope, scope_id, namespace, key) do update set value = excluded.value, time_updated = excluded.time_updated
    where local_setting.value = ?`)
    .run(parentSessionId, OWNER_NAMESPACE, OWNER_KEY, value, now, now, expected ?? null);
  if (!claimed.changes) throw new WorkflowExecutionOwnerError("owner_changed");
  const assertOwned = () => {
    if (read() !== value) throw new WorkflowExecutionOwnerError("owner_changed");
  };
  const guarded = <T>(operation: () => T): T => {
    // 校验和写入必须处于同一 SQLite 事务，不能 await 后用旧 token 写新代。
    db.exec(`savepoint ${SAVEPOINT}`);
    try {
      // SAVEPOINT 是延迟事务；先 SELECT owner 会在并发连接提交后留下旧 WAL 快照，
      // 后续 appendEvent 升级写锁即报 SQLITE_BUSY_SNAPSHOT，busy_timeout 也无法等待解决。
      // 第一条语句用完整 owner 值做条件 UPDATE，先取得写锁并完成 fencing；值和时间均不变。
      const owned = db
        .prepare(
          "update local_setting set value = value where scope = 'session' and scope_id = ? and namespace = ? and key = ? and value = ?",
        )
        .run(parentSessionId, OWNER_NAMESPACE, OWNER_KEY, value);
      if (!owned.changes) throw new WorkflowExecutionOwnerError("owner_changed");
      const result = operation();
      db.exec(`release savepoint ${SAVEPOINT}`);
      return result;
    } catch (error) {
      db.exec(`rollback to savepoint ${SAVEPOINT}`);
      db.exec(`release savepoint ${SAVEPOINT}`);
      throw error;
    }
  };
  const assertRunScope = (runId: string) => {
    const run = journal.getRun(runId);
    if (run && run.parentSessionId !== parentSessionId)
      throw new WorkflowExecutionOwnerError("owner_changed");
  };
  const ownedJournal = new Proxy(journal, {
    get(target, key) {
      const member = Reflect.get(target, key, target);
      if (typeof member !== "function") return member;
      if (!WRITES.has(String(key))) return member.bind(target);
      return (...args: unknown[]) =>
        guarded(() => {
          if (key === "createRun") {
            if ((args[0] as { parentSessionId?: string }).parentSessionId !== parentSessionId)
              throw new WorkflowExecutionOwnerError("owner_changed");
          } else
            assertRunScope(
              typeof args[0] === "string" ? args[0] : (args[0] as { runId: string }).runId,
            );
          return member.apply(target, args);
        });
    },
  });
  return {
    journal: ownedJournal,
    generation,
    assertOwned,
    reconcileInterrupted: (runId, status, settlement) =>
      guarded(() => {
        assertRunScope(runId);
        if (
          journal.getRun(runId)?.status !== status ||
          (status !== "pending" && status !== "running")
        )
          return false;
        journal.updateRunStatus(runId, "stopped", settlement);
        return true;
      }),
    release() {
      db.prepare(
        "update local_setting set value = ?, time_updated = ? where scope = 'session' and scope_id = ? and namespace = ? and key = ? and value = ?",
      ).run(
        JSON.stringify({ ...record, state: "retired" }),
        Date.now(),
        parentSessionId,
        OWNER_NAMESPACE,
        OWNER_KEY,
        value,
      );
    },
  };
}
