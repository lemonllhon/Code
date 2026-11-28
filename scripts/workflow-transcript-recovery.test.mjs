import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMockRuntime } from "../apps/lcode-cli/packages/core/src/runtime/methods/lint-runtime-fixture.ts";
import { createSqliteSessionStore } from "../apps/lcode-cli/packages/adapters/src/storage/session-store.ts";
import {
  seedActorTranscript,
  countActorTranscript,
} from "../apps/lcode-cli/packages/bootstrap/src/app/workflow-actor-transcript.ts";
import { persistStableForkCompletionBoundary } from "../apps/lcode-cli/packages/core/src/runtime/methods/stable-fork-boundary.ts";
import { resolveStableForkTargetFromTranscript } from "../apps/lcode-cli/packages/bootstrap/src/lcode-protocol-v4/stable-fork-target.ts";
async function database(t, ids) {
  const dir = await mkdtemp(join(tmpdir(), "workflow-recovery-"));
  const dbPath = join(dir, "test.db");
  let db = createSqliteSessionStore({ dbPath });
  t.after(async () => {
    db.close();
    await rm(dir, { recursive: true, force: true });
  });
  for (const id of ids)
    await db.createSession({
      id,
      projectID: "p",
      directory: dir,
      slug: id,
      title: id,
      version: "1",
    });
  return {
    db,
    dir,
    reopen() {
      db.close();
      db = createSqliteSessionStore({ dbPath });
      return db;
    },
  };
}
test("old incomplete seeds recover across reopen and chained revisions resolve local anchors", async (t) => {
  const databaseFixture = await database(t, ["source", "child", "grandchild"]);
  let { db, dir } = databaseFixture;
  await db.saveMessage({
    id: "m1",
    sessionID: "source",
    time: { created: 1 },
    role: "user",
    agent: "build",
  });
  await db.saveMessage({
    id: "m2",
    sessionID: "source",
    parentID: "m1",
    time: { created: 2, completed: 2 },
    role: "assistant",
    agent: "build",
    mode: "build",
    path: { root: dir, cwd: dir },
    cost: 0,
    tokens: { input: 2, output: 2, reasoning: 0, cache: { read: 0, write: 0 } },
  });
  for (const [i, text] of ["one", "two"].entries())
    await db.savePart({ id: "p" + i, sessionID: "source", messageID: "m2", type: "text", text });
  await persistStableForkCompletionBoundary(
    { sessionStore: db, sessionId: "source" },
    {
      startMessageId: "m1",
      boundaryMessageId: "m2",
      historyRoundCount: 1,
      traceContext: { turnId: "turn_source" },
    },
  );
  const seed = { sourceSessionId: "source", messageCount: 2 };
  const legacy = {
    messages: (x) => db.messages(x),
    saveMessage: (x) => db.saveMessage(x),
    savePart: (x) => {
      if (x.text === "two") throw Error("interrupted");
      return db.savePart(x);
    },
  };
  await assert.rejects(
    seedActorTranscript({ store: legacy, targetSessionId: "child", seed }),
    /interrupted/,
  );
  db = databaseFixture.reopen();
  await seedActorTranscript({ store: db, targetSessionId: "child", seed });
  await db.saveMessage({
    id: "later",
    sessionID: "child",
    time: { created: 3 },
    role: "user",
    agent: "build",
  });
  assert.equal(await seedActorTranscript({ store: db, targetSessionId: "child", seed }), undefined);
  await seedActorTranscript({
    store: db,
    targetSessionId: "grandchild",
    seed: { ...seed, sourceSessionId: "child" },
  });
  const full = db.messages.bind(db);
  db.messages = () => assert.fail("boundary count hydrated transcript");
  assert.equal(await countActorTranscript(db, "child"), 3);
  for (const id of ["source", "child", "grandchild"]) {
    const rows = await full({ sessionID: id });
    assert.deepEqual(
      rows[1].parts.map((p) => p.text),
      ["one", "two"],
    );
    const [start, boundary] = rows.map((m) => m.info.id);
    assert.equal(rows[1].info.anchor.boundaryMessageId, boundary);
    const resolved = await resolveStableForkTargetFromTranscript({
      messages: rows,
      store: db,
      candidate: {
        boundaryMessageId: boundary,
        startMessageId: start,
        productTurnId: "product",
        transcriptTurnId: "turn_source",
      },
    });
    assert.equal(resolved.ok, true);
  }
});
for (const active of [true, false])
  test(
    "transient notice promotion retries exactly once in " +
      (active ? "active" : "idle") +
      " delivery",
    async (t) => {
      const { db } = await database(t, ["parent"]);
      const { runtime, model, storedEvents } = createMockRuntime({}, undefined, "parent", {
        sessionStore: db,
      });
      const append = runtime.appendEvent.bind(runtime);
      let failedConsumption = false;
      runtime.appendEvent = async (event, trace) => {
        if (event.type === "background_task_result_consumed" && !failedConsumption) {
          failedConsumption = true;
          throw Error("temporary event write");
        }
        return append(event, trace);
      };
      let attempts = 0,
        requests = 0;
      const promote = db.promoteSessionInput.bind(db);
      db.db.exec(
        "create temp trigger fail_notice before insert on part begin select raise(abort,'transient'); end",
      );
      db.promoteSessionInput = async (input) => {
        attempts++;
        try {
          return await promote(input);
        } catch (error) {
          assert.equal(await db.countMessages({ sessionID: "parent" }), 0);
          assert.ok(
            (await db.listSessionInputs({ sessionID: "parent" })).every(
              (x) => x.status === "admitted",
            ),
          );
          assert.equal(
            JSON.stringify(runtime.messageHistory.borrowReadOnlyRuntimeEntries()).includes(
              "result-1",
            ),
            false,
          );
          assert.equal(
            storedEvents.filter((x) => x.type === "background_task_result_consumed").length,
            0,
          );
          db.db.exec("drop trigger fail_notice");
          throw error;
        }
      };
      model.streamText = async function* () {
        requests++;
        yield { type: "finish", finishReason: "stop", usage: { inputTokens: 10, outputTokens: 0 } };
      };
      runtime.runtimeCommandDrainActive = true;
      for (const text of active ? ["result-1"] : ["result-1", "result-2"]) {
        runtime.runtimeTaskRegistry.register({
          taskId: text,
          agentId: text,
          type: "local_agent",
          description: text,
          startedAt: new Date(),
          status: "completed",
        });
        runtime.enqueueBackgroundTaskNotification({
          taskId: text,
          text,
          originMeta: { backgroundSource: "workflow", title: text, workId: text },
          traceContext: runtime.rootTraceContext,
        });
      }
      if (active) {
        let result = await runtime.drainPendingRuntimeCommandsForActiveLoop();
        if (!result.drained) result = await runtime.drainPendingRuntimeCommandsForActiveLoop();
        assert.equal(result.drained, 1);
        assert.equal(result.workflowResultConsumed, true);
      } else {
        runtime.runtimeCommandDrainActive = false;
        await runtime.drainRuntimeCommandQueue();
      }
      const entries = await db.listSessionInputs({ sessionID: "parent" });
      assert.equal(entries.length, active ? 1 : 2);
      assert.equal(attempts, 2);
      const consumed = storedEvents
        .filter((x) => x.type === "background_task_result_consumed")
        .map((x) => x.payload);
      assert.deepEqual(
        consumed.map((x) => x.sourceCommandId),
        entries.map((x) => x.id),
      );
      assert.ok(
        consumed.every(
          (x) => x.delivery === (active ? "activeLoop" : "continuation") && x.lifecycleId,
        ),
      );
      assert.equal(new Set(consumed.map((x) => x.messageId)).size, 1);
      assert.ok(entries.every((x) => x.status === "promoted"));
      assert.equal(new Set(entries.map((x) => x.promotedMessageID)).size, 1);
      const notices = (await db.messages({ sessionID: "parent" })).filter(
        (x) => x.info.source === "background_task",
      );
      assert.equal(notices.length, 1);
      assert.equal(notices[0].parts.length, 1);
      assert.equal(runtime.runtimeCommandQueue.size(), 0);
      assert.equal(requests, active ? 0 : 1);
    },
  );

test("SQLite seed rolls back its receipt and every part on a mid-copy fault", async (t) => {
  const fixture = await database(t, ["source", "child"]);
  let { db } = fixture;
  await db.saveMessage({
    id: "m",
    sessionID: "source",
    role: "user",
    agent: "build",
    time: { created: 1 },
  });
  for (const [i, text] of ["one", "two", "three"].entries())
    await db.savePart({ id: "p" + i, messageID: "m", sessionID: "source", type: "text", text });
  const copy = () =>
    seedActorTranscript({
      store: db,
      targetSessionId: "child",
      seed: { sourceSessionId: "source", messageCount: 1 },
    });
  for (const failedPart of [0, 2]) {
    db.db.exec(
      `create temp trigger fail_part before insert on part when new.id='part_child-seed-0-${failedPart}' begin select raise(abort,'seed interrupted'); end`,
    );
    await assert.rejects(copy(), /seed interrupted/);
    db = fixture.reopen();
    assert.equal(await db.countMessages({ sessionID: "child" }), 0);
    assert.equal(
      (await db.sessionEntries({ sessionID: "child", type: "workflow/transcript_seed_v1" })).length,
      0,
    );
  }
  assert.equal(await copy(), 1);
  assert.equal(await copy(), undefined);
  assert.equal((await db.messages({ sessionID: "child" }))[0].parts.length, 3);
});

test("count and prefix never decode unrelated message parts", async (t) => {
  const { db } = await database(t, ["source", "child"]);
  const sessionID = "source";
  for (let i = 0; i < 80; i++) {
    const messageID = "m" + i;
    await db.saveMessage({
      id: messageID,
      sessionID,
      role: "user",
      time: { created: i + 1 },
      agent: "build",
    });
    await db.savePart({ id: "p" + i, messageID, sessionID, type: "text", text: "z".repeat(2048) });
    if (i % 2) assert.equal(await countActorTranscript(db, sessionID), i + 1);
  }
  // 若计数或前缀解码了第 80 条正文，损坏的测试行会令 JSON.parse 失败。
  db.db.exec("update part set data='invalid json' where id='p79'");
  assert.equal(await countActorTranscript(db, sessionID), 80);
  assert.equal((await db.readMessagePrefix({ sessionID, limit: 2 })).length, 2);
  assert.equal(
    await seedActorTranscript({
      store: db,
      targetSessionId: "child",
      seed: { sourceSessionId: sessionID, messageCount: 2 },
    }),
    2,
  );
  await assert.rejects(db.messages({ sessionID }), SyntaxError);
});

test("a persistent notification write failure leaves a retryable command without spinning", async (t) => {
  const { db } = await database(t, ["parent"]);
  const { runtime, model } = createMockRuntime({}, undefined, "parent", { sessionStore: db });
  let requests = 0;
  model.streamText = async function* () {
    requests++;
    yield { type: "finish", finishReason: "stop", usage: { inputTokens: 10, outputTokens: 0 } };
  };
  runtime.runtimeCommandDrainActive = true;
  runtime.enqueueBackgroundTaskNotification({
    text: "pending-result",
    traceContext: runtime.rootTraceContext,
  });
  db.db.exec(
    "create temp trigger no_parts before insert on part begin select raise(abort,'unavailable'); end",
  );
  runtime.runtimeCommandDrainActive = false;
  await runtime.drainRuntimeCommandQueue();
  assert.equal(requests, 0);
  assert.equal(runtime.runtimeCommandQueue.size(), 1);
  assert.equal(await db.countMessages({ sessionID: "parent" }), 0);
  db.db.exec("drop trigger no_parts");
  await runtime.drainRuntimeCommandQueue();
  assert.equal(requests, 1);
  assert.equal(runtime.runtimeCommandQueue.size(), 0);
});
