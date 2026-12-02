import type { DatabaseSync } from "node:sqlite";
import { resolve } from "node:path";
import {
  HISTORY_DISCOVERY_SESSION_LIMIT,
  HISTORY_DISCOVERY_PART_LIMIT,
  HISTORY_DISCOVERY_PART_BYTES,
  HISTORY_DISCOVERY_TOTAL_BYTES,
  SESSION_HISTORY_SEARCH_TITLE_CHARACTER_LIMIT,
  HISTORY_DISCOVERY_TERM_LIMIT,
  HISTORY_DISCOVERY_TERM_CHARACTERS,
  type DiscoverSessionHistoryInput,
  type DiscoveredSessionHistory,
  type MessageId,
} from "@lcode/contracts";
import { decodeSessionRow } from "../codecs.js";
import type { SessionRow } from "../rows.js";

const RESULT_LIMIT = 20;
const FOLLOWING_MESSAGES = 2;
const TASK_TYPES = ["interactive", "fork", "workflow_parent"] as const;

/** 查询发现只决定候选与读取锚点；有效分支/可见性仍由后续原子窗口验证。 */
export async function discoverSessionHistory(
  db: DatabaseSync,
  input: DiscoverSessionHistoryInput,
): Promise<DiscoveredSessionHistory> {
  input.signal?.throwIfAborted();
  const terms = [
    ...new Set(
      input.queryTerms
        .slice(0, HISTORY_DISCOVERY_TERM_LIMIT)
        .map((term) =>
          term.slice(0, HISTORY_DISCOVERY_TERM_CHARACTERS).normalize("NFKC").toLowerCase(),
        )
        .filter(Boolean),
    ),
  ];
  const excludedSessionIds = new Set<string>([
    input.excludeSessionID,
    ...(input.excludeSessionIDs ?? []),
  ]);
  const sessions = historySessions(db, input);
  let partial = sessions.length > HISTORY_DISCOVERY_SESSION_LIMIT;
  // 仅通过 part_session_text_idx 扫描有效 text part，避免全表扫 95%+ 体积的 tool/reasoning 大对象。
  // 根因：此前发现阶段不感知 session.revert 边界，会命中回退已废弃分支的消息并把 anchor 选在旧分支，
  // 导致下游 activeReviewWindowMessages fail-closed 记为 failedSessionCount 并让活动分支无法召回。
  // 修复依据：按与 activeReviewWindowMessages 一致的分支规则（branchCutAfterMessageID /
  // createdMessageID / keptMessageIDs）在发现阶段限定仅扫描有效活动分支并据此解析消息边界。
  const buildReadPartsSql = (branchWhereClause: string) => `with selected as materialized (
    select p.rowid as ordinal, p.message_id, p.data,
      length(cast(p.data as blob)) as data_bytes
    from part p join message m on m.id = p.message_id and m.session_id = p.session_id
    where p.session_id = ?
      and json_valid(p.data)
      and json_extract(p.data, '$.type') = 'text'
      ${branchWhereClause}
    order by m.sequence is null desc, m.sequence desc, m.time_created desc,
      m.rowid desc, p.sequence is null desc, p.sequence desc, p.time_created desc, p.rowid desc limit ?)
    select message_id, data_bytes,
      case when data_bytes <= ${HISTORY_DISCOVERY_PART_BYTES} and
        sum(case when data_bytes <= ${HISTORY_DISCOVERY_PART_BYTES} then data_bytes else 0 end)
          over (order by ordinal desc rows between unbounded preceding and current row) <= ?
      then data else null end as data from selected order by ordinal desc`;
  const readParts = db.prepare(buildReadPartsSql(""));
  const readPartsAfter = db.prepare(
    buildReadPartsSql(
      "and (m.sequence is null, coalesce(m.sequence, 0), m.time_created, m.rowid) > (?, ?, ?, ?)",
    ),
  );
  const readPartsFrom = db.prepare(
    buildReadPartsSql(
      "and (m.sequence is null, coalesce(m.sequence, 0), m.time_created, m.rowid) >= (?, ?, ?, ?)",
    ),
  );
  let remainingBytes = HISTORY_DISCOVERY_TOTAL_BYTES;
  const ranked: Array<{
    session: ReturnType<typeof decodeSessionRow>;
    score: number;
    anchor: string | undefined;
    fullyScanned: boolean;
    branchFilter: ActiveBranchFilter;
  }> = [];
  for (const session of sessions.slice(0, HISTORY_DISCOVERY_SESSION_LIMIT)) {
    input.signal?.throwIfAborted();
    if (excludedSessionIds.has(session.id) || (session.parentID && session.taskType !== "fork"))
      continue;
    const branchFilter = resolveActiveBranchFilter(db, session);
    const titleScore = score(
      session.title.slice(0, SESSION_HISTORY_SEARCH_TITLE_CHARACTER_LIMIT),
      terms,
    );
    let bodyScore = 0;
    let anchor: string | undefined;
    let sessionTruncated = false;
    if (branchFilter.kind === "none") {
      sessionTruncated = true;
    } else if (remainingBytes <= 0) {
      partial = true;
      sessionTruncated = true;
    } else {
      const parts = (
        branchFilter.kind === "after"
          ? readPartsAfter.all(
              session.id,
              ...branchFilter.cursor,
              HISTORY_DISCOVERY_PART_LIMIT,
              remainingBytes,
            )
          : branchFilter.kind === "from"
            ? readPartsFrom.all(
                session.id,
                ...branchFilter.cursor,
                HISTORY_DISCOVERY_PART_LIMIT,
                remainingBytes,
              )
            : readParts.all(session.id, HISTORY_DISCOVERY_PART_LIMIT, remainingBytes)
      ) as {
        message_id: string;
        data: string | null;
        data_bytes: number;
      }[];
      if (parts.length >= HISTORY_DISCOVERY_PART_LIMIT) {
        partial = true;
        sessionTruncated = true;
      }
      for (const row of parts) {
        if (row.data === null) {
          partial = true;
          sessionTruncated = true;
          continue;
        }
        remainingBytes -= row.data_bytes;
        if (branchFilter.kind === "kept" && !branchFilter.keptSet.has(row.message_id)) continue;
        const part = JSON.parse(row.data);
        if (
          part.type !== "text" ||
          part.synthetic === true ||
          part.ignored === true ||
          typeof part.text !== "string"
        )
          continue;
        const current = score(part.text, terms);
        if (current > bodyScore) {
          bodyScore = current;
          anchor = row.message_id;
        }
      }
    }
    ranked.push({
      session,
      score: titleScore + bodyScore,
      anchor,
      fullyScanned: !sessionTruncated,
      branchFilter,
    });
  }
  ranked.sort(
    (a, b) =>
      b.score - a.score ||
      b.session.time.updated - a.session.time.updated ||
      (a.session.id < b.session.id ? -1 : a.session.id > b.session.id ? 1 : 0),
  );
  const limit = Number.isFinite(input.limit)
    ? Math.max(1, Math.min(RESULT_LIMIT, Math.trunc(input.limit)))
    : RESULT_LIMIT;
  // 仅对最终入选的前 limit 个候选计算消息边界，避免在 256 会话循环中做冗余查询。
  return {
    candidates: ranked
      .slice(0, limit)
      .map(({ session, score: discoveryScore, anchor, fullyScanned, branchFilter }) => {
        const throughMessageID = readBoundary(db, session.id, anchor, branchFilter);
        const hasUnscannedKeptPrefix =
          throughMessageID === undefined && (session.revert?.keptMessageIDs?.length ?? 0) > 0;
        return {
          session,
          throughMessageID,
          discoveryScore,
          fullyScanned: fullyScanned && !hasUnscannedKeptPrefix,
        };
      }),
    partial: partial || ranked.length > limit,
  };
}

function historySessions(db: DatabaseSync, input: DiscoverSessionHistoryInput) {
  const identity = input.workspaceIdentity?.trim();
  const path = "coalesce(nullif(path, ''), directory)";
  const windows = process.platform === "win32";
  // Windows picker 保存正斜杠，Runtime resolve 产生反斜杠；scope 必须与最终文件路径校验一致。
  // 只规范本地路径，带 identity 的记录仍严格按 identity 匹配，且在 SQL 内先过滤再限额。
  const cwd = process.cwd();
  const keyOf = (value: string) => {
    const normalized = resolve(cwd, value);
    return windows ? normalized.toLowerCase() : normalized;
  };
  db.function("lcode_history_path_key", { deterministic: true }, (value) =>
    typeof value === "string" && value ? keyOf(value) : null,
  );
  const key = identity ?? keyOf(input.workspaceRoot);
  const rows = db
    .prepare(`select * from session where time_archived is null
    and task_type in (${TASK_TYPES.map(() => "?").join(",")})
    and ${identity ? "trim(workspace_id) = ?" : `nullif(trim(workspace_id), '') is null and lcode_history_path_key(${path}) = ?`}
    order by time_updated desc, id desc limit ?`)
    .all(...TASK_TYPES, key, HISTORY_DISCOVERY_SESSION_LIMIT + 1) as unknown as SessionRow[];
  return rows.map(decodeSessionRow);
}

type MessageOrderCursor = readonly [number, number, number, number];
type ActiveBranchFilter =
  | { kind: "all" }
  | { kind: "none" }
  | { kind: "after"; cursor: MessageOrderCursor }
  | { kind: "from"; cursor: MessageOrderCursor }
  | { kind: "kept"; keptSet: ReadonlySet<string> };

function readMessageCursor(
  db: DatabaseSync,
  sessionID: string,
  messageID: string,
): MessageOrderCursor | undefined {
  const row = db
    .prepare(
      "select sequence, time_created, rowid as storage_rowid from message where session_id = ? and id = ?",
    )
    .get(sessionID, messageID) as
    | { sequence: number | null; time_created: number; storage_rowid: number }
    | undefined;
  if (!row) return undefined;
  return [Number(row.sequence === null), row.sequence ?? 0, row.time_created, row.storage_rowid];
}

function resolveActiveBranchFilter(
  db: DatabaseSync,
  session: ReturnType<typeof decodeSessionRow>,
): ActiveBranchFilter {
  const revert = session.revert;
  if (!revert) return { kind: "all" };
  const hasBranch = Boolean(
    revert.targetMessageID ||
    revert.createdMessageID ||
    revert.branchCutAfterMessageID ||
    revert.keptMessageIDs,
  );
  if (!hasBranch) return { kind: "all" };
  if (!revert.targetMessageID) return { kind: "none" };
  if (revert.branchCutAfterMessageID) {
    const cursor = readMessageCursor(db, session.id, revert.branchCutAfterMessageID);
    return cursor ? { kind: "after", cursor } : { kind: "none" };
  }
  if (revert.createdMessageID) {
    const cursor = readMessageCursor(db, session.id, revert.createdMessageID);
    return cursor ? { kind: "from", cursor } : { kind: "none" };
  }
  const keptSet = new Set<string>(revert.keptMessageIDs ?? []);
  return keptSet.size > 0 ? { kind: "kept", keptSet } : { kind: "none" };
}

function score(text: string, terms: readonly string[]): number {
  const normalized = text.normalize("NFKC").toLowerCase();
  return terms.reduce((sum, term) => sum + Number(normalized.includes(term)), 0);
}

function readBoundary(
  db: DatabaseSync,
  sessionID: string,
  anchorID: string | undefined,
  branchFilter: ActiveBranchFilter,
): MessageId | undefined {
  if (branchFilter.kind === "none") return undefined;
  if (!anchorID) {
    if (branchFilter.kind === "after") {
      return (
        db
          .prepare(`select id from message where session_id = ?
            and (sequence is null, coalesce(sequence, 0), time_created, rowid) > (?, ?, ?, ?)
            order by sequence is null desc, sequence desc, time_created desc, rowid desc limit 1`)
          .get(sessionID, ...branchFilter.cursor) as { id: MessageId } | undefined
      )?.id;
    }
    if (branchFilter.kind === "from") {
      return (
        db
          .prepare(`select id from message where session_id = ?
            and (sequence is null, coalesce(sequence, 0), time_created, rowid) >= (?, ?, ?, ?)
            order by sequence is null desc, sequence desc, time_created desc, rowid desc limit 1`)
          .get(sessionID, ...branchFilter.cursor) as { id: MessageId } | undefined
      )?.id;
    }
    if (branchFilter.kind === "kept") {
      const ids = [...branchFilter.keptSet];
      const placeholders = ids.map(() => "?").join(", ");
      return (
        db
          .prepare(`select id from message where session_id = ? and id in (${placeholders})
            order by sequence is null desc, sequence desc, time_created desc, rowid desc limit 1`)
          .get(sessionID, ...ids) as { id: MessageId } | undefined
      )?.id;
    }
    return (
      db
        .prepare(`select id from message where session_id = ?
          order by sequence is null desc, sequence desc, time_created desc, rowid desc limit 1`)
        .get(sessionID) as { id: MessageId } | undefined
    )?.id;
  }
  const anchorCursor = readMessageCursor(db, sessionID, anchorID);
  if (!anchorCursor) return undefined;
  const following = db
    .prepare(`select id from message where session_id = ?
    and (sequence is null, coalesce(sequence, 0), time_created, rowid) > (?, ?, ?, ?)
    order by sequence is null, sequence, time_created, rowid limit ?`)
    .all(sessionID, ...anchorCursor, FOLLOWING_MESSAGES) as { id: MessageId }[];
  if (branchFilter.kind === "kept") {
    let boundary = anchorID as MessageId;
    for (const row of following) {
      if (!branchFilter.keptSet.has(row.id)) break;
      boundary = row.id;
    }
    return boundary;
  }
  return following.at(-1)?.id ?? (anchorID as MessageId);
}
