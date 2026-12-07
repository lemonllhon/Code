import type { DatabaseSync } from "node:sqlite";
import type { MessagePart, SessionStorePort } from "@lcode/contracts";
import { partCreatedAt } from "../codecs.js";
import { encodeJson } from "../json.js";
import { touchSession } from "./sessions.js";
import { copyLegacyMembers, preserveLegacyMembers } from "./message-compat.js";

const PART_DATA_UPDATE = preserveLegacyMembers("part", ["fromModel", "toModel", "model"]);
const NEXT_SEQUENCE_SQL = "select coalesce(max(sequence), -1) + 1 n from part where message_id = ?";
const BEFORE_TOOL_SEQUENCE_SQL = `select
  coalesce(max(sequence), -1) + 1 as n,
  min(case when json_extract(data, '$.type') = 'tool' then sequence end) as first_tool_sequence
from part
where message_id = ? and session_id = ?`;
const SHIFT_SEQUENCE_FROM_SQL = `update part
set sequence = sequence + ?
where message_id = ? and session_id = ? and sequence >= ?`;
const UPSERT_SQL = `insert into part (id,message_id,session_id,time_created,time_updated,data,sequence)
  values (?,?,?,?,?,?,?) on conflict(id) do update set
    message_id=excluded.message_id,session_id=excluded.session_id,time_updated=excluded.time_updated,
    data=case when part.message_id=excluded.message_id and part.session_id=excluded.session_id
      then ${PART_DATA_UPDATE} else excluded.data end,
    sequence=case when part.message_id=excluded.message_id and part.session_id=excluded.session_id
      then part.sequence else excluded.sequence end`;

export function storedPartData(input: MessagePart): Record<string, unknown> {
  const { id: _id, sessionID: _sessionID, messageID: _messageID, ...data } = input;
  if (input.type === "timeline" && input.timelineType === "model_change") {
    const { fromModel, toModel, ...part } = data as typeof input;
    const oldToModel = toModel
      ? {
          providerID: toModel.providerId,
          modelID: toModel.modelId,
          ...(toModel.options?.reasoningLevel ? { variant: toModel.options.reasoningLevel } : {}),
          label: toModel.label,
        }
      : {};
    return {
      ...part,
      toModel: oldToModel,
      fromModelSelection: fromModel,
      toModelSelection: toModel,
    };
  }
  if (input.type === "subtask") {
    const { model, ...part } = data as typeof input;
    return { ...part, modelSelection: model };
  }
  return data;
}

function prepareWriter(db: DatabaseSync, inlineSequence = false) {
  // 单条入口仍在同一 SQL 中分配序号，避免跨连接写入在查询和 INSERT 之间抢占序号。
  const statement = db.prepare(
    inlineSequence
      ? UPSERT_SQL.replace("values (?,?,?,?,?,?,?)", `values (?,?,?,?,?,?,(${NEXT_SEQUENCE_SQL}))`)
      : UPSERT_SQL,
  );
  return (input: MessagePart, data: Record<string, unknown>, sequence: number, now: number) => {
    statement.run(
      input.id,
      input.messageID,
      input.sessionID,
      partCreatedAt(input, now),
      now,
      encodeJson(data),
      inlineSequence ? input.messageID : sequence,
    );
  };
}

export async function savePart(
  db: DatabaseSync,
  input: MessagePart,
  copyFrom?: Parameters<SessionStorePort["savePart"]>[1],
): Promise<void> {
  savePartSync(db, input, copyFrom);
}

export function savePartSync(
  db: DatabaseSync,
  input: MessagePart,
  copyFrom?: Parameters<SessionStorePort["savePart"]>[1],
): void {
  const now = Date.now();
  prepareWriter(db, true)(
    input,
    copyLegacyMembers(db, "part", storedPartData(input), copyFrom),
    0,
    now,
  );
  touchSession(db, input.sessionID, now);
}

/** 原子内容提交；不能复用会逐条自动提交、逐条 touch 的公开 savePart。 */
export function saveParts(
  db: DatabaseSync,
  input: Parameters<SessionStorePort["saveParts"]>[0],
  materialize?: () => void,
): void {
  if (input.parts.length === 0) return;
  const placeBeforeToolParts = input.placement === "before_tool_parts";
  const ids = new Set<string>();
  const prepared = input.parts.map((part) => {
    if (part.sessionID !== input.sessionID || part.messageID !== input.messageID)
      throw new Error("Part batch owner mismatch");
    if (placeBeforeToolParts && part.type === "tool")
      throw new Error("Tool parts cannot use before_tool_parts placement");
    if (ids.has(part.id)) throw new Error("Duplicate part id in batch");
    ids.add(part.id);
    return { part, data: storedPartData(part) };
  });
  db.exec("begin immediate");
  try {
    materialize?.();
    if (
      !db
        .prepare("select id from message where id=? and session_id=?")
        .get(input.messageID, input.sessionID)
    ) {
      throw new Error("Part batch message owner missing");
    }
    const owner = db.prepare("select message_id,session_id from part where id=?");
    const existing = new Set<string>();
    for (const { part } of prepared) {
      const previous = owner.get(part.id);
      if (
        previous &&
        (previous.message_id !== input.messageID || previous.session_id !== input.sessionID)
      ) {
        throw new Error("Existing part owner mismatch");
      }
      if (previous) existing.add(part.id);
    }
    const newPartCount = prepared.length - existing.size;
    let sequence: number;
    if (placeBeforeToolParts) {
      // 根因：安全只读工具在流式阶段提前落盘会抢占更小 sequence，若内容批次仍追加到队尾，
      // 刷新/冷恢复会按 sequence 呈现“先工具后思考”。
      // 修复依据：在单事务内查询首个非空 tool sequence，并将后续既有 part 整体后移 +newPartCount；
      // 幂等重试（newPartCount === 0）与无前置工具场景均不触发移动。
      const bounds = db.prepare(BEFORE_TOOL_SEQUENCE_SQL).get(input.messageID, input.sessionID)!;
      const firstToolSequence = bounds.first_tool_sequence;
      if (newPartCount > 0 && typeof firstToolSequence === "number") {
        db.prepare(SHIFT_SEQUENCE_FROM_SQL).run(
          newPartCount,
          input.messageID,
          input.sessionID,
          firstToolSequence,
        );
        sequence = firstToolSequence;
      } else {
        sequence = Number(bounds.n);
      }
    } else {
      sequence = Number(db.prepare(NEXT_SEQUENCE_SQL).get(input.messageID)!.n);
    }
    const write = prepareWriter(db);
    const now = Date.now();
    // 同连接事务期间不 await；避免其它 session 的写入混进本批次并被一起回滚。
    for (const { part, data } of prepared) {
      write(part, data, sequence, now);
      if (!existing.has(part.id)) sequence++;
    }
    touchSession(db, input.sessionID, now);
    db.exec("commit");
  } catch (error) {
    db.exec("rollback");
    throw error;
  }
}
