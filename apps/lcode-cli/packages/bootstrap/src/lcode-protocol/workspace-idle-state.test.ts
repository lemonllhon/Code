import assert from "node:assert/strict";
import test from "node:test";
import { createInMemorySessionEventStore, createSessionId } from "@lcode/contracts";
import { AgentRuntime } from "@lcode/core";
import { lcodeProtocolMethods } from "@lcode/shared";
import { commandAckSchema, V4_METHODS } from "@lcode/shared/lcode-protocol-v4";
import type { LCodeApp } from "../app/types.js";
import { LCodeProtocolAgentServer } from "./server.js";

test("only an empty CLI with no concurrent protocol work is eligible for release", async (t) => {
  const server = new LCodeProtocolAgentServer({
    createLCodeApp: () => {
      throw new Error("an idle-state request must not create an app");
    },
    putDraftAttachment: async () => ({ ref: "fixture-attachment" }),
  });
  t.after(() => server.shutdown());
  const idleNotices: unknown[] = [];
  server.setNotificationSink((message) => {
    if ("method" in message && message.method === "workspace/idle") idleNotices.push(message);
  });
  let id = 0;
  const probe = (params = {}) =>
    server.handleMessage({ id: ++id, method: lcodeProtocolMethods.workspaceReadIdleState, params });
  const initial = await probe();
  assert.ok(initial && "result" in initial);
  assert.deepEqual(initial.result, { idle: true });

  const context = server["context"];
  const release = await context.sessionResidentPool!.acquireOperation();
  try {
    const busy = await probe();
    assert.ok(busy && "result" in busy);
    assert.deepEqual(busy.result, { idle: false });
  } finally {
    release();
  }
  const invalid = await probe({ idle: true });
  assert.ok(invalid && "error" in invalid);

  const upload = {
    connectionId: "fixture-connection",
    uploadId: "fixture-upload",
    draftId: "draft",
  };
  const staged = await server.handleMessage({
    id: ++id,
    method: V4_METHODS.attachmentBegin,
    params: {
      ...upload,
      fileName: "fixture.png",
      mime: "image/png",
      totalBytes: 0,
      totalChunks: 0,
      checksum: `sha256:${"0".repeat(64)}`,
    },
  });
  assert.ok(staged && "result" in staged, JSON.stringify(staged));
  const attachmentBusy = await probe();
  assert.ok(attachmentBusy && "result" in attachmentBusy);
  assert.deepEqual(attachmentBusy.result, { idle: false });
  const aborted = await server.handleMessage({
    id: ++id,
    method: V4_METHODS.attachmentAbort,
    params: upload,
  });
  assert.ok(aborted && "result" in aborted, JSON.stringify(aborted));
  assert.deepEqual(idleNotices, [
    { method: "workspace/idle", params: {} },
    { method: "workspace/idle", params: {} },
  ]);
  const settled = await probe();
  assert.ok(settled && "result" in settled);
  assert.deepEqual(settled.result, { idle: true });
});

test("discarding an unused V4 prewarm draft makes its Agent eligible for release", async (t) => {
  const close = t.mock.fn(async () => {});
  const server = new LCodeProtocolAgentServer({
    createLCodeApp: async (options) =>
      ({
        sessionId: options?.sessionId,
        runtime: {
          subscribeEvents: () => () => {},
          beginShutdown: () => {},
          hasResidencyBlockingWork: () => false,
        },
        close,
      }) as unknown as LCodeApp,
  });
  t.after(() => server.shutdown());
  server["context"].requestClient = async (_method, _params, schema) =>
    schema.parse({ memoryEnabled: false, nativeSearchEnhancementsEnabled: true });
  let id = 0;
  const request = async (method: string, params: object) => {
    const reqId = ++id;
    const reply = await server.handleMessage({ id: reqId, method, params });
    server.takePostResponseMessages(reqId);
    assert.ok(reply && "result" in reply, JSON.stringify(reply));
    return reply.result;
  };
  const probe = () => request(lcodeProtocolMethods.workspaceReadIdleState, {});
  const client = { clientId: "desktop-fixture", issuedAt: Date.now() };
  const created = commandAckSchema.parse(
    await request(V4_METHODS.command, {
      ...client,
      commandId: "prewarm-create",
      sessionId: null,
      type: "createSession",
      payload: { workspaceId: process.cwd() },
    }),
  );
  assert.equal(created.status, "accepted", JSON.stringify(created));
  assert.ok(created.result?.type === "createSession");
  assert.deepEqual(await probe(), { idle: false });

  const discarded = commandAckSchema.parse(
    await request(V4_METHODS.command, {
      ...client,
      commandId: "prewarm-discard",
      sessionId: created.result.sessionId,
      type: "deleteSession",
      payload: {},
    }),
  );
  assert.equal(discarded.status, "accepted", JSON.stringify(discarded));
  assert.equal(close.mock.callCount(), 1);
  assert.deepEqual(await probe(), { idle: true });
});

test("connection close and unsubscribe auto-reclaim an orphaned V4 prewarm draft and idle persisted sessions", async (t) => {
  const close = t.mock.fn(async () => {});
  const server = new LCodeProtocolAgentServer({
    createLCodeApp: async (options) => {
      const sid = options?.sessionId ?? createSessionId();
      const runtime = new AgentRuntime(
        sid,
        {
          workingDirectory: process.cwd(),
          modelSelection: { providerId: "fixture", modelId: "fixture" },
          mode: "build",
          mcp: { enabled: false },
          memory: { enabled: false },
          titleGeneration: { enabled: false },
        },
        {
          eventStore: createInMemorySessionEventStore(),
          modelFactory: () => {
            throw new Error("No model should start");
          },
        },
      );
      return { sessionId: sid, runtime, close } as unknown as LCodeApp;
    },
  });
  t.after(() => server.shutdown());
  server["context"].requestClient = async (_method, _params, schema) =>
    schema.parse({ memoryEnabled: false, nativeSearchEnhancementsEnabled: true });
  const idleNotices: unknown[] = [];
  server.setNotificationSink((message) => {
    if ("method" in message && message.method === "workspace/idle") idleNotices.push(message);
  });
  let id = 0;
  const request = async (method: string, params: object) => {
    const reqId = ++id;
    const reply = await server.handleMessage({ id: reqId, method, params });
    server.takePostResponseMessages(reqId);
    assert.ok(reply && "result" in reply, JSON.stringify(reply));
    return reply.result;
  };
  const probe = () => request(lcodeProtocolMethods.workspaceReadIdleState, {});
  const client = { clientId: "desktop-fixture", issuedAt: Date.now() };
  const created = commandAckSchema.parse(
    await request(V4_METHODS.command, {
      ...client,
      commandId: "orphan-draft-create",
      sessionId: null,
      type: "createSession",
      payload: { workspaceId: process.cwd() },
    }),
  );
  assert.ok(created.result?.type === "createSession");
  const draftSessionId = created.result.sessionId;
  const sub = (await request(V4_METHODS.conversationSubscribe, {
    connectionId: "conn-reload-1",
    topic: `conversation/${draftSessionId}`,
    clientMode: "desktop-continuous",
  })) as { ack: { subscriptionId: string } };

  // Simulate Renderer Ctrl+R reload: connectionScope sends flow=closed then unsubscribes without deleteSession.
  await request(V4_METHODS.connectionFlow, { connectionId: "conn-reload-1", state: "closed" });
  await request(V4_METHODS.conversationUnsubscribe, {
    connectionId: "conn-reload-1",
    topic: `conversation/${draftSessionId}`,
    subscriptionId: sub.ack.subscriptionId,
  });
  await server["context"].sessionResidentPool!.waitForDeactivation(draftSessionId);
  assert.equal(close.mock.callCount(), 1);
  assert.deepEqual(await probe(), { idle: true });

  // Also verify an unsubscribed persisted ("immediate") session deactivates immediately upon workspace/readIdleState probe.
  const second = commandAckSchema.parse(
    await request(V4_METHODS.command, {
      ...client,
      commandId: "persisted-create",
      sessionId: null,
      type: "createSession",
      payload: { workspaceId: process.cwd() },
    }),
  );
  assert.ok(second.result?.type === "createSession");
  const persistedId = second.result.sessionId;
  server["context"].sessions.get(persistedId)!.persistence = "immediate";
  const firstProbe = (await probe()) as { idle: boolean };
  if (!firstProbe.idle) {
    await server["context"].sessionResidentPool!.waitForDeactivation(persistedId);
    assert.ok(idleNotices.length >= 1);
  }
  assert.equal(close.mock.callCount(), 2);
  assert.deepEqual(await probe(), { idle: true });
});
