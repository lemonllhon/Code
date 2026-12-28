import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { CancellationToken, Event } from "@lcode/rpc";
import {
  buildRemoteWorkspaceIdentity,
  COMPOSER_PREDICTION_QUERY_SOURCE,
  lcodeProtocolMethods,
  lcodeProtocolNotifications,
} from "@lcode/shared";
import { V4_METHODS } from "@lcode/shared/lcode-protocol-v4";
import { runtimeMemoryBudget, RuntimeMemoryBudgetError } from "@lcode/shared/node";
import {
  createAccountProviderConfigSnapshot,
  ProviderConfigMap,
  createRegistryModelConfig,
  ModelConfig,
  parseProviderConfig,
  serializeRegistryModelConfig,
  type ModelSelectionView,
} from "@lcode/provider";
import { getConversationWorkspaceDir, setDataBaseDir } from "#src/foundation/paths.js";
import { createLCodeAgentService } from "./lcodeAgentService.js";
import { LCodeAgentProcessManager } from "./lcodeAgentProcessManager.js";
import { LCodeProtocolClient, LCodeProtocolRequestTimeoutError } from "./lcodeProtocolClient.js";
import { createLCodeAgentConnectionScope } from "./lcodeAgentConnectionScope.js";
import { getLocalLspConnections } from "./lspConnections.js";

function readyView(): ModelSelectionView {
  const model = createRegistryModelConfig(
    ModelConfig.fromData({
      enabled: true,
      properties: {
        contextWindow: 1000,
        requiresMfjsToolSchema: false,
        supportsToolCall: true,
        supportsJsonSchemaOutput: false,
        supportsNativeWebSearch: false,
        supportsMidConversationSystem: true,
        inputFormat: {
          supportsText: true,
          supportsImage: false,
          supportsVideo: false,
          supportsAudio: false,
          supportsPdf: false,
        },
        outputFormat: { supportsText: true },
      },
      optionSpecs: {
        reasoningLevel: { values: ["none"], map: "{}" },
        maxOutputTokens: { max: 20, map: "{}" },
      },
    }),
  );
  assert.ok(model.ok, JSON.stringify(model));
  return {
    revision: 1,
    providers: [
      {
        providerId: "fixture",
        config: parseProviderConfig({
          group: "standard-personal",
          access: { type: "api-key", apiKeys: [{ id: "key", apiKey: "synthetic" }] },
        }).toJSON(),
        models: [{ modelId: "model", config: serializeRegistryModelConfig(model.config) }],
      },
    ],
  };
}

test("prediction protocol timeout cancels its operation once without recycling the Agent", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-prediction-timeout-"));
  setDataBaseDir(root);
  const started = Promise.withResolvers<void>();
  const controller = new AbortController();
  let operationId: string | undefined;
  const cancelled: string[] = [];
  let unhealthy = 0;
  const client = new LCodeProtocolClient({
    kind: "memory",
    onMessage: Event.None,
    onClose: Event.None,
    send: async (message) => {
      if (!("method" in message)) return;
      const params = message.params as { operationId: string };
      if (message.method === lcodeProtocolMethods.workspaceGenerateText) {
        operationId = params.operationId;
        started.resolve();
      } else if (message.method === lcodeProtocolMethods.workspaceCancelGenerateText) {
        cancelled.push(params.operationId);
      }
    },
    dispose() {},
  });
  client.onRequestTimeout(() => unhealthy++);
  t.mock.method(LCodeAgentProcessManager.prototype, "getClient", async () => client);
  const service = createLCodeAgentService({
    modelSelectionReadinessSource: { getView: async () => readyView() },
  });
  t.after(async () => {
    t.mock.timers.reset();
    client.dispose();
    await service.disposeAllAndWait();
    setDataBaseDir(null);
    await rm(root, { recursive: true, force: true });
  });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pending = service.generateWorkspaceText(
    {
      workspacePath: root,
      querySource: COMPOSER_PREDICTION_QUERY_SOURCE,
      selection: { providerId: "fixture", modelId: "model" },
      composerPrediction: { sessionId: "sess_fixture", boundaryMessageId: "msg_fixture" },
      requestTimeoutMs: 35_000,
    },
    CancellationToken.fromAbortSignal(controller.signal),
  );
  await Promise.race([started.promise, pending]);
  assert.ok(operationId);
  const rejected = assert.rejects(pending, LCodeProtocolRequestTimeoutError);
  t.mock.timers.tick(35_000);
  await rejected;
  controller.abort();
  assert.deepEqual(cancelled, [operationId]);
  t.mock.timers.tick(5_000);
  assert.equal(unhealthy, 0);
  assert.equal(client.pendingOperationRequestCount, 0);
});

for (const clientMode of ["desktop-continuous", "web-remote-replayable"] as const) {
  for (const failure of ["before", "before-create", "after", "release", "twice"] as const) {
    test(`${clientMode} cold send when Agent closes: ${failure}`, { timeout: 20000 }, async (t) => {
      const root = await mkdtemp(join(tmpdir(), "lcode-cold-send-"));
      setDataBaseDir(root);
      t.mock.method(runtimeMemoryBudget, "acquire", async () => ({ heapMb: 256, release() {} }));
      const account = createAccountProviderConfigSnapshot("fixture", ProviderConfigMap.empty());
      const read = Promise.withResolvers<void>();
      const resume = Promise.withResolvers<void>();
      const target = {
        workspacePath: root,
        workspaceIdentity: buildRemoteWorkspaceIdentity("/fixture", {
          kind: "ssh",
          host: "example.invalid",
          username: "fixture",
        }),
        remoteSessionId: "fixture-remote",
      };
      let launches = 0;
      const service = createLCodeAgentService({
        modelSelectionReadinessSource: { getView: async () => readyView() },
        accountProviderConfigSource: {
          async read() {
            read.resolve();
            await resume.promise;
            return account;
          },
          onDidChange: () => () => {},
        },
        commandResolver: () => {
          const generation = ++launches;
          return {
            command: process.execPath,
            args: [
              "-e",
              `
            const lines = require("node:readline").createInterface({input:process.stdin});
            let synced = false;
            lines.on("line", line => {
              const {id, method, params} = JSON.parse(line);
              const reply = result => process.stdout.write(JSON.stringify({id,result})+"\\n");
              if (method === ${JSON.stringify(V4_METHODS.conversationSubscribe)}) process.exit(0);
              if (method === "provider/updateAccountConfig") {
                if (${failure === "twice"}) process.exit(0);
                synced = true;
                return reply({receivedRevision:params.revision, providerCount:0, status:"received"});
              }
              if (method === ${JSON.stringify(V4_METHODS.command)}) {
                const key = params.type === "createSession" ? params.payload.workspaceId : params.activationWorkspace?.workspaceKey;
                if (${failure === "after"} || !synced || key !== ${JSON.stringify(target.workspaceIdentity)}) process.exit(1);
                return reply({commandId:params.commandId,status:"accepted",revisionAtDecision:${generation}});
              }
              reply({idle:true});
            });
          `,
            ],
          };
        },
      });
      const scope = createLCodeAgentConnectionScope(service, {
        connectionId: "fixture",
        clientMode,
      });
      t.after(async () => {
        resume.resolve();
        await scope.dispose();
        await service.disposeAllAndWait();
        setDataBaseDir(null);
        await rm(root, { recursive: true, force: true });
      });
      const hello = await scope.service.helloConversationV4();
      await scope.service.initializeConversationV4({
        kind: "clientHello",
        protocolVersion: hello.protocolVersion,
        clientId: "fixture",
        appVersion: "fixture",
      });
      const command = scope.service.sendConversationCommandV4({
        ...target,
        envelope: {
          clientId: "fixture",
          commandId: "stable",
          issuedAt: 1,
          ...(failure === "before-create"
            ? {
                sessionId: null,
                type: "createSession" as const,
                payload: { workspaceId: target.workspaceIdentity },
              }
            : { sessionId: "session", type: "sendText" as const, payload: { text: "fixture" } }),
        },
      });
      await read.promise;
      if (failure === "before") assert.equal(await service.releaseIdleWorkspace?.(target), false);
      if (failure === "release") await service.disposeWorkspace(target);
      else if (failure !== "after")
        await assert.rejects(service.subscribeSessionsIndexV4(target), /transport closed/);
      resume.resolve();
      const recovered = failure === "before" || failure === "before-create";
      if (recovered) {
        const ack = await command;
        assert.equal(ack.commandId, "stable");
        assert.equal(ack.revisionAtDecision, 2);
      } else if (failure === "after") await assert.rejects(command, /transport closed/);
      else await assert.rejects(command, { code: "LCODE_AGENT_RUNTIME_UNAVAILABLE" });
      assert.equal(launches, recovered || failure === "twice" ? 2 : 1);
    });
  }
}

test("the foreground no-project menu keeps its warm Agent without a conversation subscription", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-default-warm-"));
  setDataBaseDir(root);
  const workspace = { workspacePath: getConversationWorkspaceDir() };
  await mkdir(workspace.workspacePath, { recursive: true });
  let pressured = false;
  let leases = 0;
  t.mock.method(runtimeMemoryBudget, "acquire", async () => {
    if (pressured) throw new RuntimeMemoryBudgetError("agent", "system-pressure");
    leases++;
    return { heapMb: 256, release: () => leases-- };
  });
  const service = createLCodeAgentService({
    commandResolver: () => ({
      command: process.execPath,
      args: [
        "-e",
        `
        require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
          const { id, method, params } = JSON.parse(line);
          const result = method === 'workspace/readPresentation'
            ? { workspace: params.workspace, mode: 'build', slashCommands: [] }
            : { idle: true };
          process.stdout.write(JSON.stringify({ id, result }) + '\\n');
        });
      `,
      ],
    }),
  });
  t.after(async () => {
    await service.disposeAllAndWait();
    setDataBaseDir(null);
    await rm(root, { recursive: true, force: true });
  });
  assert.equal((await service.readWorkspacePresentation(workspace)).mode, "build");
  pressured = true;
  await assert.rejects(service.readWorkspacePresentation({ workspacePath: root }), /memory budget/);
  assert.equal(await service.releaseIdleWorkspace?.(workspace), false);
  assert.equal(leases, 1);
  assert.equal((await service.readWorkspacePresentation(workspace)).mode, "build");
});

test(
  "existing subscription operations never start a replacement Agent",
  { timeout: 15_000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "lcode-agent-subscription-fixture-"));
    setDataBaseDir(root);
    t.mock.method(runtimeMemoryBudget, "acquire", async () => ({ heapMb: 256, release() {} }));
    let launches = 0;
    const service = createLCodeAgentService({
      commandResolver: () => {
        launches++;
        return {
          command: process.execPath,
          args: [
            "-e",
            `const lines = require('node:readline').createInterface({ input: process.stdin });
          lines.on('line', (line) => {
            const { id, method } = JSON.parse(line);
            const reply = (result, done) =>
              process.stdout.write(JSON.stringify({ id, result }) + '\\n', done);
            if (method === ${JSON.stringify(lcodeProtocolMethods.processChildProcesses)}) {
              reply({ processes: [] }, () => process.exit(0));
            } else if ([${JSON.stringify(V4_METHODS.conversationSubscribe)}, ${JSON.stringify(V4_METHODS.conversationResync)}].includes(method)) {
              console.log(JSON.stringify({
                method: ${JSON.stringify(lcodeProtocolNotifications.lspConnectionsChanged)},
                params: { sequence: 1, connections: [{ root: ${JSON.stringify(root)}, serverId: "typescript" }] }
              }));
              reply({ ack: { subscriptionId: "fixture-sub", logEpoch: "fixture-epoch", mode: "snapshot" } });
            } else {
              throw new Error("unexpected fixture request");
            }
          });
          lines.on('close', () => process.exit(0));`,
          ],
        };
      },
    });
    t.after(async () => {
      await service.disposeAllAndWait();
      setDataBaseDir(null);
      await rm(root, { recursive: true, force: true });
    });
    const retired = Promise.withResolvers<void>();
    service.onAgentRuntimeLifecycle?.(({ state }) => {
      if (state === "unavailable") retired.resolve();
    });
    const target = { workspacePath: root };
    const connections = getLocalLspConnections(service)!;
    assert.deepEqual(connections.roots(), []);
    const { ack } = await service.subscribeSessionsIndexV4(target);
    assert.deepEqual(connections.roots(), [root]);
    const route = { ...target, subscriptionId: ack.subscriptionId, base: null };
    assert.equal(
      (await service.resyncSessionsIndexV4(route)).ack.subscriptionId,
      ack.subscriptionId,
    );
    await service.collectLocalRuntimeChildProcesses();
    await retired.promise;
    assert.deepEqual(connections.roots(), []);
    await assert.rejects(service.resyncSessionsIndexV4(route), /fault.subscription.notOwned/);
    await service.unsubscribeSessionsIndexV4(route);
    assert.equal(launches, 1);
    await service.subscribeSessionsIndexV4(target);
    assert.equal(launches, 2);
  },
);

for (const clientMode of ["desktop-continuous", "web-remote-replayable"] as const)
  test(
    `deleteSession (${clientMode}) forwards to a live Agent and returns noop without spawning after disposeWorkspace`,
    { timeout: 15_000 },
    async (t) => {
      const root = await mkdtemp(join(tmpdir(), "lcode-agent-delete-session-"));
      setDataBaseDir(root);
      t.mock.method(runtimeMemoryBudget, "acquire", async () => ({ heapMb: 256, release() {} }));
      let launches = 0;
      let deletedSessions = 0;
      const service = createLCodeAgentService({
        modelSelectionReadinessSource: { getView: async () => readyView() },
        commandResolver: () => {
          launches++;
          return {
            command: process.execPath,
            args: [
              "-e",
              `const lines = require('node:readline').createInterface({ input: process.stdin });
              lines.on('line', (line) => {
                const { id, method, params } = JSON.parse(line);
                const reply = (result) =>
                  process.stdout.write(JSON.stringify({ id, result }) + '\\n');
                if (method === ${JSON.stringify(V4_METHODS.command)} && params.type === "createSession") {
                  reply({ commandId: params.commandId, status: "accepted", revisionAtDecision: 1, result: { type: "createSession", sessionId: "sess-draft-1" } });
                } else if (method === ${JSON.stringify(V4_METHODS.command)} && params.type === "deleteSession") {
                  reply({ commandId: params.commandId, status: "accepted", revisionAtDecision: 2 });
                } else if (method === "provider/syncAccountConfigs") {
                  reply({ status: "received", receivedRevision: params.revision ?? "" });
                } else {
                  reply({ idle: true });
                }
              });
              lines.on('close', () => process.exit(0));`,
            ],
          };
        },
      });
      t.after(async () => {
        await service.disposeAllAndWait();
        setDataBaseDir(null);
        await rm(root, { recursive: true, force: true });
      });

      const target = { workspacePath: root, clientMode };
      const coldAck = await service.sendConversationCommandV4({
        ...target,
        envelope: {
          clientId: "renderer-fixture",
          commandId: "cmd-cold-delete",
          issuedAt: 1,
          sessionId: "sess-draft-cold",
          type: "deleteSession",
          payload: {},
        },
      });
      assert.deepEqual(coldAck, {
        commandId: "cmd-cold-delete",
        status: "noop",
        reasonCode: "runtime_unavailable",
        revisionAtDecision: 0,
      });
      assert.equal(launches, 0, "cold deleteSession must not spawn an Agent");

      const createAck = await service.sendConversationCommandV4({
        ...target,
        envelope: {
          clientId: "renderer-fixture",
          commandId: "cmd-prewarm-create",
          issuedAt: 2,
          sessionId: null,
          type: "createSession",
          payload: { workspaceId: root },
        },
      });
      assert.equal(createAck.status, "accepted");
      assert.equal(launches, 1);

      const liveAck = await service.sendConversationCommandV4({
        ...target,
        envelope: {
          clientId: "renderer-fixture",
          commandId: "cmd-live-delete",
          issuedAt: 3,
          sessionId: "sess-draft-1",
          type: "deleteSession",
          payload: {},
        },
      });
      if (liveAck.status === "accepted") deletedSessions++;
      assert.equal(deletedSessions, 1);
      assert.equal(launches, 1);

      await service.disposeWorkspace(target);
      const lateAck = await service.sendConversationCommandV4({
        ...target,
        envelope: {
          clientId: "renderer-fixture",
          commandId: "cmd-late-draft-delete",
          issuedAt: 4,
          sessionId: "sess-draft-1",
          type: "deleteSession",
          payload: {},
        },
      });
      assert.deepEqual(lateAck, {
        commandId: "cmd-late-draft-delete",
        status: "noop",
        reasonCode: "runtime_unavailable",
        revisionAtDecision: 0,
      });
      assert.equal(
        launches,
        1,
        "trailing draft deleteSession after disposeWorkspace must not resurrect Generation 2",
      );
    },
  );

test(
  "cleanupWorkspaceSessions uses a temporary maintenance Agent when cold and preserves active runtime when warm",
  { timeout: 15_000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "lcode-agent-workspace-cleanup-"));
    const coldPath = join(root, "cold");
    const warmPath = join(root, "warm");
    await mkdir(coldPath, { recursive: true });
    await mkdir(warmPath, { recursive: true });
    setDataBaseDir(root);
    let leases = 0;
    t.mock.method(runtimeMemoryBudget, "acquire", async () => {
      leases++;
      return { heapMb: 256, release: () => leases-- };
    });
    let launches = 0;
    let failNextCleanup = false;
    const service = createLCodeAgentService({
      commandResolver: () => {
        launches++;
        const shouldFail = failNextCleanup;
        failNextCleanup = false;
        return {
          command: process.execPath,
          args: [
            "-e",
            `const lines = require('node:readline').createInterface({ input: process.stdin });
            lines.on('line', (line) => {
              const { id, method, params } = JSON.parse(line);
              if (method === ${JSON.stringify(lcodeProtocolMethods.sessionWorkspaceCleanup)}) {
                if (${JSON.stringify(shouldFail)}) {
                  process.stdout.write(JSON.stringify({ id, error: { code: -32000, message: "cleanup failed" } }) + '\\n');
                  return;
                }
                process.stdout.write(JSON.stringify({ id, result: { sessionIds: ["sess-1"] } }) + '\\n');
                return;
              }
              const result = method === 'workspace/readPresentation'
                ? { workspace: params.workspace, mode: 'build', slashCommands: [] }
                : { idle: true };
              process.stdout.write(JSON.stringify({ id, result }) + '\\n');
            });
            lines.on('close', () => process.exit(0));`,
          ],
        };
      },
    });
    t.after(async () => {
      await service.disposeAllAndWait();
      setDataBaseDir(null);
      await rm(root, { recursive: true, force: true });
    });

    const coldScope = { workspacePath: coldPath };
    const result = await service.cleanupWorkspaceSessions({
      ...coldScope,
      cleanup: { ...coldScope, projectCombinationId: "project-combination:cold" },
    });
    assert.deepEqual(result, { sessionIds: ["sess-1"] });
    assert.equal(launches, 1);
    assert.equal(leases, 0, "cold cleanup must immediately tear down temporary maintenance Agent");

    failNextCleanup = true;
    await assert.rejects(
      service.cleanupWorkspaceSessions({ ...coldScope, cleanup: coldScope }),
      /cleanup failed/,
    );
    assert.equal(launches, 2);
    assert.equal(leases, 0, "failed cold cleanup must also tear down temporary maintenance Agent");

    const warmScope = { workspacePath: warmPath };
    await service.readWorkspacePresentation(warmScope);
    assert.equal(launches, 3);
    assert.equal(leases, 1);
    const warmResult = await service.cleanupWorkspaceSessions({
      ...warmScope,
      cleanup: { ...warmScope, projectCombinationId: "project-combination:warm" },
    });
    assert.deepEqual(warmResult, { sessionIds: ["sess-1"] });
    assert.equal(launches, 3, "warm cleanup must reuse active workspace Agent");
    assert.equal(leases, 1, "warm cleanup must preserve active sibling workspace Agent");
  },
);
