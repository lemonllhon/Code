import type { DatabaseSync } from "node:sqlite";
import type {
  MessagePart,
  ReadSessionTranscriptWindowInput,
  SessionTranscriptPartFilter,
  SessionTranscriptSnapshotLimits,
  SessionTranscriptWindow,
} from "@lcode/contracts";
import { decodeMessageRow, decodePartRow } from "../codecs.js";
import type { MessageRow } from "../rows.js";
import { getSession } from "./sessions.js";
import { admitRows, normalizeLimits, readPartRows } from "./transcript-snapshot.js";
import { readBranchCutBeforeWindow } from "./transcript-window-branch.js";

const WINDOW_SAVEPOINT = "session_transcript_window";

interface MessageAnchor {
  sequence: number | null;
  time_created: number;
  storage_rowid: number;
}

interface BoundedMessageRow extends Omit<MessageRow, "data"> {
  data: string | null;
  data_bytes: number;
}

export function readTranscriptWindow(
  db: DatabaseSync,
  input: ReadSessionTranscriptWindowInput,
): SessionTranscriptWindow {
  const limits = normalizeLimits(input.limits);
  // 旧 prefix 在长会话中永远看不到刚完成的锚点；窗口与 rewind 元数据必须冻结在同一次读取中。
  db.exec(`savepoint ${WINDOW_SAVEPOINT}`);
  try {
    const window = readWindow(db, input, limits);
    db.exec(`release savepoint ${WINDOW_SAVEPOINT}`);
    return window;
  } catch (error) {
    try {
      db.exec(`rollback to savepoint ${WINDOW_SAVEPOINT}`);
      db.exec(`release savepoint ${WINDOW_SAVEPOINT}`);
    } catch {
      // 保留最初的读取错误，不用 savepoint 清理失败覆盖原因。
    }
    throw error;
  }
}

function readWindow(
  db: DatabaseSync,
  input: ReadSessionTranscriptWindowInput,
  limits: SessionTranscriptSnapshotLimits,
): SessionTranscriptWindow {
  const empty: SessionTranscriptWindow = {
    session: getSession(db, input.sessionID),
    throughMessageID: input.throughMessageID,
    boundaryFound: false,
    prefixTruncated: false,
    messages: [],
    loadedMessageCount: 0,
    loadedPartCount: 0,
    loadedDataBytes: 0,
    truncated: false,
  };
  if (!empty.session) return empty;
  const anchor = db
    .prepare(`select sequence, time_created, rowid as storage_rowid
      from message where id = ? and session_id = ?`)
    .get(input.throughMessageID, input.sessionID) as unknown as MessageAnchor | undefined;
  if (!anchor) return empty;

  // 只读最多 limit+1 个轻量 ID；多出的一行仅说明更早历史存在，不算窗口内部截断。
  // NULL sequence 排在所有非 NULL 之后，组内再按 time_created/rowid，不能用 ID 猜顺序。
  const candidates = db
    .prepare(`select id from message
      where session_id = ?
        and (sequence is null, coalesce(sequence, 0), time_created, rowid) <= (?, ?, ?, ?)
      order by sequence is null desc, sequence desc, time_created desc, rowid desc
      limit ?`)
    .all(
      input.sessionID,
      Number(anchor.sequence === null),
      anchor.sequence ?? 0,
      anchor.time_created,
      anchor.storage_rowid,
      limits.maxMessageRows + 1,
    ) as { id: string }[];
  const partFilter: SessionTranscriptPartFilter = input.partFilter ?? "all";
  const messageIDs = selectCompleteSuffix(db, input.sessionID, candidates, limits, partFilter);
  if (messageIDs.length === 0) {
    return {
      ...empty,
      boundaryFound: true,
      prefixTruncated: candidates.length > 1,
      truncated: true,
    };
  }
  const boundedMessages = readMessageRows(db, input.sessionID, messageIDs, limits.maxDataBytes);
  const boundedParts = readPartRows(
    db,
    input.sessionID,
    boundedMessages.rows.map((row) => row.id),
    limits.maxPartRows,
    limits.maxDataBytes - boundedMessages.loadedDataBytes,
    partFilter,
  );
  const partsByMessage = new Map<string, MessagePart[]>();
  for (const row of boundedParts.rows) {
    const parts = partsByMessage.get(row.message_id) ?? [];
    parts.push(decodePartRow(row));
    partsByMessage.set(row.message_id, parts);
  }
  const messages = boundedMessages.rows.map((row) => ({
    info: decodeMessageRow(row),
    parts: partsByMessage.get(row.id) ?? [],
  }));
  const prefixTruncated = candidates.length > messageIDs.length;
  const truncated = boundedMessages.truncated || boundedParts.truncated;
  const branchCutBeforeWindow =
    prefixTruncated && !truncated && messages[0]
      ? readBranchCutBeforeWindow(db, empty.session!, messages[0].info.id)
      : undefined;
  return {
    ...empty,
    boundaryFound: true,
    prefixTruncated,
    ...(branchCutBeforeWindow ? { branchCutBeforeWindow } : {}),
    messages,
    loadedMessageCount: messages.length,
    loadedPartCount: boundedParts.rows.length,
    loadedDataBytes: boundedMessages.loadedDataBytes + boundedParts.loadedDataBytes,
    truncated,
  };
}

function selectCompleteSuffix(
  db: DatabaseSync,
  sessionID: string,
  candidates: readonly { id: string }[],
  limits: SessionTranscriptSnapshotLimits,
  partFilter: SessionTranscriptPartFilter,
): string[] {
  const candidateSlice = candidates.slice(0, limits.maxMessageRows);
  if (candidateSlice.length === 0) return [];
  const candidateIds = candidateSlice.map((candidate) => candidate.id);
  const placeholders = candidateIds.map(() => "?").join(", ");
  // 单次批量聚合替代逐条 N+1 measure 子查询；searchable_text 模式下仅按 text + compaction
  // 计入预算（通过部分索引跳过 95%+ 体积的 tool/reasoning 大对象，避免预算被无关输出耗尽）。
  const measuredRows =
    partFilter === "searchable_text"
      ? (db
          .prepare(`
            with relevant_parts as (
              select message_id, length(cast(data as blob)) as data_bytes
              from part
              where session_id = ?
                and json_valid(data)
                and json_extract(data, '$.type') = 'text'
                and message_id in (${placeholders})
              union all
              select message_id, length(cast(data as blob)) as data_bytes
              from part
              where session_id = ?
                and json_valid(data)
                and json_extract(data, '$.type') = 'compaction'
                and message_id in (${placeholders})
            ),
            part_stats as (
              select message_id, count(*) as part_count, coalesce(sum(data_bytes), 0) as part_bytes
              from relevant_parts
              group by message_id
            )
            select m.id,
              length(cast(m.data as blob)) as message_bytes,
              coalesce(ps.part_count, 0) as part_count,
              coalesce(ps.part_bytes, 0) as part_bytes
            from message m
            left join part_stats ps on ps.message_id = m.id
            where m.session_id = ? and m.id in (${placeholders})
          `)
          .all(
            sessionID,
            ...candidateIds,
            sessionID,
            ...candidateIds,
            sessionID,
            ...candidateIds,
          ) as {
          id: string;
          message_bytes: number;
          part_count: number;
          part_bytes: number;
        }[])
      : (db
          .prepare(`
            with part_stats as (
              select message_id, count(*) as part_count,
                coalesce(sum(length(cast(data as blob))), 0) as part_bytes
              from part
              where session_id = ? and message_id in (${placeholders})
              group by message_id
            )
            select m.id,
              length(cast(m.data as blob)) as message_bytes,
              coalesce(ps.part_count, 0) as part_count,
              coalesce(ps.part_bytes, 0) as part_bytes
            from message m
            left join part_stats ps on ps.message_id = m.id
            where m.session_id = ? and m.id in (${placeholders})
          `)
          .all(sessionID, ...candidateIds, sessionID, ...candidateIds) as {
          id: string;
          message_bytes: number;
          part_count: number;
          part_bytes: number;
        }[]);
  const sizeByMessageId = new Map(measuredRows.map((row) => [row.id, row]));
  const selected: string[] = [];
  let dataBytes = 0;
  let partCount = 0;
  // 先装入消息、再升序分配 parts 会让旧巨大 Read 抢光新轮预算。
  // 从锚点逆序按完整 message+parts 准入；超额旧消息连同更早历史一起截掉，不留证据缺口。
  for (const candidate of candidateSlice) {
    const size = sizeByMessageId.get(candidate.id);
    if (!size) break;
    const nextBytes = dataBytes + size.message_bytes + size.part_bytes;
    const nextParts = partCount + size.part_count;
    if (nextBytes > limits.maxDataBytes || nextParts > limits.maxPartRows) break;
    selected.push(candidate.id);
    dataBytes = nextBytes;
    partCount = nextParts;
  }
  return selected;
}

function readMessageRows(
  db: DatabaseSync,
  sessionID: string,
  messageIDs: readonly string[],
  maxDataBytes: number,
): { rows: MessageRow[]; loadedDataBytes: number; truncated: boolean } {
  const placeholders = messageIDs.map(() => "?").join(", ");
  const rows = db
    .prepare(`
      with selected as (
        select rowid as storage_rowid, id, session_id, sequence, time_created, time_updated,
          length(cast(data as blob)) as data_bytes
        from message where session_id = ? and id in (${placeholders})
      ), measured as (
        select *,
          row_number() over (
            order by sequence is null, sequence, time_created, storage_rowid
          ) as ordinal,
          sum(data_bytes) over (
            order by sequence is null, sequence, time_created, storage_rowid
            rows between unbounded preceding and current row
          ) as cumulative_data_bytes
        from selected
      )
      select measured.id, measured.session_id, measured.sequence,
        measured.time_created, measured.time_updated,
        case when cumulative_data_bytes <= ? then m.data else null end as data,
        data_bytes
      from measured
      inner join message m on m.id = measured.id and m.session_id = measured.session_id
      where cumulative_data_bytes <= ?
        or ordinal = (
          select min(overflow.ordinal) from measured as overflow
          where overflow.cumulative_data_bytes > ?
        )
      order by ordinal
    `)
    .all(
      sessionID,
      ...messageIDs,
      maxDataBytes,
      maxDataBytes,
      maxDataBytes,
    ) as unknown as BoundedMessageRow[];
  return admitRows(rows);
}
