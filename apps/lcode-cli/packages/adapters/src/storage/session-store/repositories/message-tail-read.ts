import type { DatabaseSync } from "node:sqlite";
import type {
  MessageId,
  MessageInfo,
  MessagePart,
  MessageWithParts,
  SessionId,
} from "@lcode/contracts";
import { decodeMessageRow, decodePartRow } from "../codecs.js";
import type { MessageRow, PartRow } from "../rows.js";
import { messagesSync } from "./messages.js";
import { inheritedSelectionMessageIds } from "./selection-context-read.js";

/**
 * 轻量冷读辅助查询（仅读 message 表头 / 按精确 messageIDs 取 parts / 计数与窄类型扫描）。
 *
 * 根因：长会话冷打开和 revert 分支裁剪过去无条件调用全量 messages()，一次性解码数千条
 * 消息和上万个大体积 tool part，占单次冷读 70% 以上耗时。
 * 修复依据：保留与 messages() 相同的 SQLite 持久序与解码错误语义，把表头扫描、尾窗
 * 按 ID 读 part、compaction 趋势和 ExitPlanMode 计划检索从全量解码中解耦。
 */
export function readMessageInfos(db: DatabaseSync, sessionID: SessionId): MessageInfo[] {
  if (inheritedSelectionMessageIds(db, sessionID).length > 0) {
    return messagesSync(db, { sessionID }).map((message) => message.info);
  }
  const rows = db
    .prepare(
      "select * from message where session_id=? order by sequence is null, sequence, time_created, rowid",
    )
    .iterate(sessionID);
  const infos: MessageInfo[] = [];
  for (const row of rows) {
    infos.push(decodeMessageRow(row as unknown as MessageRow));
  }
  return infos;
}

export function readMessagesByIds(
  db: DatabaseSync,
  sessionID: SessionId,
  messageIDs: readonly MessageId[],
): MessageWithParts[] {
  if (messageIDs.length === 0) return [];
  const uniqueIds = [...new Set(messageIDs)];
  if (inheritedSelectionMessageIds(db, sessionID).length > 0) {
    const wanted = new Set<string>(uniqueIds);
    return messagesSync(db, { sessionID }).filter((message) => wanted.has(String(message.info.id)));
  }
  const encodedIds = JSON.stringify(uniqueIds);
  const byMessageId = new Map<string, MessageWithParts>();
  const messageRows = db
    .prepare(
      `select * from message
       where session_id=? and id in (select value from json_each(?))
       order by sequence is null, sequence, time_created, rowid`,
    )
    .iterate(sessionID, encodedIds);
  for (const row of messageRows) {
    const info = decodeMessageRow(row as unknown as MessageRow);
    byMessageId.set(info.id, { info, parts: [] });
  }
  if (byMessageId.size === 0) return [];
  const partRows = db
    .prepare(
      `select * from part
       where session_id=? and message_id in (select value from json_each(?))
       order by message_id, sequence is null, sequence, time_created, id`,
    )
    .iterate(sessionID, encodedIds);
  for (const row of partRows) {
    const part = decodePartRow(row as unknown as PartRow);
    byMessageId.get(part.messageID)?.parts.push(part);
  }
  return [...byMessageId.values()];
}

export function countParts(db: DatabaseSync, sessionID: SessionId): number {
  const row = db.prepare("select count(*) as n from part where session_id=?").get(sessionID) as
    | { n?: number }
    | undefined;
  return Number(row?.n ?? 0);
}

export function readCompactionParts(db: DatabaseSync, sessionID: SessionId): MessagePart[] {
  const rows = db
    .prepare(
      `select * from part
       where session_id=?
         and (data like '%"compaction"%' or data like '%"context_compaction"%')
       order by message_id, sequence is null, sequence, time_created, id`,
    )
    .iterate(sessionID);
  const parts: MessagePart[] = [];
  for (const row of rows) {
    const part = decodePartRow(row as unknown as PartRow);
    if (
      part.type === "compaction" ||
      (part.type === "timeline" && part.timelineType === "context_compaction")
    ) {
      parts.push(part);
    }
  }
  return parts;
}

export function findMessageIdsWithToolName(
  db: DatabaseSync,
  sessionID: SessionId,
  toolName: string,
): MessageId[] {
  if (!toolName) return [];
  const escaped = toolName.replace(/[\\%_]/g, "\\$&");
  const rows = db
    .prepare(
      `select * from part
       where session_id=? and data like '%"tool"%' and data like ? escape '\\'
       order by message_id, sequence is null, sequence, time_created, id`,
    )
    .iterate(sessionID, `%"${escaped}"%`);
  const seen = new Set<string>();
  const result: MessageId[] = [];
  for (const row of rows) {
    const part = decodePartRow(row as unknown as PartRow);
    if (part.type === "tool" && part.tool === toolName && !seen.has(String(part.messageID))) {
      seen.add(String(part.messageID));
      result.push(part.messageID);
    }
  }
  return result;
}
