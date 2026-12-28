import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { sessionSummarySchema } from "@lcode/shared/lcode-protocol-v4";
import { tsImport } from "tsx/esm/api";

const options = {
  parentURL: import.meta.url,
  tsconfig: fileURLToPath(new URL("../../../../tsconfig.json", import.meta.url)),
};
const { SessionsIndexStore } = await tsImport("../transport/sessionsIndexStore.ts", options);
const { subscribeTerminalTaskNotifications } = await tsImport("./useTaskNotifications.ts", options);

test("live index and replayed snapshot notify once after parent aggregation, never across epochs", async (t) => {
  const store = new SessionsIndexStore();
  t.after(() => store.close());
  const sent = [];
  const unsubscribe = subscribeTerminalTaskNotifications(
    store,
    { showTaskNotification: ({ status }) => sent.push(status) },
    ({ id }) => id,
  );
  t.after(unsubscribe);
  let receive;
  const transport = {
    onFrame(callback) {
      receive = callback;
      return () => {};
    },
    onAssemblyFault: () => () => {},
    onRuntimeRestart: () => () => {},
    subscribe: async () => ({ ack: { subscriptionId: "sub", mode: "snapshot" } }),
    activate() {},
    async unsubscribe() {},
  };
  await store.connect(transport);
  const parent = sessionSummarySchema.parse({
    sessionId: "parent",
    workspaceId: "w",
    title: "task",
    phase: "completedSuccess",
    sessionEnded: true,
    hasBackgroundWork: false,
    completionPending: false,
    createdAt: 1,
    lastActivityAt: 2,
  });
  const running = { ...parent, phase: "running", sessionEnded: false };
  const pending = sessionSummarySchema.parse({
    ...parent,
    completionPending: true,
    hasBackgroundWork: true,
  });
  function snapshot(logEpoch, session) {
    receive({
      subscriptionId: "sub",
      toSeq: 1,
      payload: { kind: "snapshot", snapshot: { workspaceId: "w", logEpoch, sessions: [session] } },
    });
  }
  function upsert(session) {
    const fromSeq = store.getState().seq;
    receive({
      subscriptionId: "sub",
      fromSeq,
      toSeq: fromSeq + 1,
      payload: { kind: "deltas", deltas: [{ op: "session.upserted", session }] },
    });
  }

  snapshot("original", running);
  upsert(pending);
  upsert({ ...pending, hasBackgroundWork: false });
  upsert(running);
  assert.deepEqual(sent, []);
  upsert(parent);
  upsert(parent);
  assert.deepEqual(sent, ["completed"]);
  upsert(running);
  snapshot("restart", parent);
  assert.deepEqual(sent, ["completed"]);
  upsert(running);
  await store.connect(transport, { forceSnapshot: true });
  snapshot("restart", parent);
  assert.deepEqual(sent, ["completed"]);
  upsert(pending);
  upsert(parent);
  assert.deepEqual(sent, ["completed", "completed"]);
  unsubscribe();
  upsert(running);
  upsert(parent);
  assert.equal(sent.length, 2);
});
