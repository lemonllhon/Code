import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { AgentRuntime } from "@lcode/core";
import { createNodeFileSystemAdapter } from "@lcode/adapters";
import { createSqliteSessionStore } from "@lcode/adapters/storage";
import {
  createInMemorySessionEventStore,
  createRootTraceContext,
  createSessionId,
  type ProjectId,
} from "@lcode/contracts";
import { commandAckSchema } from "@lcode/shared/lcode-protocol-v4";
import { createDynamicWorkflowRunService } from "../app/dynamic-workflow-run-service.js";
import { createSessionFacade } from "../app/session-facade.js";
import { createAppWorkflowRunFacade } from "../app/app-workflow-run-facade.js";
import type { LCodeApp } from "../app/types.js";
import { LCodeProtocolAgentServer } from "./server.js";
import { activateSessionForResume } from "./server-operations.js";
import type { LCodeProtocolAgentServerContext } from "./server-types.js";

for (const clientMode of ["desktop-continuous", "web-remote-replayable"] as const) {
  test(
    `${clientMode}: real Protocol cold owner routing, duplicate admission and unavailable ACK`,
    { timeout: 30_000 },
    async (t) => {
      const directory = await mkdtemp(join(tmpdir(), "lcode-owner-protocol-"));
      const store = createSqliteSessionStore({ dbPath: join(directory, "fixture.sqlite") });
      const originalId = createSessionId();
      const callerId = createSessionId();
      const unavailableId = createSessionId();
      const unknownId = createSessionId();
      for (const id of [originalId, callerId, unavailableId, unknownId])
        await store.createSession({
          id,
          projectID: "fixture-project" as ProjectId,
          slug: id,
          directory,
          title: "Fixture",
          version: "fixture",
        });
      const previous = await store.acquireWorkflowExecutionOwner({
        parentSessionId: originalId,
        workspaceKey: directory,
      });
      previous.journal.createRun({
        runId: "recover-original",
        parentSessionId: originalId,
        cwd: directory,
        status: "stopped",
        stopReason: "interrupted",
        caps: { maxConcurrency: 1 },
        spentTokens: 0,
        scriptText: 'return await files.read("held.txt");',
      });
      previous.release();
      const unavailable = await store.acquireWorkflowExecutionOwner({
        parentSessionId: unavailableId,
        workspaceKey: directory,
      });
      unavailable.journal.createRun({
        runId: "unavailable-run",
        parentSessionId: unavailableId,
        cwd: directory,
        status: "stopped",
        stopReason: "interrupted",
        caps: { maxConcurrency: 1 },
        spentTokens: 0,
        scriptText: 'return "must not run";',
      });
      // 旧库的运行记录没有 owner，无法证明原执行已退场。
      store.workflowJournalStore().createRun({
        runId: "legacy-run",
        parentSessionId: unknownId,
        cwd: directory,
        status: "running",
        caps: { maxConcurrency: 1 },
        spentTokens: 0,
        scriptText: 'return "must not run";',
      });
      store.workflowJournalStore().appendEvent("legacy-run", {
        type: "log",
        message: "Persisted workflow log",
      });
      await store.saveMessage({
        id: "legacy-message",
        sessionID: unknownId,
        role: "user",
        time: { created: 1 },
      } as Parameters<typeof store.saveMessage>[0]);
      await store.savePart({
        id: "legacy-part",
        messageID: "legacy-message",
        sessionID: unknownId,
        type: "text",
        text: "Persisted transcript",
      } as Parameters<typeof store.savePart>[0]);
      await writeFile(join(directory, "held.txt"), "original owner completed");
      const logger = { child: () => logger, debug() {}, info() {}, warn() {}, error() {} };
      const created = new Map<string, number>();
      const attempted = new Map<string, number>();
      const ports = new Map<string, ReturnType<typeof createDynamicWorkflowRunService>>();
      let release!: () => void;
      let entered!: () => void;
      const waiting = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let reads = 0;
      const server = new LCodeProtocolAgentServer({
        sessionStore: store,
        cwd: directory,
        createLCodeApp: async (options) => {
          const sessionId = options!.sessionId!;
          attempted.set(sessionId, (attempted.get(sessionId) ?? 0) + 1);
          const lease = await store.acquireWorkflowExecutionOwner({
            parentSessionId: sessionId,
            workspaceKey: directory,
          });
          created.set(sessionId, (created.get(sessionId) ?? 0) + 1);
          let runtime!: AgentRuntime;
          const fileSystem = createNodeFileSystemAdapter();
          const read = fileSystem.readTextFile.bind(fileSystem);
          t.mock.method(
            fileSystem,
            "readTextFile",
            async (input: Parameters<typeof fileSystem.readTextFile>[0]) => {
              reads++;
              entered();
              await gate;
              return read(input);
            },
          );
          const port = createDynamicWorkflowRunService({
            journal: lease.journal,
            executionOwner: lease,
            parentSessionId: sessionId,
            withWorkflowRunOwner: options!.withWorkflowRunOwner,
            fileSystemPort: fileSystem,
            executionPort: {} as never,
            createActorRuntime: () => {
              throw new Error("No model actor should start");
            },
            registerResidencyBlockingWork: (work) =>
              runtime.retainSessionStoreDependentCloseWork(work),
          });
          ports.set(sessionId, port);
          runtime = new AgentRuntime(
            sessionId,
            {
              workingDirectory: directory,
              workspacePath: directory,
              mode: "yolo",
              mcp: { enabled: false },
              memory: { enabled: false },
              titleGeneration: { enabled: false },
            },
            {
              sessionStore: store,
              eventStore: options?.eventStore ?? createInMemorySessionEventStore(),
              dynamicWorkflowRunPort: port,
              modelFactory: () => {
                throw new Error("No model should start");
              },
            },
          );
          const session = createSessionFacade({
            runtime,
            sessionId,
            sessionStore: store,
            logger,
            configResult: { config: { ui: { locale: "en-US", theme: "system" } } } as never,
            configuredMcpServers: {},
            executionPort: {} as never,
            ownsSessionStore: false,
            ownsExecutionPort: false,
            ownsMcpPort: false,
            closeDynamicWorkflowRuns: (
              context: import("@lcode/contracts").ProtocolShutdownContext | undefined,
            ) => port.close(context),
          } as unknown as Parameters<typeof createSessionFacade>[0]);
          return {
            ...session,
            runtime,
            sessionId,
            resume: async () => ({}),
            listModels: () => [],
            getDynamicWorkflowRunPort: () => port,
            ...createAppWorkflowRunFacade({
              dynamicWorkflowRunPort: port,
              getRuntime: () => runtime,
              prepareUserExecutionBoundary: async () => {},
              traceContext: createRootTraceContext({ sessionId }),
            }),
          } as unknown as LCodeApp;
        },
      });
      t.after(async () => {
        release();
        await server.shutdown();
        unavailable.release();
        store.close();
        await rm(directory, { recursive: true, force: true, maxRetries: 5 });
      });
      const context = (server as unknown as { context: LCodeProtocolAgentServerContext }).context;
      context.requestClient = async (_method, _params, schema) =>
        schema.parse({ memoryEnabled: false, nativeSearchEnhancementsEnabled: true });
      await activateSessionForResume(context, { sessionId: callerId });
      const gateway = context.v4Gateway!;
      const notify = t.mock.method(context, "notify", () => {});
      const legacyRuns = await gateway.workflowRuns({ sessionId: unknownId });
      assert.deepEqual(
        legacyRuns.runs.map(({ runId, status }) => [runId, status]),
        [["legacy-run", "running"]],
      );
      const events = await gateway.workflowRunEvents({ sessionId: unknownId, runId: "legacy-run" });
      assert.match(JSON.stringify(events.events), /Persisted workflow log/);
      const otherEvents = await gateway.workflowRunEvents({
        sessionId: originalId,
        runId: "legacy-run",
      });
      assert.deepEqual(otherEvents.events, []);
      const history = await gateway.rowsRange({ sessionId: unknownId, clientMode, limit: 10 });
      assert.match(JSON.stringify(history.rows), /Persisted transcript/);
      const writeWithoutRuntime = await gateway.handleCommand({
        commandId: "cold-feedback",
        clientId: "fixture-client",
        sessionId: unknownId,
        type: "setAssistantFeedback",
        payload: { target: { rowId: 1, entityId: "cold-row" }, feedback: "like" },
        baseLogEpoch: history.atLogEpoch,
        baseRevision: 0,
        issuedAt: Date.now(),
      });
      assert.equal(writeWithoutRuntime.reasonCode, "proto.sessionNotFound");
      assert.equal(attempted.has(unknownId), false, "query must not attempt owner acquisition");
      const coldSend = {
        commandId: "cold-send-blocked",
        clientId: "fixture-client",
        sessionId: unknownId,
        type: "sendText",
        payload: { text: "Continue" },
        issuedAt: Date.now(),
      };
      const foreign = await gateway.handleCommand({
        ...coldSend,
        activationWorkspace: {
          workspacePath: join(directory, "other"),
          workspaceKey: join(directory, "other"),
        },
      });
      assert.equal(foreign.reasonCode, "fault.history.workspaceMismatch");
      assert.equal(attempted.has(unknownId), false);
      const blockedSend = await gateway.handleCommand({
        ...coldSend,
        activationWorkspace: { workspacePath: directory, workspaceKey: directory },
      });
      assert.equal(blockedSend.reasonCode, "guard.workflowOwnerUnavailable");
      assert.equal(created.has(unknownId), false);
      const unknown = await gateway.subscribe({
        topic: `conversation/${unknownId}`,
        connectionId: "legacy-reader",
        clientMode,
      });
      assert.equal(unknown.initialFrame?.payload.kind, "snapshot");
      assert.equal(unknown.initialFrame.payload.snapshot.workflowOwnerUnavailable, "owner_unknown");
      assert.match(JSON.stringify(unknown.initialFrame), /Persisted transcript/);
      assert.equal(created.has(unknownId), false);
      assert.equal(store.workflowJournalStore().getRun("legacy-run")?.status, "running");
      await assert.rejects(
        gateway.subscribe({
          topic: `conversation/${unknownId}`,
          connectionId: "other-workspace",
          clientMode,
          workspace: {
            workspacePath: join(directory, "other"),
            workspaceKey: join(directory, "other"),
          },
        }),
        /workspaceMismatch/,
      );
      const subscription = await gateway.subscribe({
        topic: `conversation/${callerId}`,
        connectionId: "fixture-connection",
        clientMode,
      });
      const envelope = {
        commandId: "recover-command",
        clientId: "fixture-client",
        sessionId: callerId,
        type: "resumeWorkflowRun",
        payload: { workId: "recover-original" },
        issuedAt: Date.now(),
      };
      const accepted = commandAckSchema.parse(await gateway.handleCommand(envelope));
      assert.equal(accepted.status, "accepted", JSON.stringify(accepted));
      await waiting;
      assert.equal(created.get(originalId), 1);
      assert.equal(ports.get(originalId)!.countLiveRuns(), 1);
      assert.equal(ports.get(callerId)!.countLiveRuns(), 0);
      const duplicate = await gateway.handleCommand(envelope);
      assert.equal(duplicate.status, "duplicate");
      assert.deepEqual({ ...duplicate, status: "accepted" }, accepted);
      assert.equal(reads, 1);
      gateway.setConnectionFlowState({ connectionId: "fixture-connection", state: "closed" });
      gateway.unsubscribe({
        topic: `conversation/${callerId}`,
        subscriptionId: subscription.ack.subscriptionId,
        connectionId: "fixture-connection",
      });
      assert.equal(
        ports.get(originalId)!.countLiveRuns(),
        1,
        "detaching cannot cancel the original execution",
      );
      const reattached = await gateway.subscribe({
        topic: `conversation/${callerId}`,
        connectionId: "replacement-connection",
        clientMode,
      });
      assert.equal(reattached.ack.openTiming?.sessionRuntimeState, "warm");
      assert.equal(created.get(originalId), 1, "reconnect must not create another workflow owner");
      assert.equal(reads, 1, "reconnect must not replay the accepted operation");
      const refused = commandAckSchema.parse(
        await gateway.handleCommand({
          ...envelope,
          commandId: "unavailable-command",
          payload: { workId: "unavailable-run" },
        }),
      );
      assert.equal(refused.status, "failed");
      assert.equal(
        refused.reasonCode,
        "fault.command.workflowRunResumeRejected.owner_unavailable",
        JSON.stringify(refused),
      );
      assert.equal(created.has(unavailableId), false);
      unavailable.assertOwned();
      const observed = await gateway.subscribe({
        topic: `conversation/${unavailableId}`,
        connectionId: "observed",
        clientMode,
      });
      assert.equal(observed.initialFrame?.payload.kind, "snapshot");
      const blocked = observed.initialFrame.payload.snapshot;
      assert.equal(blocked.workflowOwnerUnavailable, "owner_active");
      assert.ok(observed.commit());
      const retryEnvelope = {
        ...envelope,
        sessionId: unavailableId,
        commandId: "blocked-command",
        payload: { workId: "unavailable-run" },
      };
      const blockedAck = commandAckSchema.parse(await gateway.handleCommand(retryEnvelope));
      assert.equal(blockedAck.status, "rejected");
      assert.equal(blockedAck.reasonCode, "guard.workflowOwnerUnavailable");
      unavailable.assertOwned();
      const failedAttempts = attempted.get(unavailableId);
      unavailable.release();
      const passiveReconnect = await gateway.subscribe({
        topic: `conversation/${unavailableId}`,
        connectionId: "passive-reconnect",
        clientMode,
      });
      assert.equal(passiveReconnect.initialFrame?.payload.kind, "snapshot");
      assert.equal(
        passiveReconnect.initialFrame.payload.snapshot.workflowOwnerUnavailable,
        "owner_active",
      );
      assert.equal(attempted.get(unavailableId), failedAttempts);
      const restored = await gateway.subscribe({
        topic: `conversation/${unavailableId}`,
        connectionId: "retry",
        clientMode,
        base: { logEpoch: blocked.logEpoch, seq: blocked.seq },
        retryWorkflowExecution: true,
      });
      assert.equal(restored.initialFrame?.payload.kind, "snapshot");
      assert.equal(restored.initialFrame.payload.snapshot.workflowOwnerUnavailable, undefined);
      assert.notEqual(restored.initialFrame.payload.snapshot.logEpoch, blocked.logEpoch);
      const delivered = notify.mock.calls.map((call) => JSON.stringify(call.arguments[0]));
      assert.ok(
        delivered.some(
          (wire) =>
            wire.includes(observed.ack.subscriptionId) &&
            wire.includes(restored.initialFrame!.payload.kind) &&
            wire.includes(restored.ack.logEpoch),
        ),
        "the existing observer receives the restored snapshot",
      );
      assert.equal(created.get(unavailableId), 1);
      assert.equal((await gateway.handleCommand(retryEnvelope)).status, "accepted");
      assert.equal((await gateway.handleCommand(retryEnvelope)).status, "duplicate");
      release();
      assert.equal(
        (await ports.get(callerId)!.waitForTask("recover-original"))?.runStatus,
        "completed",
      );
      assert.equal(
        store.workflowJournalStore().getRun("recover-original")?.parentSessionId,
        originalId,
      );
      assert.equal(created.get(originalId), 1);
    },
  );
}
