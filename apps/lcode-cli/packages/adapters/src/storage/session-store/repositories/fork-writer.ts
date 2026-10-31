import type { DatabaseSync } from "node:sqlite";
import type { ForkCommitBundle } from "@lcode/contracts";
import { partCreatedAt } from "../codecs.js";
import { storedPartData } from "./message-parts.js";
import { touchSession } from "./sessions.js";

/** fork 是新 child，序号由 bundle 顺序确定；同事务内不能逐条 await 或重复 touch。 */
export function saveForkMessages(db: DatabaseSync, bundle: ForkCommitBundle): void {
  const messageWriter = db.prepare(
    "insert into message(id,session_id,time_created,time_updated,data,sequence) values (?,?,?,?,?,?)",
  );
  const partWriter = db.prepare(
    "insert into part(id,message_id,session_id,time_created,time_updated,data,sequence) values (?,?,?,?,?,?,?)",
  );
  const legacy = (table: "message" | "part", keys: string[]) => {
    if (
      !bundle.copySources ||
      Object.keys(table === "message" ? bundle.copySources.messages : bundle.copySources.parts)
        .length === 0
    )
      return new Map<string, Record<string, unknown>>();
    const fields = keys
      .map(
        (key) =>
          `'${key}', json_extract(data,'$.${key}'), '__has_${key}', json_type(data,'$.${key}')`,
      )
      .join(",");
    const rows = db
      .prepare(`select id,json_object(${fields}) data from ${table} where session_id=?`)
      .all(bundle.child.parentID!) as { id: string; data: string }[];
    return new Map(
      rows.map((row) => [
        row.id,
        Object.fromEntries(
          keys
            .filter(
              (key) => (JSON.parse(row.data) as Record<string, unknown>)[`__has_${key}`] !== null,
            )
            .map((key) => [key, (JSON.parse(row.data) as Record<string, unknown>)[key]]),
        ),
      ]),
    );
  };
  const messageLegacy = legacy("message", ["model", "providerID", "modelID", "variant"]);
  const partLegacy = legacy("part", ["fromModel", "toModel", "model"]);
  const now = Date.now();
  bundle.messages.forEach((message, sequence) => {
    const { id, sessionID, ...data } = message.info;
    const selection = message.info.role === "user" ? message.info.modelSelection : undefined;
    const stored =
      message.info.role === "user"
        ? {
            ...data,
            model: selection
              ? {
                  providerID: selection.providerId,
                  modelID: selection.modelId,
                  ...(selection.options?.reasoningLevel
                    ? { variant: selection.options.reasoningLevel }
                    : {}),
                }
              : {},
          }
        : data;
    const source = bundle.copySources?.messages[id];
    if (source && !messageLegacy.has(source)) throw new Error("Fork message copy source missing");
    messageWriter.run(
      id,
      sessionID,
      message.info.time.created,
      message.info.role === "assistant"
        ? (message.info.time.completed ?? now)
        : message.info.time.created,
      JSON.stringify({ ...stored, ...(source ? messageLegacy.get(source) : {}) }),
      sequence,
    );
    message.parts.forEach((part, partSequence) => {
      const sourcePart = bundle.copySources?.parts[part.id];
      if (sourcePart && !partLegacy.has(sourcePart))
        throw new Error("Fork part copy source missing");
      partWriter.run(
        part.id,
        part.messageID,
        part.sessionID,
        partCreatedAt(part, now),
        now,
        JSON.stringify({
          ...storedPartData(part),
          ...(sourcePart ? partLegacy.get(sourcePart) : {}),
        }),
        partSequence,
      );
    });
  });
  if (bundle.messages.length) touchSession(db, bundle.child.id, now);
}
