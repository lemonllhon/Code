import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { createAccountProviderConfigSnapshot, ProviderConfigMap } from "@lcode/provider";
import { Event } from "@lcode/rpc";
import { lcodeProtocolMethods } from "@lcode/shared";
import { V4_METHODS } from "@lcode/shared/lcode-protocol-v4";
import { setDataBaseDir } from "#src/foundation/paths.js";
import { TaskIndexRepo } from "#src/domains/session/task-index/taskIndexRepo.js";
import { createLCodeAgentConnectionScope } from "./lcodeAgentConnectionScope.js";
import { LCodeAgentProcessManager } from "./lcodeAgentProcessManager.js";
import { createLCodeAgentService } from "./lcodeAgentService.js";
import type { LCodeProtocolClient } from "./lcodeProtocolClient.js";

for (const clientMode of ["desktop-continuous", "web-remote-replayable"] as const) {
  test(`${clientMode}: metadata overlaps startup and the menu can open during account sync`, async (t) => {
    const workspacePath = await mkdtemp(join(tmpdir(), "lcode-cold-open-"));
    setDataBaseDir(workspacePath);
    const launch = Promise.withResolvers<void>();
    const releaseAccount = Promise.withResolvers<void>();
    const accountStarted = Promise.withResolvers<void>();
    const workspaceIdentity = `fixture-${clientMode}`;
    const remoteSessionId =
      clientMode === "web-remote-replayable" ? "fixture-attachment" : undefined;
    const workspace = { workspacePath, workspaceIdentity, remoteSessionId };
    const account = createAccountProviderConfigSnapshot("fixture", ProviderConfigMap.empty());
    const requests: string[] = [];
    const logged = t.mock.method(console, "log", () => {});
    let subscribeParams: Record<string, unknown> | undefined;
    let spawned = false;
    let sessionRuntimeState: "cold" | "warm" = "cold";
    const client = {
      isDisposed: false,
      storageStartup: { isWaiting: false },
      onNotification: Event.None,
      onRequest: Event.None,
      onClose: Event.None,
      noteOperationActivity() {},
      async request(
        method: string,
        params: Record<string, unknown>,
        schema: { parse(value: unknown): unknown },
      ) {
        requests.push(method);
        switch (method) {
          case lcodeProtocolMethods.workspaceReadPresentation:
            return schema.parse({ workspace: params.workspace, mode: "build", slashCommands: [] });
          case lcodeProtocolMethods.providerUpdateAccountConfig:
            return schema.parse({
              receivedRevision: account.revision,
              providerCount: 0,
              status: "received",
            });
          case V4_METHODS.conversationSubscribe:
            subscribeParams = params;
            return schema.parse({
              ack: {
                subscriptionId: "fixture-sub",
                logEpoch: "fixture-epoch",
                mode: "snapshot",
                openTiming: { version: 1, sessionRuntimeState, cliSessionRestoreMs: 40 },
              },
            });
          case V4_METHODS.conversationUnsubscribe:
            return schema.parse({});
          case V4_METHODS.commandsQuery:
            return schema.parse({
              results: [
                { key: { sessionId: null, commandId: "fixture-clock" }, result: "unknown" },
              ],
              clock: { instanceId: "fixture-clock", receivedAt: 42, sentAt: 43 },
            });
          case V4_METHODS.attachmentAbort:
            return schema.parse({});
          default:
            return assert.fail(`Unexpected request: ${method}`);
        }
      },
    } as unknown as LCodeProtocolClient;
    const acquire = t.mock.method(LCodeAgentProcessManager.prototype, "getClient", async () => {
      await launch.promise;
      spawned = true;
      return client;
    });
    t.mock.method(LCodeAgentProcessManager.prototype, "getExistingClient", () =>
      spawned ? client : undefined,
    );
    const metaRead = t.mock.method(TaskIndexRepo.prototype, "getTaskMeta", async () => {
      if (clientMode === "web-remote-replayable") throw new Error("fixture metadata unavailable");
      return { thoughtLevel: " high " };
    });
    const service = createLCodeAgentService({
      accountProviderConfigSource: {
        async read() {
          accountStarted.resolve();
          await releaseAccount.promise;
          return account;
        },
        onDidChange: () => () => {},
      },
    });
    const scope = createLCodeAgentConnectionScope(service, {
      connectionId: `cold-open-${clientMode}`,
      clientMode,
    });
    t.after(async () => {
      await scope.dispose();
      await service.disposeAllAndWait();
      setDataBaseDir(null);
      await rm(workspacePath, { recursive: true, force: true });
    });

    const hello = await scope.service.helloConversationV4();
    await scope.service.initializeConversationV4({
      kind: "clientHello",
      protocolVersion: hello.protocolVersion,
      clientId: "fixture-client",
      appVersion: "fixture",
    });
    const key = { sessionId: null, commandId: "fixture-clock" };
    const clockQuery = { ...workspace, commands: [key], clock: true as const };
    const coldClock = scope.service.queryConversationCommandsV4(clockQuery);
    await setImmediate();
    assert.equal(acquire.mock.callCount(), 0);
    assert.deepEqual(await coldClock, { results: [{ key, result: "unknown" }] });
    const upload = { ...workspace, uploadId: "fixture-upload", draftId: "fixture-draft" };
    await scope.service.attachmentAbortV4(upload);
    await assert.rejects(scope.service.attachmentCommitV4(upload), /runtime/i);
    await assert.rejects(
      scope.service.attachmentChunkV4({ ...upload, chunkIndex: 0, dataBase64: "YQ==" }),
      /runtime/i,
    );
    assert.equal(acquire.mock.callCount(), 0);
    const opening = scope.service.subscribeConversationV4({ ...workspace, sessionId: "fixture" });
    await setImmediate();
    const readsBeforeLaunch = metaRead.mock.calls.map((call) => call.arguments);
    launch.resolve();
    await accountStarted.promise;
    const presentation = service.readWorkspacePresentation(workspace);
    await setImmediate();
    const requestsWhileAccountPending = [...requests];
    releaseAccount.resolve();

    const [{ ack }, menu] = await Promise.all([opening, presentation]);
    assert.deepEqual(readsBeforeLaunch, [
      [{ workspacePath, workspaceIdentity, taskId: "fixture" }],
    ]);
    assert.deepEqual(requestsWhileAccountPending, [lcodeProtocolMethods.workspaceReadPresentation]);
    assert.deepEqual(requests, [
      lcodeProtocolMethods.workspaceReadPresentation,
      lcodeProtocolMethods.providerUpdateAccountConfig,
      V4_METHODS.conversationSubscribe,
    ]);
    assert.equal(menu.mode, "build");
    assert.equal(subscribeParams?.clientMode, clientMode);
    assert.equal(subscribeParams?.retryWorkflowExecution, undefined);
    assert.equal(
      subscribeParams?.resumeThoughtLevel,
      clientMode === "desktop-continuous" ? "high" : undefined,
    );
    assert.deepEqual(subscribeParams?.workspace, { ...workspace, workspaceKey: workspaceIdentity });
    assert.ok(ack.openTiming?.taskMetaReadMs !== undefined);

    await scope.service.subscribeConversationV4({
      ...workspace,
      sessionId: "fixture",
      retryWorkflowExecution: true,
    });
    assert.equal(subscribeParams?.retryWorkflowExecution, true);
    sessionRuntimeState = "warm";
    await scope.service.subscribeConversationV4({ ...workspace, sessionId: "fixture" });
    const phases = logged.mock.calls.flatMap((call) =>
      call.arguments.filter((value) => value?.event === "v4.conversation.subscribe.cold_phases"),
    );
    assert.deepEqual(
      phases.map((phase) => phase.cliProcessState),
      ["spawned", "reused"],
    );
    assert.equal(phases[1].cliSessionRestoreMs, 40);
    assert.equal(acquire.mock.calls[0]?.arguments[1], "conversation-history");
    const warmClock = await scope.service.queryConversationCommandsV4(clockQuery);
    assert.equal(warmClock.clock?.instanceId, "fixture-clock");
    await scope.service.attachmentAbortV4(upload);
    assert.equal(requests.at(-1), V4_METHODS.attachmentAbort);
  });
}
