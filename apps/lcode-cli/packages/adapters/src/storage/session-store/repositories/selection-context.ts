import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  selectionContextManifestSchema,
  type SelectionContextManifest,
} from "./selection-context-schema.js";
import { mergeInheritedSelectionContext } from "./selection-context-read.js";
import {
  selectActiveConversationBranch,
  type MessageWithParts,
  type SessionId,
  type SelectionSideContextSnapshot,
} from "@lcode/contracts";
import { decodeMessageRow, decodePartRow } from "../codecs.js";
import type { MessageRow, PartRow } from "../rows.js";
import { getSession } from "./sessions.js";
import { storedPartData } from "./message-parts.js";

const CAPTURE_SAVEPOINT = "selection_context_capture";
export function contentId(data: string): string {
  return createHash("sha256").update(data).digest("hex");
}

function describe(
  snapshotId: string,
  manifest: SelectionContextManifest,
  loadedDataBytes: number,
  reused: boolean,
): SelectionSideContextSnapshot {
  return {
    snapshotId,
    ...(manifest.modelSelection ? { modelSelection: manifest.modelSelection } : {}),
    targetMessageId: manifest.messages.at(-1)?.id,
    messageCount: manifest.messages.length,
    partCount: manifest.messages.reduce((n, m) => n + m.parts.length, 0),
    loadedDataBytes,
    reused,
  };
}

/** 同连接无 await 的 savepoint：版本/边界/正文冻结来自一次一致读。 */
export function captureSelectionSideContext(
  db: DatabaseSync,
  input: { sessionID: SessionId; activeTurnId?: string },
): SelectionSideContextSnapshot {
  db.exec(`savepoint ${CAPTURE_SAVEPOINT}`);
  try {
    const parent = getSession(db, input.sessionID);
    if (!parent) throw new Error("Selection context parent not found");
    const revision = Number(
      db
        .prepare("select revision from selection_context_revision where session_id=?")
        .get(input.sessionID)?.revision ?? 0,
    );
    const boundary = input.activeTurnId ?? "";
    const cached = db
      .prepare(`select h.snapshot_id, s.manifest from selection_context_head h
      join selection_context_snapshot s on s.id=h.snapshot_id where h.session_id=? and h.revision=? and h.boundary=?`)
      .get(input.sessionID, revision, boundary);
    if (cached) {
      const result = describe(
        String(cached.snapshot_id),
        selectionContextManifestSchema.parse(JSON.parse(String(cached.manifest))),
        0,
        true,
      );
      db.exec(`release savepoint ${CAPTURE_SAVEPOINT}`);
      return result;
    }
    let rows = db
      .prepare(
        "select * from message where session_id=? order by sequence is null, sequence, time_created, rowid",
      )
      .all(input.sessionID) as unknown as MessageRow[];
    let inheritedParts:
      | { id: string; message_id: string; data: string; blob_id: null }[]
      | undefined;
    if (
      db
        .prepare("select 1 from selection_context_attachment where session_id=?")
        .get(input.sessionID)
    ) {
      const localParts = db
        .prepare(
          "select * from part where session_id=? order by sequence is null,sequence,time_created,id",
        )
        .all(input.sessionID) as unknown as PartRow[];
      const local: MessageWithParts[] = rows.map((row) => ({
        info: decodeMessageRow(row),
        parts: localParts.filter((p) => p.message_id === row.id).map(decodePartRow),
      }));
      const logical = mergeInheritedSelectionContext(db, input.sessionID, local);
      rows = logical.map((m, sequence) => ({
        id: m.info.id,
        session_id: input.sessionID,
        sequence,
        time_created: m.info.time.created,
        time_updated: m.info.time.created,
        data: JSON.stringify(m.info),
      }));
      inheritedParts = logical.flatMap((m) =>
        m.parts.map((p) => ({
          id: p.id,
          message_id: m.info.id,
          data: JSON.stringify(storedPartData(p)),
          blob_id: null,
        })),
      );
    }
    let history = selectActiveConversationBranch(
      rows.map((row) => ({ info: decodeMessageRow(row), parts: [] })),
      {
        branchCutAfterMessageId: parent.revert?.branchCutAfterMessageID,
        rewindCreatedMessageId: parent.revert?.createdMessageID,
        rewindKeptMessageIds: parent.revert?.keptMessageIDs,
        rewindTargetMessageId: parent.revert?.targetMessageID,
      },
    );
    if (input.activeTurnId) {
      const user = history.findIndex(
        (m) =>
          m.info.role === "user" &&
          m.info.anchor?.origin === "realUser" &&
          m.info.anchor.turnId === input.activeTurnId,
      );
      const start = history.findIndex((m) => m.info.anchor?.turnId === input.activeTurnId);
      if (user >= 0) history = history.slice(0, user + 1);
      else if (start >= 0) history = history.slice(0, start);
    }
    const inheritedModel = [...history].reverse().flatMap((m) => {
      const info = m.info;
      if (info.role === "user") return info.modelSelection ? [info.modelSelection] : [];
      return info.providerId && info.modelId
        ? [
            {
              providerId: String(info.providerId),
              modelId: String(info.modelId),
              ...(info.reasoningLevel ? { options: { reasoningLevel: info.reasoningLevel } } : {}),
            },
          ]
        : [];
    })[0];
    const ids = new Set(history.map((m) => String(m.info.id)));
    const manifest: SelectionContextManifest = {
      version: 1,
      sourceSessionId: input.sessionID,
      ...(inheritedModel ? { modelSelection: inheritedModel } : {}),
      messages: [],
    };
    const blobInsert = db.prepare("insert or ignore into selection_context_blob values (?,?)");
    const sourceInsert = db.prepare(
      "insert or replace into selection_context_source values (?,?,?,?)",
    );
    const sourceFind = db.prepare(
      "select blob_id from selection_context_source where kind=? and source_id=?",
    );
    let bytes = 0;
    const freeze = (kind: string, id: string, data: string | null, previous?: string): string => {
      const existing = previous ?? sourceFind.get(kind, id)?.blob_id;
      if (existing) return String(existing);
      if (data === null) throw new Error("Selection context source disappeared");
      const hash = contentId(data);
      blobInsert.run(hash, data);
      sourceInsert.run(kind, id, input.sessionID, hash);
      bytes += Buffer.byteLength(data);
      return hash;
    };
    const byId = new Map<string, SelectionContextManifest["messages"][number]>();
    for (const row of rows) {
      if (!ids.has(row.id)) continue;
      const item = {
        id: row.id,
        info: freeze("message", row.id, row.data),
        parts: [] as { id: string; blob: string }[],
      };
      byId.set(row.id, item);
      manifest.messages.push(item);
    }
    // 已冻结正文只查询摘要引用；父会话有新提交时也不反复读取所有旧工具输出。
    const parts =
      inheritedParts ??
      (db
        .prepare(`select p.id,p.message_id,c.blob_id,
      case when c.blob_id is null then p.data else null end data
      from part p left join selection_context_source c on c.kind='part' and c.source_id=p.id
      where p.session_id=? and p.message_id in (select value from json_each(?))
      order by p.message_id,p.sequence is null,p.sequence,p.time_created,p.id`)
        .all(input.sessionID, JSON.stringify([...ids])) as {
        id: string;
        message_id: string;
        data: string | null;
        blob_id: string | null;
      }[]);
    for (const part of parts)
      byId.get(part.message_id)!.parts.push({
        id: part.id,
        blob: freeze("part", part.id, part.data, part.blob_id ?? undefined),
      });
    const data = JSON.stringify(manifest);
    const snapshotId = contentId(data);
    db.prepare("insert or ignore into selection_context_snapshot values (?,?)").run(
      snapshotId,
      data,
    );
    const member = db.prepare("insert or ignore into selection_context_member values (?,?)");
    for (const m of manifest.messages) {
      member.run(snapshotId, m.info);
      for (const part of m.parts) member.run(snapshotId, part.blob);
    }
    db.prepare(`insert into selection_context_head values (?,?,?,?) on conflict(session_id)
      do update set revision=excluded.revision,boundary=excluded.boundary,snapshot_id=excluded.snapshot_id`).run(
      input.sessionID,
      revision,
      boundary,
      snapshotId,
    );
    db.exec(`release savepoint ${CAPTURE_SAVEPOINT}`);
    return describe(snapshotId, manifest, bytes, false);
  } catch (error) {
    db.exec(`rollback to savepoint ${CAPTURE_SAVEPOINT}; release savepoint ${CAPTURE_SAVEPOINT}`);
    throw error;
  }
}

export function attachSelectionContext(
  db: DatabaseSync,
  child: { id: string; parentID?: string },
  snapshotId: string,
): void {
  const row = db
    .prepare("select manifest from selection_context_snapshot where id=?")
    .get(snapshotId);
  if (
    !row ||
    selectionContextManifestSchema.parse(JSON.parse(String(row.manifest))).sourceSessionId !==
      child.parentID
  )
    throw new Error("Selection context owner mismatch");
  db.prepare("insert into selection_context_attachment values (?,?)").run(child.id, snapshotId);
}

/** 继承内容不可变，child 删除只写遮罩，不能删除其它 child 共用的正文。 */
export function excludeInheritedItem(
  db: DatabaseSync,
  sessionId: string,
  kind: "message" | "part",
  id: string,
): void {
  db.prepare(`insert or ignore into selection_context_exclusion
    select session_id,?,? from selection_context_attachment where session_id=?`).run(
    kind,
    id,
    sessionId,
  );
}
