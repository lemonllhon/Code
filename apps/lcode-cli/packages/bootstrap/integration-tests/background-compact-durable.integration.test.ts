import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, rm, realpath, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { createSqliteSessionStore } from "@lcode/adapters";
import type { AgentRuntime } from "@lcode/core";
import {
  createMessageId,
  createPartId,
  CompactPhase,
  CompactReason,
  SessionEventType,
  type SessionStorePort,
} from "@lcode/contracts";
import { createMockRuntime } from "../../core/src/runtime/methods/lint-runtime-fixture.js";
import {
  scheduleBackgroundCompact,
  restoreReadyBackgroundCompact,
  activateBackgroundCompact,
} from "../../core/src/runtime/methods/compact-background.js";
import { BACKGROUND_COMPACT_ENTRY } from "../../core/src/runtime/methods/compact-background-store.js";
import {
  scheduleIdleBackgroundCompact,
  cancelIdleBackgroundCompact,
} from "../../core/src/runtime/methods/compact-background-idle.js";
import { backgroundIdentity } from "../../core/src/runtime/methods/compact-background-context.js";
import { beginForegroundExecution } from "../../core/src/runtime/methods/runtime-foreground-execution.js";
import type { AutoCompactLoopContext } from "../../core/src/runtime/methods/turn-loop-state.js";
import { cleanupWorkspaceSessions } from "../src/lcode-protocol/workspace-session-cleanup.js";
import { SessionResidentPool } from "../src/lcode-protocol/session-resident-pool.js";
import { createSessionResidentPoolHost } from "../src/lcode-protocol/session-residency.js";
import type { LCodeProtocolAgentServerContext } from "../src/lcode-protocol/server-types.js";
import { readAppResidencySnapshot } from "../src/app/app-residency.js";
import { createBackgroundCompactFixture } from "./background-compact-fixture.js";

test("durable candidate survives SQLite reopen, preserves appended input and never asks for a second summary", async (t) => {
  const base = await realpath(tmpdir());
  const root = await mkdtemp(join(base, "lcode-bg-durable-"));
  let store = createSqliteSessionStore({ dbPath: join(root, "session.db") });
  t.after(async () => {
    store.close();
    assert.ok(root.startsWith(base + sep));
    await rm(root, { recursive: true, force: true });
  });
  const { runtime, model, sessionId } = await createBackgroundCompactFixture(store);
  await scheduleBackgroundCompact(runtime, model, runtime.rootTraceContext);
  assert.ok(runtime.backgroundCompact, "background budget must select this fixture");
  assert.equal(runtime.backgroundCompact.state, "ready", "fixture summary must finish");
  const entries = await store.sessionEntries!({
    sessionID: sessionId,
    type: BACKGROUND_COMPACT_ENTRY,
  });
  assert.equal(entries.length, 1);
  assert.ok(JSON.stringify(entries[0]!.data).length < 20_000);
  const usage = (entries[0]!.data as { result: { usage: unknown } }).result.usage;
  assert.deepEqual(usage, {
    inputTokens: 100,
    outputTokens: 2,
    cacheReadTokens: 0,
    cacheReadTokensReported: true,
    cacheWriteTokensReported: false,
    serverToolUse: { webSearchRequests: 1 },
  });
  assert.equal((await store.messages({ sessionID: sessionId })).length, 16);
  store.close();
  store = createSqliteSessionStore({ dbPath: join(root, "session.db") });
  const cold = createMockRuntime({ compact: { enabled: true } }, undefined, sessionId, {
    sessionStore: store,
  });
  Object.assign(cold.model.properties, { contextWindow: 1_000_000 });
  cold.runtime.workspaceRoot = process.cwd();
  cold.runtime.persistCompactTimeline = async () => {};
  cold.model.generateText = async () => {
    throw new Error("unexpected second summary");
  };
  cold.model.streamText = async function* () {
    yield* [];
    throw new Error("unexpected second summary");
  };
  await cold.runtime.resumeFromStore();
  cancelIdleBackgroundCompact(cold.runtime);
  assert.equal(
    cold.runtime.backgroundCompact?.state,
    "ready",
    "real resume must restore before returning",
  );
  const restoredIdentity = backgroundIdentity(
    cold.runtime,
    cold.model,
    cold.runtime.messageHistory.borrowReadOnlyRuntimeEntries(),
  );
  const ready = cold.runtime.backgroundCompact!.take(restoredIdentity)!;
  ready.value.context.compactTimeline.startedAt = 1;
  cold.runtime.backgroundCompact!.restore(
    backgroundIdentity(cold.runtime, cold.model, ready.value.context.activeEntries),
    ready.value,
  );
  cold.runtime.messageHistory.addUser("new appended input");
  const id = createMessageId();
  await store.saveMessage({
    id,
    role: "user",
    agent: "fixture",
    sessionID: sessionId,
    time: { created: Date.now() + 100 },
  });
  await store.savePart({
    id: createPartId(),
    type: "text",
    messageID: id,
    sessionID: sessionId,
    text: "new appended input",
  });
  const activationStartedAt = Date.now();
  const state = {
    branchGeneration: cold.runtime.branchGeneration,
    entries: cold.runtime.messageHistory.borrowReadOnlyRuntimeEntries(),
    outputTokenContinuationCount: 0,
  };
  assert.equal(
    await activateBackgroundCompact(
      cold.runtime,
      {
        model: cold.model,
        turnRequestState: state,
        modelStepIndex: 0,
        phase: CompactPhase.PreRequest,
        compactReason: CompactReason.ContextLimit,
        rapidRefill: { shouldBlock: false },
      } as AutoCompactLoopContext,
      cold.runtime.rootTraceContext,
      [],
    ),
    true,
  );
  assert.ok(
    state.entries.some((entry) => JSON.stringify(entry).includes("new appended input")),
    "appended user input must remain after activation",
  );
  const timeline = cold.storedEvents.find(
    (event) => event.type === SessionEventType.CompactStarted,
  );
  assert.ok(timeline, "activation publishes the foreground compact event");
  assert.ok(
    (timeline.payload as { startedAt: number }).startedAt >= activationStartedAt,
    "idle time must not become foreground compact time",
  );
  assert.equal(
    await restoreReadyBackgroundCompact(cold.runtime, cold.model, cold.runtime.rootTraceContext),
    false,
  );
});

test("idle preparation is asynchronous, small sessions do not invoke a model and foreground cancels it", async () => {
  let requests = 0;
  const { runtime, model } = createMockRuntime(
    { compact: { enabled: true } },
    undefined,
    undefined,
    { sessionStore: {} as SessionStorePort },
  );
  model.streamText = async function* () {
    requests++;
    yield* [];
    throw new Error("must not call for small history");
  };
  scheduleIdleBackgroundCompact(runtime, runtime.rootTraceContext, model);
  assert.equal(requests, 0);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(requests, 0);
  scheduleIdleBackgroundCompact(runtime, runtime.rootTraceContext, model);
  cancelIdleBackgroundCompact(runtime);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(runtime.backgroundCompactIdle, undefined);
  assert.equal(requests, 0);
});

test(
  "cold resume returns before an unfinished idle summary and foreground interrupts preparation",
  { timeout: 5_000 },
  async (t) => {
    const base = await realpath(tmpdir());
    const root = await mkdtemp(join(base, "lcode-bg-cold-idle-"));
    const store = createSqliteSessionStore({ dbPath: join(root, "session.db") });
    const { runtime, model } = await createBackgroundCompactFixture(store);
    t.after(async () => {
      cancelIdleBackgroundCompact(runtime);
      runtime.backgroundCompact?.dispose();
      await Promise.all(runtime.pendingSessionStoreDependentCloseWork);
      store.close();
      assert.ok(root.startsWith(base + sep));
      await rm(root, { recursive: true, force: true });
    });
    let started!: () => void;
    let calls = 0;
    const reached = new Promise<void>((resolve) => {
      started = resolve;
    });
    model.streamText = async function* (request) {
      calls++;
      started();
      yield* [];
      await new Promise<void>((resolve) => {
        if (request.abortSignal?.aborted) resolve();
        else request.abortSignal?.addEventListener("abort", () => resolve(), { once: true });
      });
      throw new DOMException("cancelled", "AbortError");
    };
    await runtime.resumeFromStore();
    assert.equal(calls, 0, "resume must not synchronously call the summary model");
    await reached;
    assert.equal(runtime.backgroundCompact?.state, "pending");
    beginForegroundExecution.call(runtime, { id: "fixture-command", type: "turn" } as never);
    await Promise.all(runtime.pendingSessionStoreDependentCloseWork);
    assert.equal(runtime.backgroundCompact?.state, "idle");
    assert.equal(runtime.backgroundCompactIdle, undefined);
    assert.equal(calls, 1);
  },
);

test(
  "project deletion drains cold-resume background compact in a Unicode workspace",
  { timeout: 10_000 },
  async (t) => {
    const base = await realpath(tmpdir());
    const root = await mkdtemp(join(base, "lcode-bg-delete-"));
    const workspacePath = join(root, "项目目录");
    const store = createSqliteSessionStore({ dbPath: join(root, "session.db") });
    await mkdir(workspacePath);
    const { runtime, model, sessionId } = await createBackgroundCompactFixture(
      store,
      undefined,
      workspacePath,
    );
    const runtimeCloser = runtime as unknown as Pick<
      AgentRuntime,
      "beginShutdown" | "drainSessionStoreDependentCloseWork"
    >;
    const close = async () => {
      runtimeCloser.beginShutdown();
      await runtimeCloser.drainSessionStoreDependentCloseWork();
    };
    const finish = Promise.withResolvers<void>();
    t.after(async () => {
      finish.resolve();
      await close();
      store.close();
      assert.ok(root.startsWith(base + sep));
      await rm(root, { recursive: true, force: true });
    });
    const started = Promise.withResolvers<void>();
    const cancelled = Promise.withResolvers<void>();
    model.streamText = async function* (request) {
      started.resolve();
      yield* [];
      await new Promise<void>((resolve) => {
        if (request.abortSignal?.aborted) resolve();
        else request.abortSignal?.addEventListener("abort", () => resolve(), { once: true });
      });
      cancelled.resolve();
      await finish.promise;
      throw new DOMException("cancelled", "AbortError");
    };
    await runtime.resumeFromStore();
    await started.promise;
    assert.equal(runtime.hasResidencyBlockingWork(), true);

    const context = {
      sessions: new Map([
        [
          sessionId,
          {
            app: {
              runtime,
              readResidencySnapshot: (options: Parameters<typeof readAppResidencySnapshot>[2]) =>
                readAppResidencySnapshot(runtime, undefined, options),
              close,
            },
            eventStore: { deleteSession: async () => {} },
          },
        ],
      ]),
      deps: { sessionStore: store, deleteSessionDiagnostics: async () => {} },
      v4Interactions: { hasPendingForSession: () => false },
    } as unknown as LCodeProtocolAgentServerContext;
    context.sessionResidentPool = new SessionResidentPool(createSessionResidentPoolHost(context));
    const params = { workspacePath, sessionIds: [sessionId] };
    const required = Promise.withResolvers<void>();
    const retained = runtime.trackResidencyBlockingWork(required.promise);
    try {
      await assert.rejects(cleanupWorkspaceSessions(context, params), /session is running/);
      assert.equal(runtime.backgroundCompact?.state, "pending");
    } finally {
      required.resolve();
      await retained;
    }
    assert.equal(runtime.hasResidencyBlockingWork({ allowBackgroundCompactShutdown: true }), false);
    const deletion = cleanupWorkspaceSessions(context, params);
    try {
      await Promise.race([cancelled.promise, deletion]);
      assert.equal((await store.messages({ sessionID: sessionId })).length, 16);
    } finally {
      finish.resolve();
    }
    assert.deepEqual(await deletion, { sessionIds: [sessionId] });
    assert.equal((await store.messages({ sessionID: sessionId })).length, 0);
    assert.equal((await stat(workspacePath)).isDirectory(), true);
  },
);

test("durable candidates reject corruption, expiry and identity changes without changing history", async (t) => {
  const base = await realpath(tmpdir());
  const root = await mkdtemp(join(base, "lcode-bg-validation-"));
  const store = createSqliteSessionStore({ dbPath: join(root, "session.db") });
  t.after(async () => {
    store.close();
    assert.ok(root.startsWith(base + sep));
    await rm(root, { recursive: true, force: true });
  });
  const { runtime, model, sessionId } = await createBackgroundCompactFixture(store);
  await scheduleBackgroundCompact(runtime, model, runtime.rootTraceContext);
  const original = (
    await store.sessionEntries!({ sessionID: sessionId, type: BACKGROUND_COMPACT_ENTRY })
  )[0]!;
  const before = runtime.messageHistory.borrowReadOnlyRuntimeEntries();
  const mutations = [
    { version: 2 },
    { prefixDigest: "a".repeat(64) },
    { scope: "b".repeat(64) },
    { branch: 999 },
    { model: "other-model" },
    { createdAt: Date.now() - 25 * 60 * 60_000 },
    { result: { text: "invalid", finishReason: "length", usage: {} } },
  ];
  for (const mutation of mutations) {
    runtime.backgroundCompact?.dispose();
    await store.saveSessionEntry!({
      ...original,
      touchSession: false,
      data: { ...(original.data as object), ...mutation },
    });
    assert.equal(
      await restoreReadyBackgroundCompact(runtime, model, runtime.rootTraceContext),
      false,
    );
    assert.deepEqual(
      await store.sessionEntries!({ sessionID: sessionId, type: BACKGROUND_COMPACT_ENTRY }),
      [],
    );
    assert.equal(runtime.messageHistory.borrowReadOnlyRuntimeEntries(), before);
  }
  await store.saveSessionEntry!({ ...original, touchSession: false });
  assert.equal(await restoreReadyBackgroundCompact(runtime, model, runtime.rootTraceContext), true);
  const restored = runtime.backgroundCompact!.take(backgroundIdentity(runtime, model, before));
  assert.equal(restored?.value.summary.result.usage.cacheWriteTokensReported, false);
});

test("save failure retains the paid in-memory candidate; cancellation during save never commits history", async (t) => {
  const base = await realpath(tmpdir());
  const root = await mkdtemp(join(base, "lcode-bg-race-"));
  const store = createSqliteSessionStore({ dbPath: join(root, "session.db") });
  t.after(async () => {
    store.close();
    assert.ok(root.startsWith(base + sep));
    await rm(root, { recursive: true, force: true });
  });
  const first = await createBackgroundCompactFixture(store);
  const save = store.saveSessionEntry!.bind(store);
  store.saveSessionEntry = async () => {
    throw new Error("fixture disk failure");
  };
  const before = first.runtime.messageHistory.borrowReadOnlyRuntimeEntries();
  await scheduleBackgroundCompact(first.runtime, first.model, first.runtime.rootTraceContext);
  assert.equal(first.runtime.backgroundCompact?.state, "ready");
  assert.equal(first.runtime.messageHistory.borrowReadOnlyRuntimeEntries(), before);
  const second = await createBackgroundCompactFixture(store);
  let signalSaved!: () => void;
  let release!: () => void;
  const reached = new Promise<void>((resolve) => {
    signalSaved = resolve;
  });
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  store.saveSessionEntry = async (entry) => {
    signalSaved();
    await blocked;
    return save(entry);
  };
  const originalHistory = second.runtime.messageHistory.borrowReadOnlyRuntimeEntries();
  const work = scheduleBackgroundCompact(
    second.runtime,
    second.model,
    second.runtime.rootTraceContext,
  );
  await reached;
  second.runtime.backgroundCompact!.cancelPending();
  second.runtime.branchGeneration++;
  release();
  await work;
  assert.equal(second.runtime.backgroundCompact?.state, "idle");
  assert.equal(second.runtime.messageHistory.borrowReadOnlyRuntimeEntries(), originalHistory);
  assert.equal(
    await restoreReadyBackgroundCompact(
      second.runtime,
      second.model,
      second.runtime.rootTraceContext,
    ),
    false,
  );
});
