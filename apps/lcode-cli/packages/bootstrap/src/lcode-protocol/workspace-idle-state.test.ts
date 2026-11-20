import assert from "node:assert/strict";
import test from "node:test";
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
    const reply = await server.handleMessage({ id: ++id, method, params });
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
