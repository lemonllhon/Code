import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { HISTORY_DISCOVERY_TOTAL_BYTES } from "@lcode/contracts";
import type { MessageId, PartId, ProjectId, SessionId } from "@lcode/contracts";
import { createSqliteSessionStore } from "../session-store.js";

test(
  "Windows discovery uses the same normalized path scope as final source validation",
  { skip: process.platform !== "win32" },
  async (t) => {
    const base = await mkdtemp(join(tmpdir(), "lcode-history-win-path-"));
    const store = createSqliteSessionStore({ dbPath: join(base, "sessions.db") });
    t.after(async () => {
      store.close();
      await rm(base, { recursive: true, force: true });
    });
    const cases = [
      { directory: "E:/Projects/RecordingFreedom" },
      { directory: "E:/elsewhere", path: "e:\\projects\\recordingfreedom\\" },
      { directory: "E:/Projects/RecordingFreedom-other" },
      { directory: "E:/Projects/RecordingFreedom", workspaceID: "remote-other" as never },
      { directory: "E:/Projects/RecordingFreedom", workspaceID: "  " as never },
    ];
    for (const [i, scope] of cases.entries()) {
      await store.createSession({
        id: `win_path_${i}` as SessionId,
        projectID: "fixture" as ProjectId,
        ...scope,
        taskType: "interactive",
        title: "RecordingFreedom test:unit",
        slug: `win_path_${i}`,
        version: "1",
      });
    }
    const found = await store.discoverSessionHistory!({
      workspaceRoot: "E:\\Projects\\RecordingFreedom",
      excludeSessionID: "current" as SessionId,
      queryTerms: ["RecordingFreedom"],
      limit: 8,
    });
    assert.deepEqual(found.candidates.map((c) => c.session.id).sort(), [
      "win_path_0",
      "win_path_1",
      "win_path_4",
    ]);
  },
);

test("history discovery finds older body hits and late message boundaries within workspace", async (t) => {
  const base = await mkdtemp(join(tmpdir(), "lcode-history-discovery-"));
  const store = createSqliteSessionStore({ dbPath: join(base, "sessions.db") });
  t.after(async () => {
    store.close();
    await rm(base, { recursive: true, force: true });
  });
  for (let s = 0; s < 14; s++) {
    const sessionID = `sess_discovery_${s}` as SessionId;
    await store.createSession({
      id: sessionID,
      projectID: "fixture-project" as ProjectId,
      directory: "/fixture-workspace",
      workspaceID: s === 13 ? ("remote-other" as never) : undefined,
      taskType: "interactive",
      title: "Generic task",
      slug: sessionID,
      version: "1",
      time: { created: s + 1, updated: s + 1 },
    });
    const count = s === 0 ? 600 : 1;
    for (let m = 0; m < count; m++) {
      const id = `msg_${s}_${m}` as MessageId;
      await store.saveMessage({
        id,
        sessionID,
        role: "user",
        agent: "build",
        time: { created: m + 1 },
      });
      await store.savePart({
        id: `part_${s}_${m}` as PartId,
        sessionID,
        messageID: id,
        type: "text",
        text:
          (s === 0 && m === 597) || s === 13 ? "reconnect_lease 避免重复执行" : "unrelated colors",
      });
    }
  }
  const found = await store.discoverSessionHistory!({
    workspaceRoot: "/fixture-workspace",
    excludeSessionID: "current" as SessionId,
    queryTerms: ["reconnect_lease"],
    limit: 8,
  });
  assert.equal(found.candidates.length, 8);
  assert.equal(found.candidates[0]?.session.id, "sess_discovery_0");
  assert.equal(found.candidates[0]?.throughMessageID, "msg_0_599");
  assert.ok(found.candidates.every((c) => !c.session.workspaceID));
  assert.equal(found.partial, true);
  const window = await store.readTranscriptWindow({
    sessionID: found.candidates[0]!.session.id,
    throughMessageID: found.candidates[0]!.throughMessageID!,
    limits: { maxMessageRows: 96, maxPartRows: 384, maxDataBytes: 98_304 },
  });
  assert.equal(window.prefixTruncated, true);
  assert.ok(JSON.stringify(window.messages).includes("reconnect_lease"));
});

test("discovery admits at most two MiB of JSON before returning rows from SQLite", async (t) => {
  const base = await mkdtemp(join(tmpdir(), "lcode-history-budget-"));
  const store = createSqliteSessionStore({ dbPath: join(base, "sessions.db") });
  t.after(async () => {
    store.close();
    await rm(base, { recursive: true, force: true });
  });
  for (let s = 0; s < 20; s++) {
    const sessionID = `budget_session_${s}` as SessionId;
    await store.createSession({
      id: sessionID,
      projectID: "fixture" as ProjectId,
      directory: "/fixture",
      taskType: "interactive",
      title: "unrelated",
      slug: sessionID,
      version: "1",
    });
    for (let p = 0; p < 16; p++) {
      const id = `budget_message_${s}_${p}` as MessageId;
      await store.saveMessage({
        id,
        sessionID,
        role: "user",
        agent: "build",
        time: { created: p + 1 },
      });
      await store.savePart({
        id: `budget_part_${s}_${p}` as PartId,
        sessionID,
        messageID: id,
        type: "text",
        text: "payload ".repeat(1500),
      });
    }
  }
  let loaded = 0;
  const original = DatabaseSync.prototype.prepare;
  t.mock.method(DatabaseSync.prototype, "prepare", function (this: DatabaseSync, sql: string) {
    const statement = original.call(this, sql);
    if (!sql.includes("with selected as materialized")) return statement;
    return {
      all(...args: never[]) {
        const rows = statement.all(...args) as { data: string | null; data_bytes: number }[];
        for (const row of rows)
          if (row.data !== null) {
            loaded += row.data_bytes;
            assert.ok(loaded <= HISTORY_DISCOVERY_TOTAL_BYTES);
          }
        return rows;
      },
    };
  });
  const result = await store.discoverSessionHistory!({
    workspaceRoot: "/fixture",
    excludeSessionID: "current" as SessionId,
    queryTerms: ["needle"],
    limit: 8,
  });
  assert.ok(loaded > HISTORY_DISCOVERY_TOTAL_BYTES - 16 * 1024);
  assert.equal(result.partial, true);
});

test("SAR-22 migration 0029 part_session_text_idx skips large tool/reasoning blobs in discovery and searchable_text windows", async (t) => {
  const base = await mkdtemp(join(tmpdir(), "lcode-history-text-idx-"));
  const store = createSqliteSessionStore({ dbPath: join(base, "sessions.db") });
  const db = new DatabaseSync(store.getDatabasePath());
  t.after(async () => {
    db.close();
    store.close();
    await rm(base, { recursive: true, force: true });
  });

  const targetId = "sess_text_idx_target" as SessionId;
  const excludedId = "sess_text_idx_excluded" as SessionId;
  const zeroHitId = "sess_text_idx_zero" as SessionId;
  for (const [id, title, updated] of [
    [targetId, "Generic coding work", 10],
    [excludedId, "Explicitly excluded needle_token", 20],
    [zeroHitId, "Completely unrelated topic", 30],
  ] as const) {
    await store.createSession({
      id,
      projectID: "fixture" as ProjectId,
      directory: "/fixture-text-idx",
      taskType: "interactive",
      title,
      slug: id,
      version: "1",
      time: { created: updated, updated },
    });
  }

  // 目标会话前段包含真实 text 命中，后段塞满超大 tool/reasoning blob（超过 96KB 窗口上限）。
  const hitMsgId = "msg_hit" as MessageId;
  await store.saveMessage({
    id: hitMsgId,
    sessionID: targetId,
    role: "user",
    agent: "build",
    time: { created: 1 },
  });
  await store.savePart({
    id: "part_hit" as PartId,
    sessionID: targetId,
    messageID: hitMsgId,
    type: "text",
    text: "needle_token cache_prefix_stability root cause",
  });
  for (let i = 0; i < 6; i += 1) {
    const msgId = `msg_blob_${i}` as MessageId;
    await store.saveMessage({
      id: msgId,
      sessionID: targetId,
      role: "assistant",
      agent: "build",
      parentID: hitMsgId,
      mode: "build",
      path: { cwd: "/fixture-text-idx", root: "/fixture-text-idx" },
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      time: { created: i + 2, completed: i + 2 },
    });
    await store.savePart({
      id: `part_tool_${i}` as PartId,
      sessionID: targetId,
      messageID: msgId,
      type: "tool",
      tool: "Read",
      callID: `call_${i}`,
      state: {
        status: "completed",
        input: {},
        metadata: {},
        title: "Large file read",
        output: "z".repeat(30_000),
        time: { start: 1, end: 2 },
      },
    });
    await store.savePart({
      id: `part_reason_${i}` as PartId,
      sessionID: targetId,
      messageID: msgId,
      type: "reasoning",
      text: "r".repeat(12_000),
      time: { start: 1, end: 2 },
    });
    await store.savePart({
      id: `part_step_start_${i}` as PartId,
      sessionID: targetId,
      messageID: msgId,
      type: "step-start",
    });
    await store.savePart({
      id: `part_step_finish_${i}` as PartId,
      sessionID: targetId,
      messageID: msgId,
      type: "step-finish",
      reason: "stop",
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    });
  }
  await store.saveMessage({
    id: "msg_zero" as MessageId,
    sessionID: zeroHitId,
    role: "user",
    agent: "build",
    time: { created: 1 },
  });
  await store.savePart({
    id: "part_zero" as PartId,
    sessionID: zeroHitId,
    messageID: "msg_zero" as MessageId,
    type: "text",
    text: "nothing matching here",
  });
  // 全量模式下 6×42KB 非文本 blob 会挤爆 96KB 窗口导致抓不到最早的 msg_hit；
  // searchable_text 模式跳过非文本 blob，96KB 内即可完整装入 msg_hit！
  const allWindow = await store.readTranscriptWindow({
    sessionID: targetId,
    throughMessageID: "msg_blob_5" as MessageId,
    limits: { maxMessageRows: 96, maxPartRows: 384, maxDataBytes: 98_304 },
  });
  // 损坏 JSON 行在部分索引存在时仍允许写入，且不破坏发现查询与 searchable_text 窗口读取。
  db.prepare(
    `insert into part(id, message_id, session_id, time_created, time_updated, data, sequence)
     values ('part_corrupt', ?, ?, 99, 99, 'not-json', 99)`,
  ).run("msg_blob_5", targetId);

  const plan = db
    .prepare(
      `explain query plan
       select p.rowid, p.message_id, p.data
       from part p join message m on m.id = p.message_id and m.session_id = p.session_id
       where p.session_id = ?
         and json_valid(p.data)
         and json_extract(p.data, '$.type') = 'text'`,
    )
    .all(targetId)
    .map((row) => String((row as { detail: string }).detail));
  assert.ok(
    plan.some((detail) => detail.includes("part_session_text_idx")),
    `expected part_session_text_idx in query plan, got: ${plan.join(" | ")}`,
  );

  const discovered = await store.discoverSessionHistory!({
    workspaceRoot: "/fixture-text-idx",
    excludeSessionID: "current" as SessionId,
    excludeSessionIDs: [excludedId],
    queryTerms: ["needle_token"],
    limit: 8,
  });
  assert.equal(
    discovered.candidates.some((c) => c.session.id === excludedId),
    false,
  );
  assert.equal(discovered.candidates[0]?.session.id, targetId);
  assert.ok((discovered.candidates[0]?.discoveryScore ?? 0) > 0);
  assert.equal(discovered.candidates[0]?.fullyScanned, true);
  const zeroEntry = discovered.candidates.find((c) => c.session.id === zeroHitId);
  assert.equal(zeroEntry?.discoveryScore, 0);
  assert.equal(zeroEntry?.fullyScanned, true);

  const textWindow = await store.readTranscriptWindow({
    sessionID: targetId,
    throughMessageID: "msg_blob_5" as MessageId,
    partFilter: "searchable_text",
    limits: { maxMessageRows: 96, maxPartRows: 384, maxDataBytes: 98_304 },
  });
  assert.equal(
    allWindow.messages.some((m) => m.info.id === hitMsgId),
    false,
  );
  assert.equal(
    textWindow.messages.some((m) => m.info.id === hitMsgId),
    true,
  );
  assert.equal(
    textWindow.messages.every((m) =>
      m.parts.every((p) => p.type === "text" || p.type === "compaction"),
    ),
    true,
  );
});

test("SAR-25 discovery skips discarded rewind branches so active branch anchors stay valid", async (t) => {
  const base = await mkdtemp(join(tmpdir(), "lcode-history-rewind-branch-"));
  const store = createSqliteSessionStore({ dbPath: join(base, "sessions.db") });
  t.after(async () => {
    store.close();
    await rm(base, { recursive: true, force: true });
  });

  const activeRewindId = "sess_rewind_active" as SessionId;
  const cutOnlyRewindId = "sess_rewind_cut_only" as SessionId;
  for (const [id, title] of [
    [activeRewindId, "Rewound session with replacement"],
    [cutOnlyRewindId, "Rewound session without replacement"],
  ] as const) {
    await store.createSession({
      id,
      projectID: "fixture" as ProjectId,
      directory: "/fixture-rewind",
      taskType: "interactive",
      title,
      slug: id,
      version: "1",
      time: { created: 10, updated: 10 },
    });
  }

  // 会话 1：kept -> discarded（高分重复关键词）-> cut -> active（正常关键词）
  const seq1: Array<[string, string]> = [
    ["m_kept", "initial context"],
    ["m_discarded", "rewind_needle rewind_needle discarded_secret_phrase"],
    ["m_cut", "discarded tail before branch cut"],
    ["m_active", "rewind_needle active replacement answer"],
  ];
  for (const [index, [id, text]] of seq1.entries()) {
    await store.saveMessage({
      id: id as MessageId,
      sessionID: activeRewindId,
      role: "user",
      agent: "build",
      time: { created: index + 1 },
    });
    await store.savePart({
      id: `p_${id}` as PartId,
      sessionID: activeRewindId,
      messageID: id as MessageId,
      type: "text",
      text,
    });
  }
  await store.updateSession({
    id: activeRewindId,
    revert: {
      branchCutAfterMessageID: "m_cut" as MessageId,
      branchGeneration: 1,
      keptMessageIDs: ["m_kept" as MessageId],
      kind: "conversation_rewind",
      messageID: "m_kept" as MessageId,
      scope: "conversation",
      targetMessageID: "m_discarded" as MessageId,
    },
  });

  // 会话 2：cut 之后没有新消息（仅剩 kept 前缀）
  for (const [index, [id, text]] of [
    ["c_kept", "kept prefix before cut"],
    ["c_cut", "discarded_only_secret"],
  ].entries()) {
    await store.saveMessage({
      id: id as MessageId,
      sessionID: cutOnlyRewindId,
      role: "user",
      agent: "build",
      time: { created: index + 1 },
    });
    await store.savePart({
      id: `p_${id}` as PartId,
      sessionID: cutOnlyRewindId,
      messageID: id as MessageId,
      type: "text",
      text,
    });
  }
  await store.updateSession({
    id: cutOnlyRewindId,
    revert: {
      branchCutAfterMessageID: "c_cut" as MessageId,
      branchGeneration: 1,
      keptMessageIDs: ["c_kept" as MessageId],
      kind: "conversation_rewind",
      messageID: "c_kept" as MessageId,
      scope: "conversation",
      targetMessageID: "c_cut" as MessageId,
    },
  });

  const discovered = await store.discoverSessionHistory!({
    workspaceRoot: "/fixture-rewind",
    excludeSessionID: "current" as SessionId,
    queryTerms: ["rewind_needle", "discarded_secret_phrase", "discarded_only_secret"],
    limit: 8,
  });

  const activeCand = discovered.candidates.find((c) => c.session.id === activeRewindId);
  assert.equal(activeCand?.throughMessageID, "m_active");
  assert.equal(
    activeCand?.discoveryScore,
    1,
    "must only score active branch, not discarded secret",
  );

  const cutOnlyCand = discovered.candidates.find((c) => c.session.id === cutOnlyRewindId);
  assert.equal(
    cutOnlyCand?.throughMessageID,
    undefined,
    "no post-cut message must not point at cut",
  );
  assert.equal(cutOnlyCand?.discoveryScore, 0);
  assert.equal(
    cutOnlyCand?.fullyScanned,
    false,
    "unscanned kept prefix must remain fallback-eligible",
  );

  // 用返回的 throughMessageID 读取窗口必须完整命中活动分支且不包含废弃文本。
  const win = await store.readTranscriptWindow({
    sessionID: activeRewindId,
    throughMessageID: activeCand!.throughMessageID!,
    partFilter: "searchable_text",
    limits: { maxMessageRows: 96, maxPartRows: 384, maxDataBytes: 98_304 },
  });
  assert.equal(win.boundaryFound, true);
  assert.equal(win.truncated, false);
  assert.ok(win.messages.some((m) => m.info.id === "m_active"));
});
