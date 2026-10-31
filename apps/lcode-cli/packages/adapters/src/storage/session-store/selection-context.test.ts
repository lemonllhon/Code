import assert from "node:assert/strict";
import test from "node:test";
import type { DatabaseSync } from "node:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  CreateSessionInput,
  ForkCommitBundle,
  MessageId,
  MessageWithParts,
  ProjectId,
  SessionId,
} from "@lcode/contracts";
import { createSqliteSessionStore } from "../session-store.js";

function session(id: string, parent?: string): CreateSessionInput {
  return {
    id: id as SessionId,
    projectID: "fixture" as ProjectId,
    slug: id,
    directory: "/fixture",
    title: id,
    version: "test",
    ...(parent ? { parentID: parent as SessionId, taskType: "selection_side_chat" as const } : {}),
  };
}
function message(id: string, text: string): MessageWithParts {
  return {
    info: {
      id: id as MessageId,
      sessionID: "parent" as SessionId,
      role: "user",
      time: { created: 1 },
      agent: "fixture",
    },
    parts: [
      {
        id: `part-${id}` as never,
        messageID: id as MessageId,
        sessionID: "parent" as SessionId,
        type: "text",
        text,
      },
    ],
  };
}
function bundle(id: string, snapshotId: string): ForkCommitBundle {
  return {
    child: session(id, "parent"),
    inheritedContext: { snapshotId },
    messages: [],
    entries: [],
    commandFact: {
      parentSessionId: "parent",
      sourceCommandId: `create-${id}`,
      ack: {
        commandId: `create-${id}`,
        status: "accepted",
        revisionAtDecision: 0,
        result: { type: "createSelectionSideSession", sessionId: id },
      },
      metadata: {},
    },
  };
}

test("selection context shares immutable payloads, keeps child-local identities and survives parent deletion", async () => {
  const store = createSqliteSessionStore({ dbPath: ":memory:" });
  try {
    await store.createSession(session("parent"));
    const original = message("first", "synthetic context ".repeat(100_000));
    await store.saveMessage(original.info);
    await store.saveParts({
      sessionID: original.info.sessionID,
      messageID: original.info.id,
      parts: original.parts,
    });
    const first = await store.captureSelectionSideContext({ sessionID: "parent" as SessionId });
    const repeat = await store.captureSelectionSideContext({ sessionID: "parent" as SessionId });
    assert.equal(repeat.snapshotId, first.snapshotId);
    assert.equal(repeat.reused, true);
    assert.equal(repeat.loadedDataBytes, 0);
    for (const id of ["child-a", "child-b"])
      await store.commitForkBundle(bundle(id, first.snapshotId));
    const a = await store.messages({ sessionID: "child-a" as SessionId });
    const b = await store.messages({ sessionID: "child-b" as SessionId });
    assert.equal(a[0]?.info.sessionID, "child-a");
    assert.notEqual(a[0]?.info.id, b[0]?.info.id);
    assert.equal(a[0]?.info.role === "user" && a[0].info.visibility, "model-only");
    assert.equal(
      a[0]?.parts[0]?.type === "text" && a[0].parts[0].text,
      original.parts[0]?.type === "text" && original.parts[0].text,
    );
    const db = (store as unknown as { db: DatabaseSync }).db;
    assert.equal(
      db.prepare("select count(*) n from message where session_id like 'child-%'").get()?.n,
      0,
    );
    assert.equal(db.prepare("select count(*) n from selection_context_blob").get()?.n, 2);
    await store.savePart({ ...original.parts[0]!, type: "text", text: "changed parent" } as never);
    assert.deepEqual(await store.messages({ sessionID: "child-a" as SessionId }), a);
    const newer = await store.captureSelectionSideContext({ sessionID: "parent" as SessionId });
    assert.notEqual(newer.snapshotId, first.snapshotId);
    db.prepare("delete from session where id=?").run("parent");
    assert.deepEqual(await store.messages({ sessionID: "child-a" as SessionId }), a);
    db.prepare("delete from session where id=?").run("child-a");
    assert.equal((await store.messages({ sessionID: "child-b" as SessionId })).length, 1);
    db.prepare("delete from session where id=?").run("child-b");
    assert.equal(db.prepare("select count(*) n from selection_context_snapshot").get()?.n, 0);
  } finally {
    store.close();
  }
});

test("selection snapshots recover from capture rollback and restart with ten isolated children", async () => {
  const directory = await mkdtemp(join(tmpdir(), "side-context-"));
  const dbPath = join(directory, "fixture.db");
  let store = createSqliteSessionStore({ dbPath });
  try {
    await store.createSession(session("parent"));
    const original = message("source", "restart context");
    original.parts.push({
      ...original.parts[0]!,
      id: "source-tool" as never,
      type: "tool",
      tool: "fixture",
      callID: "source-call",
      state: {
        status: "completed",
        input: {},
        output: "tool result",
        title: "fixture",
        metadata: {},
        time: { start: 1, end: 2 },
      },
    } as never);
    original.parts.push({
      ...original.parts[0]!,
      id: "source-subtask" as never,
      type: "subtask",
      prompt: "fixture",
      description: "fixture",
      agent: "fixture",
      model: { providerId: "fixture", modelId: "model" },
    } as never);
    await store.saveMessage(original.info);
    await store.saveParts({
      sessionID: original.info.sessionID,
      messageID: original.info.id,
      parts: original.parts,
    });
    let db = (store as unknown as { db: DatabaseSync }).db;
    db.exec(
      "create trigger fixture_capture_abort before insert on selection_context_head begin select raise(abort, 'capture fault'); end",
    );
    await assert.rejects(
      store.captureSelectionSideContext({ sessionID: "parent" as SessionId }),
      /capture fault/,
    );
    assert.equal(db.prepare("select count(*) n from selection_context_blob").get()?.n, 0);
    db.exec("drop trigger fixture_capture_abort");
    const captured = await store.captureSelectionSideContext({ sessionID: "parent" as SessionId });
    for (let i = 0; i < 10; i++)
      await store.commitForkBundle(bundle(`child-${i}`, captured.snapshotId));
    assert.equal(db.prepare("select count(*) n from selection_context_snapshot").get()?.n, 1);
    assert.equal(db.prepare("select count(*) n from selection_context_attachment").get()?.n, 10);
    const before = await store.messages({ sessionID: "child-0" as SessionId });
    assert.equal(before[0]?.parts[1]?.type, "tool");
    assert.notEqual(
      before[0]?.parts[1]?.type === "tool" && before[0].parts[1].callID,
      "source-call",
    );
    store.close();
    store = createSqliteSessionStore({ dbPath });
    db = (store as unknown as { db: DatabaseSync }).db;
    assert.deepEqual(await store.messages({ sessionID: "child-0" as SessionId }), before);
    const nested = await store.captureSelectionSideContext({ sessionID: "child-0" as SessionId });
    const grandchild = bundle("grandchild", nested.snapshotId);
    grandchild.child.parentID = "child-0" as SessionId;
    grandchild.commandFact.parentSessionId = "child-0";
    await store.commitForkBundle(grandchild);
    const subtask = (await store.messages({ sessionID: "grandchild" as SessionId }))[0]?.parts[2];
    assert.deepEqual(subtask?.type === "subtask" && subtask.model, {
      providerId: "fixture",
      modelId: "model",
    });
    db.prepare("delete from session where id=?").run("parent");
    for (let i = 0; i < 9; i++) db.prepare("delete from session where id=?").run(`child-${i}`);
    assert.equal((await store.messages({ sessionID: "child-9" as SessionId })).length, 1);
    assert.equal((await store.messages({ sessionID: "grandchild" as SessionId })).length, 1);
    db.prepare("delete from session where id=?").run("child-9");
    db.prepare("delete from session where id=?").run("grandchild");
    assert.equal(db.prepare("select count(*) n from selection_context_blob").get()?.n, 0);
  } finally {
    store.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("selection context bounds a running parent, preserves overrides and atomic rollback", async () => {
  const store = createSqliteSessionStore({ dbPath: ":memory:" });
  try {
    await store.createSession(session("parent"));
    for (const id of ["before", "running", "unfinished"]) {
      const m = message(id, id);
      if (id === "running") m.info.anchor = { turnId: "turn-running" as never, origin: "realUser" };
      await store.saveMessage(m.info);
      await store.savePart(m.parts[0]!);
    }
    const snapshot = await store.captureSelectionSideContext({
      sessionID: "parent" as SessionId,
      activeTurnId: "turn-running",
    });
    await store.commitForkBundle(bundle("child", snapshot.snapshotId));
    const inherited = await store.messages({ sessionID: "child" as SessionId });
    assert.equal(inherited.length, 2);
    const first = inherited[0]!;
    const second = inherited[1]!;
    const beforeMask = await store.captureSelectionSideContext({ sessionID: "child" as SessionId });
    await store.removePart({
      sessionID: "child" as SessionId,
      messageID: first.info.id,
      partID: first.parts[0]!.id,
    });
    const afterMask = await store.captureSelectionSideContext({ sessionID: "child" as SessionId });
    assert.notEqual(afterMask.snapshotId, beforeMask.snapshotId);
    assert.equal(afterMask.partCount, 1);
    await store.saveParts({
      sessionID: "child" as SessionId,
      messageID: second.info.id,
      parts: [{ ...second.parts[0]!, type: "text", text: "child override" } as never],
    });
    const overridden = (await store.messages({ sessionID: "child" as SessionId }))[1]?.parts[0];
    assert.equal(overridden?.type === "text" && overridden.text, "child override");
    await store.removeMessage({ sessionID: "child" as SessionId, messageID: first.info.id });
    assert.equal((await store.messages({ sessionID: "child" as SessionId })).length, 1);
    assert.equal((await store.messages({ sessionID: "parent" as SessionId })).length, 3);
    const nested = await store.captureSelectionSideContext({ sessionID: "child" as SessionId });
    assert.equal(nested.messageCount, 1);
    await store.removePart({
      sessionID: "child" as SessionId,
      messageID: second.info.id,
      partID: second.parts[0]!.id,
    });
    const maskedPart = await store.captureSelectionSideContext({ sessionID: "child" as SessionId });
    assert.notEqual(maskedPart.snapshotId, nested.snapshotId);
    assert.equal(maskedPart.partCount, 0);
    await store.removeMessage({ sessionID: "child" as SessionId, messageID: second.info.id });
    const maskedMessage = await store.captureSelectionSideContext({
      sessionID: "child" as SessionId,
    });
    assert.equal(maskedMessage.messageCount, 0);
    const duplicate = await store.commitForkBundle(bundle("child", snapshot.snapshotId));
    assert.equal(duplicate.id, "child");
  } finally {
    store.close();
  }
  const failing = createSqliteSessionStore({
    dbPath: ":memory:",
    forkCommitFaultAt: "afterMessages",
  });
  try {
    await failing.createSession(session("parent"));
    const snapshot = await failing.captureSelectionSideContext({
      sessionID: "parent" as SessionId,
    });
    await assert.rejects(
      failing.commitForkBundle(bundle("failed-child", snapshot.snapshotId)),
      /injected fork commit fault/,
    );
    const db = (failing as unknown as { db: DatabaseSync }).db;
    assert.equal(db.prepare("select count(*) n from selection_context_attachment").get()?.n, 0);
    assert.equal(await failing.getSession("failed-child" as SessionId), null);
  } finally {
    failing.close();
  }
});
