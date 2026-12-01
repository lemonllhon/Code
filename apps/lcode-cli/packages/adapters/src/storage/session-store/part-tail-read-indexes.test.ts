import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import type { MessageId, SessionId } from "@lcode/contracts";
import { runSqliteSessionMigrationsAsync } from "./migration-runner.js";
import {
  findMessageIdsWithToolName,
  readCompactionParts,
} from "./repositories/message-tail-read.js";

async function createMigratedDb(): Promise<DatabaseSync> {
  const db = new DatabaseSync(":memory:");
  await runSqliteSessionMigrationsAsync(db, ":memory:");
  return db;
}

test("migration 0027 partial expression indexes accelerate compaction and tool-name scans and tolerate malformed JSON", async (t) => {
  const db = await createMigratedDb();
  t.after(() => db.close());

  const sessionId = "sess-index-test" as SessionId;
  db.prepare(
    `insert into session(id, project_id, slug, directory, title, version, time_created, time_updated)
     values (?, 'proj-1', 'slug', '/tmp', 'title', '0.16.9', 1, 1)`,
  ).run(sessionId);

  const insertMsg = db.prepare(
    `insert into message(id, session_id, time_created, time_updated, data, sequence)
     values (?, ?, ?, ?, ?, ?)`,
  );
  const insertPart = db.prepare(
    `insert into part(id, message_id, session_id, time_created, time_updated, data, sequence)
     values (?, ?, ?, ?, ?, ?, ?)`,
  );

  for (let i = 1; i <= 6; i += 1) {
    insertMsg.run(
      `msg-${i}`,
      sessionId,
      i * 100,
      i * 100,
      JSON.stringify({ id: `msg-${i}`, sessionID: sessionId, role: "assistant" }),
      i,
    );
  }

  insertPart.run(
    "p-compaction",
    "msg-1",
    sessionId,
    100,
    100,
    JSON.stringify({ type: "compaction", auto: true, time: { start: 100, end: 110 } }),
    1,
  );
  insertPart.run(
    "p-timeline-compaction",
    "msg-2",
    sessionId,
    200,
    200,
    JSON.stringify({ type: "timeline", timelineType: "context_compaction", time: { start: 200 } }),
    1,
  );
  insertPart.run(
    "p-timeline-other",
    "msg-2",
    sessionId,
    210,
    210,
    JSON.stringify({ type: "timeline", timelineType: "model_change", time: { start: 210 } }),
    2,
  );
  insertPart.run(
    "p-plan-1",
    "msg-3",
    sessionId,
    300,
    300,
    JSON.stringify({ type: "tool", tool: "ExitPlanMode", callID: "call-1" }),
    1,
  );
  insertPart.run(
    "p-plan-dup",
    "msg-3",
    sessionId,
    310,
    310,
    JSON.stringify({ type: "tool", tool: "ExitPlanMode", callID: "call-2" }),
    2,
  );
  insertPart.run(
    "p-bash",
    "msg-4",
    sessionId,
    400,
    400,
    JSON.stringify({ type: "tool", tool: "Bash", callID: "call-3" }),
    1,
  );
  insertPart.run(
    "p-plan-2",
    "msg-5",
    sessionId,
    500,
    500,
    JSON.stringify({ type: "tool", tool: "ExitPlanMode", callID: "call-4" }),
    1,
  );
  // 历史损坏 JSON 行在部分索引存在时仍允许写入/更新，且不污染或阻断查询。
  insertPart.run("p-bad", "msg-6", sessionId, 600, 600, "invalid excluded JSON", 1);
  db.prepare("update part set data = 'invalid old JSON' where id = ?").run("p-bash");

  const compactionPlan = db
    .prepare(
      `explain query plan
       select * from (
         select * from part
         where session_id=?
           and json_valid(data)
           and json_extract(data, '$.type') = 'compaction'
         union all
         select * from part
         where session_id=?
           and json_valid(data)
           and json_extract(data, '$.type') = 'timeline'
           and json_extract(data, '$.timelineType') = 'context_compaction'
       )
       order by message_id, sequence is null, sequence, time_created, id`,
    )
    .all(sessionId, sessionId)
    .map((row) => String((row as { detail: string }).detail));
  assert.ok(
    compactionPlan.some((detail) => detail.includes("part_session_compaction_idx")),
    `expected part_session_compaction_idx in query plan, got: ${compactionPlan.join(" | ")}`,
  );
  assert.ok(
    compactionPlan.some((detail) => detail.includes("part_session_timeline_compaction_idx")),
    `expected part_session_timeline_compaction_idx in query plan, got: ${compactionPlan.join(" | ")}`,
  );
  assert.equal(
    compactionPlan.some(
      (detail) =>
        detail.includes("part_session_message_sequence_idx") || detail.includes("part_session_idx"),
    ),
    false,
    `compaction query must not fall back to full session scan: ${compactionPlan.join(" | ")}`,
  );

  const toolPlan = db
    .prepare(
      `explain query plan
       select message_id from part
       where session_id=?
         and json_valid(data)
         and json_extract(data, '$.type') = 'tool'
         and json_extract(data, '$.tool') = ?
       order by message_id, sequence is null, sequence, time_created, id`,
    )
    .all(sessionId, "ExitPlanMode")
    .map((row) => String((row as { detail: string }).detail));
  assert.ok(
    toolPlan.some((detail) => detail.includes("part_session_tool_name_idx")),
    `expected part_session_tool_name_idx in query plan, got: ${toolPlan.join(" | ")}`,
  );

  const compactionParts = readCompactionParts(db, sessionId);
  assert.deepEqual(
    compactionParts.map((part) => String(part.id)),
    ["p-compaction", "p-timeline-compaction"],
  );

  const planMessageIds = findMessageIdsWithToolName(db, sessionId, "ExitPlanMode");
  assert.deepEqual(planMessageIds, ["msg-3" as MessageId, "msg-5" as MessageId]);
});
