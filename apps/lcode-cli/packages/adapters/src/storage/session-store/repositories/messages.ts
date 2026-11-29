import {
  mergeInheritedSelectionContext,
  readInheritedSelectionContext,
  inheritedSelectionMessageIds,
} from "./selection-context-read.js";
import { excludeInheritedItem } from "./selection-context.js";
import type { DatabaseSync } from "node:sqlite";
import type {
  MessageId,
  MessageInfo,
  MessageWithParts,
  PartId,
  SessionId,
  SessionStorePort,
} from "@lcode/contracts";
import { decodeMessageRow, decodePartRow } from "../codecs.js";
import { encodeJson } from "../json.js";
import type { MessageRow, PartRow } from "../rows.js";
import { touchSession } from "./sessions.js";

// 只补回旧版快照字段，不合并整个 JSON：递归 merge 会让已清空的 metadata/options 残留。
import { copyLegacyMembers, preserveLegacyMembers } from "./message-compat.js";
export { savePart, saveParts } from "./message-parts.js";

const MESSAGE_DATA_UPDATE = preserveLegacyMembers("message", [
  "model",
  "providerID",
  "modelID",
  "variant",
]);

// on-conflict 的 sequence 规则：
// 同 scope 再保存必须原样保留现有 sequence——包括 NULL。coalesce(existing, excluded)
// 会把 NULL 历史行（迁移遗漏/旧版本二进制写入）在任何一次再保存时重排到队尾（excluded=max+1），
// assistant 完成后的二次 save 就足以触发，造成时间线漂移；NULL 由 0015 backfill 统一修复。
// 跨 scope 改绑（id 冲突但 session/message 不同，仅导入 upsert 场景）才取 excluded 的新 scope 队尾。
export async function saveMessage(
  db: DatabaseSync,
  input: MessageInfo,
  copyFrom?: Parameters<SessionStorePort["saveMessage"]>[1],
): Promise<void> {
  saveMessageSync(db, input, copyFrom);
}

/** SQLite transaction callers must not yield while this connection owns BEGIN IMMEDIATE. */
export function saveMessageSync(
  db: DatabaseSync,
  input: MessageInfo,
  copyFrom?: Parameters<SessionStorePort["saveMessage"]>[1],
): void {
  const { id, sessionID, ...data } = input;
  // 冻结旧版协议 mapper 无条件读取 user.model；缺少整个对象会让正文也无法打开。
  // 只补必需对象；旧行的原 model 仍由冲突更新/复制逻辑保留，新版 Reader 不使用它。
  const storedData =
    input.role === "user"
      ? {
          ...data,
          model: input.modelSelection
            ? {
                providerID: input.modelSelection.providerId,
                modelID: input.modelSelection.modelId,
                ...(input.modelSelection.options?.reasoningLevel
                  ? { variant: input.modelSelection.options.reasoningLevel }
                  : {}),
              }
            : {},
        }
      : data;
  const timeCreated = input.time.created;
  const timeUpdated =
    input.role === "assistant" ? (input.time.completed ?? Date.now()) : timeCreated;

  db.prepare(
    `
      insert into message (id, session_id, time_created, time_updated, data, sequence)
      values (
        ?,
        ?,
        ?,
        ?,
        ?,
        (
          select coalesce(max(sequence), -1) + 1
          from message
          where session_id = ?
        )
      )
      on conflict(id) do update set
        session_id = excluded.session_id,
        time_updated = excluded.time_updated,
        -- 旧字段是回滚快照，不能因新版 Reader 隐藏了它们而在普通更新时丢掉。
        data = case when message.session_id = excluded.session_id then ${MESSAGE_DATA_UPDATE} else excluded.data end,
        sequence = case
          when message.session_id = excluded.session_id then message.sequence
          else excluded.sequence
        end
      `,
  ).run(
    id,
    sessionID,
    timeCreated,
    timeUpdated,
    encodeJson(copyLegacyMembers(db, "message", storedData, copyFrom)),
    sessionID,
  );
  touchSession(db, sessionID, timeUpdated);
}

export async function removeMessage(
  db: DatabaseSync,
  input: { sessionID: SessionId; messageID: MessageId },
): Promise<void> {
  removeTranscriptItem(db, () => {
    excludeInheritedItem(db, input.sessionID, "message", input.messageID);
    db.prepare("delete from message where id = ? and session_id = ?").run(
      input.messageID,
      input.sessionID,
    );
  });
}

export async function removePart(
  db: DatabaseSync,
  input: {
    sessionID: SessionId;
    messageID: MessageId;
    partID: PartId;
  },
): Promise<void> {
  removeTranscriptItem(db, () => {
    excludeInheritedItem(db, input.sessionID, "part", input.partID);
    db.prepare("delete from part where id = ? and message_id = ? and session_id = ?").run(
      input.partID,
      input.messageID,
      input.sessionID,
    );
  });
}

function removeTranscriptItem(db: DatabaseSync, remove: () => void): void {
  // 遮罩与 child-local 覆盖必须一起删除，避免崩溃后物理覆盖把已删除内容重新带回。
  db.exec("savepoint transcript_remove");
  try {
    remove();
    db.exec("release savepoint transcript_remove");
  } catch (error) {
    db.exec("rollback to savepoint transcript_remove; release savepoint transcript_remove");
    throw error;
  }
}

export async function messages(
  db: DatabaseSync,
  input: { sessionID: SessionId },
): Promise<MessageWithParts[]> {
  return messagesSync(db, input);
}

export function countMessages(db: DatabaseSync, sessionID: SessionId): number {
  const inherited = inheritedSelectionMessageIds(db, sessionID);
  if (!inherited.length)
    return Number(
      db.prepare("select count(*) as n from message where session_id=?").get(sessionID)!.n,
    );
  const ids = new Set(inherited);
  for (const row of db.prepare("select id from message where session_id=?").iterate(sessionID))
    ids.add(String(row.id));
  return ids.size;
}

export function readMessagePrefix(
  db: DatabaseSync,
  sessionID: SessionId,
  limit: number,
): MessageWithParts[] {
  if (!Number.isSafeInteger(limit) || limit < 0)
    throw new RangeError("Invalid message prefix length");
  if (!limit) return [];
  const inherited = readInheritedSelectionContext(db, sessionID, limit);
  if (!inherited.length) return readLocalMessages(db, sessionID, limit);
  // 继承项排在本地尾部之前，本地覆盖可能处于任意行。只取前缀所需 ID 的正文。
  const selected = new Set<string>(inherited.map((m) => m.info.id));
  if (selected.size < limit) {
    for (const row of db
      .prepare(
        "select id from message where session_id=? order by sequence is null, sequence,time_created,rowid",
      )
      .iterate(sessionID)) {
      selected.add(String(row.id));
      if (selected.size === limit) break;
    }
  }
  const local = readLocalMessages(db, sessionID, undefined, [...selected]);
  return mergeInheritedSelectionContext(db, sessionID, local, inherited);
}

export function messagesSync(
  db: DatabaseSync,
  input: { sessionID: SessionId },
): MessageWithParts[] {
  return mergeInheritedSelectionContext(
    db,
    input.sessionID,
    readLocalMessages(db, input.sessionID),
  );
}

function readLocalMessages(
  db: DatabaseSync,
  sessionID: SessionId,
  limit?: number,
  selectedIds?: string[],
): MessageWithParts[] {
  const ordered =
    "from message where session_id=? order by sequence is null, sequence, time_created, rowid limit ?";
  const idQuery = selectedIds ? "select value from json_each(?)" : `select id ${ordered}`;
  const idArgs = selectedIds ? [JSON.stringify(selectedIds)] : [sessionID, limit ?? -1];
  const messageRows = selectedIds
    ? db
        .prepare(
          `select * from message where session_id=? and id in (${idQuery}) order by sequence is null, sequence,time_created,rowid`,
        )
        .iterate(sessionID, ...idArgs)
    : db.prepare(`select * ${ordered}`).iterate(sessionID, limit ?? -1);
  // all() 会让整份历史的原始 JSON 和解码对象同时驻留。游标每次只交付一行，
  // Map 的插入顺序即上面的持久消息顺序，后续 part 直接归入最终结果。
  const byMessageId = new Map<string, MessageWithParts>();
  for (const row of messageRows) {
    const info = decodeMessageRow(row as unknown as MessageRow);
    byMessageId.set(info.id, { info, parts: [] });
  }
  const bounded = limit !== undefined || selectedIds !== undefined;
  const partRows = db
    .prepare(`select * from part where session_id=? ${bounded ? `and message_id in (${idQuery})` : ""}
    order by message_id, sequence is null,sequence,time_created,id`)
    .iterate(sessionID, ...(bounded ? idArgs : []));
  for (const row of partRows) {
    const part = decodePartRow(row as unknown as PartRow);
    byMessageId.get(part.messageID)?.parts.push(part);
  }
  return [...byMessageId.values()];
}

export async function messageWithParts(
  db: DatabaseSync,
  input: { sessionID: SessionId; messageID: MessageId },
): Promise<MessageWithParts | null> {
  const messageRow = db
    .prepare("select * from message where id = ? and session_id = ?")
    .get(input.messageID, input.sessionID) as unknown as MessageRow | undefined;
  if (!messageRow)
    return (
      readInheritedSelectionContext(db, input.sessionID).find(
        (m) => m.info.id === input.messageID,
      ) ?? null
    );

  const partRows = db
    .prepare(
      `
      select * from part
      where message_id = ? and session_id = ?
      order by sequence is null, sequence, time_created, id
      `,
    )
    .all(input.messageID, input.sessionID) as unknown as PartRow[];
  return (
    mergeInheritedSelectionContext(db, input.sessionID, [
      {
        info: decodeMessageRow(messageRow),
        parts: partRows.map(decodePartRow),
      },
    ]).find((m) => m.info.id === input.messageID) ?? null
  );
}
