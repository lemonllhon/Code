import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm, rmdir } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  createMessageId,
  createSessionId,
  createPartId,
  parseCompactBoundaryPayload,
} from "@lcode/contracts";
import { createSqliteSessionStore, type SqliteSessionStore } from "../session-store.js";

test("the complete native window survives SQLite close/reopen without a schema migration", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "lcode-native-compact-"));
  const dbPath = join(directory, "session.db");
  let store: SqliteSessionStore | undefined;
  t.after(async () => {
    store?.close();
    for (const suffix of ["", "-wal", "-shm"]) await rm(`${dbPath}${suffix}`, { force: true });
    await rmdir(directory);
  });
  store = createSqliteSessionStore({ dbPath });
  const sessionID = createSessionId();
  const messageID = createMessageId();
  await store.createSession({
    id: sessionID,
    projectID: "fixture",
    directory: "fixture",
    slug: "fixture",
    title: "fixture",
    version: "1",
  } as never);
  await store.saveMessage({
    id: messageID,
    sessionID,
    role: "user",
    agent: "fixture",
    time: { created: 1 },
  } as never);
  const window = {
    protocol: "openai-responses",
    version: 1,
    scopeKey: "a".repeat(64),
    modelId: "fixture",
    requestShapeHash: "b".repeat(64),
    payload: JSON.stringify([
      { type: "message", role: "user", content: "retained" },
      {
        type: "compaction",
        id: "fixture",
        encrypted_content: "opaque-fixture",
        extra: { preserved: true },
      },
    ]),
  };
  const compactBoundary = parseCompactBoundaryPayload({
    boundaryId: "boundary",
    trigger: "auto",
    preCompactTokenCount: 1000,
    summarizedMessageCount: 2,
    summaryMessageIds: [messageID],
    traceId: "trace",
    nativeWindow: window,
  });
  await store.savePart({
    id: createPartId(),
    sessionID,
    messageID,
    type: "compaction",
    auto: true,
    compactBoundary,
  });
  store.close();
  store = undefined;
  store = createSqliteSessionStore({ dbPath });
  const records = await store.messages({ sessionID });
  const part = records[0]?.parts.find((item) => item.type === "compaction");
  assert.ok(part?.type === "compaction");
  assert.deepEqual(part.compactBoundary?.nativeWindow, window);
});
