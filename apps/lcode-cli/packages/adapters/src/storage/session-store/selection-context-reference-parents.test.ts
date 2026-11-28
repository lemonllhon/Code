import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { tmpdir } from "node:os";
import type {
  CreateSessionInput,
  ForkCommitBundle,
  MessageWithParts,
  SessionId,
} from "@lcode/contracts";
import { createSqliteSessionStore } from "../session-store.js";
import { messagesSync } from "./repositories/messages.js";

const PARENT = "reference-parent" as SessionId;
const REMOVED = "removed-input";
const REMOVED_TEXT = "Removed input must never reappear in inherited context";
function session(id: string, parent?: string): CreateSessionInput {
  return {
    id: id as SessionId,
    projectID: "fixture" as never,
    slug: id,
    directory: "/fixture",
    title: id,
    version: "test",
    ...(parent ? { parentID: parent as SessionId, taskType: "selection_side_chat" as const } : {}),
  };
}
function message(id: string, role: "user" | "assistant", text: string): MessageWithParts {
  const base = { id: id as never, sessionID: PARENT, agent: "fixture", time: { created: 1 } };
  return {
    info:
      role === "user"
        ? { ...base, role }
        : {
            ...base,
            role,
            parentID: REMOVED as never,
            mode: "build",
            path: { cwd: "/fixture", root: "/fixture" },
            cost: 0,
            tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          },
    parts: [
      { id: `${id}-text` as never, sessionID: PARENT, messageID: id as never, type: "text", text },
    ],
  };
}
async function fixture(store: ReturnType<typeof createSqliteSessionStore>, orphan: boolean) {
  await store.createSession(session(PARENT));
  for (const item of [
    message(REMOVED, "user", REMOVED_TEXT),
    message("reply-one", "assistant", "Kept answer one"),
    message("reply-two", "assistant", "Kept answer two"),
    message("kept-input", "user", "Kept input"),
  ]) {
    await store.saveMessage(item.info);
    await store.saveParts({ sessionID: PARENT, messageID: item.info.id, parts: item.parts });
  }
  if (orphan)
    await store.setRevert({
      sessionID: PARENT,
      revert: {
        messageID: "kept-input" as never,
        targetMessageID: REMOVED as never,
        keptMessageIDs: ["reply-one", "reply-two", "kept-input"] as never[],
        branchCutAfterMessageID: "kept-input" as never,
        kind: "conversation_rewind",
        scope: "conversation",
      },
    });
  const captured = await store.captureSelectionSideContext({ sessionID: PARENT });
  for (const id of ["child-a", "child-b"]) {
    const bundle: ForkCommitBundle = {
      child: session(id, PARENT),
      inheritedContext: { snapshotId: captured.snapshotId },
      messages: [],
      entries: [],
      commandFact: {
        parentSessionId: PARENT,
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
    await store.commitForkBundle(bundle);
  }
  return captured;
}
function assertClosedReferences(messages: MessageWithParts[], child: string) {
  const anchors = messages.filter(
    (m) => m.info.role === "user" && m.info.synthetic && m.parts.length === 0,
  );
  assert.equal(anchors.length, 1, "two assistants share one structural parent");
  const anchor = anchors[0]!;
  assert.ok(anchor.info.role === "user");
  assert.equal(anchor.info.sessionID, child);
  assert.equal(anchor.info.visibility, "model-only");
  assert.equal(anchor.info.semantics?.uiVisibility, "hidden");
  assert.equal(anchor.info.semantics?.providerVisibility, "hidden");
  assert.equal(anchor.info.semantics?.transcriptVisibility, "hidden");
  for (const m of messages)
    if (m.info.role === "assistant") assert.equal(m.info.parentID, anchor.info.id);
  assert.equal(JSON.stringify(messages).includes(REMOVED_TEXT), false);
  assert.deepEqual(
    messages.flatMap((m) => m.parts.filter((p) => p.type === "text").map((p) => p.text)),
    ["Kept answer one", "Kept answer two", "Kept input"],
  );
}

test("rewound inherited history gets one child-local empty parent without restoring removed input", async () => {
  const store = createSqliteSessionStore({ dbPath: ":memory:" });
  try {
    const captured = await fixture(store, true);
    const db = (store as unknown as { db: DatabaseSync }).db;
    const manifestBefore = db
      .prepare("select manifest from selection_context_snapshot where id=?")
      .get(captured.snapshotId)?.manifest;
    const changesBefore = db.prepare("select total_changes() n").get()?.n;
    const a = await store.messages({ sessionID: "child-a" as SessionId });
    const b = await store.messages({ sessionID: "child-b" as SessionId });
    assert.equal(await store.countMessages({ sessionID: "child-a" as SessionId }), a.length);
    assert.deepEqual(
      await store.readMessagePrefix({ sessionID: "child-a" as SessionId, limit: 2 }),
      a.slice(0, 2),
    );
    assertClosedReferences(a, "child-a");
    assertClosedReferences(b, "child-b");
    assert.notEqual(a[0]?.info.id, b[0]?.info.id);
    assert.equal(
      db
        .prepare("select manifest from selection_context_snapshot where id=?")
        .get(captured.snapshotId)?.manifest,
      manifestBefore,
    );
    assert.equal(
      db.prepare("select total_changes() n").get()?.n,
      changesBefore,
      "read repair never writes a snapshot or source branch",
    );
    assert.equal(
      JSON.parse(String(manifestBefore)).messages.length,
      3,
      "existing v1 manifests need no new persisted anchor row",
    );
  } finally {
    store.close();
  }
});

test("an existing snapshot recovers read-only after parent deletion and keeps stable identities", async () => {
  const directory = await mkdtemp(join(tmpdir(), "selection-reference-"));
  const dbPath = join(directory, "fixture.sqlite");
  let store: ReturnType<typeof createSqliteSessionStore> | undefined = createSqliteSessionStore({
    dbPath,
  });
  try {
    await fixture(store, true);
    const before = await store.messages({ sessionID: "child-a" as SessionId });
    (store as unknown as { db: DatabaseSync }).db
      .prepare("delete from session where id=?")
      .run(PARENT);
    store.close();
    store = undefined;
    const readOnly = new DatabaseSync(dbPath, { readOnly: true });
    try {
      readOnly.exec("pragma query_only=on");
      const recovered = messagesSync(readOnly, { sessionID: "child-a" as SessionId });
      assertClosedReferences(recovered, "child-a");
      assert.deepEqual(recovered, before);
    } finally {
      readOnly.close();
    }
  } finally {
    store?.close();
    assert.equal(dirname(directory), tmpdir());
    assert.ok(basename(directory).startsWith("selection-reference-"));
    await rm(directory, { recursive: true, force: true });
  }
});

test("a complete inherited parent is retained with its original content and is never replaced", async () => {
  const store = createSqliteSessionStore({ dbPath: ":memory:" });
  try {
    await fixture(store, false);
    const messages = await store.messages({ sessionID: "child-a" as SessionId });
    assert.equal(messages.length, 4);
    assert.equal(messages.filter((m) => m.info.role === "user" && m.info.synthetic).length, 0);
    assert.ok(JSON.stringify(messages).includes(REMOVED_TEXT));
    assert.equal(
      messages[1]?.info.role === "assistant" && messages[1].info.parentID,
      messages[0]?.info.id,
    );
  } finally {
    store.close();
  }
});
