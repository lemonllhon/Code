import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Emitter, Event } from "@lcode/rpc";
import {
  lcodeProtocolMethods,
  type LCodeProtocolRequest,
  type LCodeSessionWorktreeRebindParams,
  type RuntimeConsumerReference,
} from "@lcode/shared";
import { helloMessageSchema } from "@lcode/shared/lcode-protocol-v4";
import type {
  IRuntimeEnvironmentHostService,
  RuntimeEnvironmentConsumerAuthority,
} from "#src/domains/runtime-environment/environment/contract.js";
import type {
  IWorktreeService,
  WorktreeBinding,
} from "#src/domains/workspace-git/worktree/contract.js";
import { setDataBaseDir } from "#src/foundation/paths.js";
import { createLCodeAgentService } from "./lcodeAgentService.js";
import { LCodeAgentProcessManager } from "./lcodeAgentProcessManager.js";
import type { LCodeProtocolClient } from "./lcodeProtocolClient.js";

const rebind: LCodeSessionWorktreeRebindParams = {
  executionBindingId: "binding-a",
  originWorkspacePath: "/repo",
  originWorkspaceIdentity: "project-a",
  workspacePath: "/checkout",
  workspaceIdentity: "execution-a",
  oldEnvironmentRef: { environmentId: "a".repeat(32), revision: 1, manifestDigest: "old" },
  newEnvironmentRef: { environmentId: "a".repeat(32), revision: 2, manifestDigest: "new" },
};

test("production rebind uses the existing read-only maintenance lane and preserves exact refs", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-rebind-service-"));
  setDataBaseDir(dir);
  const calls: { method: string; params: unknown }[] = [];
  const routed: unknown[] = [];
  const client = {
    isDisposed: false,
    onNotification: Event.None,
    onRequest: Event.None,
    onClose: Event.None,
    request: async (
      method: string,
      params: unknown,
      schema: { parse(value: unknown): unknown },
    ) => {
      calls.push({ method, params });
      return schema.parse({ sessionIds: ["root", "child"] });
    },
  } as unknown as LCodeProtocolClient;
  t.mock.method(LCodeAgentProcessManager.prototype, "getClient", async (target: unknown) => {
    routed.push(target);
    return client;
  });
  const service = createLCodeAgentService();
  t.after(async () => {
    await service.disposeAllAndWait();
    setDataBaseDir(null);
    await rm(dir, { recursive: true, force: true });
  });
  const target = {
    workspacePath: "/repo",
    workspaceIdentity: "project-a",
    remoteSessionId: "attachment-a",
    rebind,
  };
  assert.deepEqual(await service.rebindWorktreeSessions(target), { sessionIds: ["root", "child"] });
  assert.deepEqual(routed, [target]);
  assert.deepEqual(calls, [{ method: lcodeProtocolMethods.sessionWorktreeRebind, params: rebind }]);
  await assert.rejects(
    service.rebindWorktreeSessions({ ...target, workspaceIdentity: "project-b" }),
    /scope-mismatch/,
  );
  await assert.rejects(
    service.rebindWorktreeSessions({ ...target, workspacePath: "/foreign" }),
    /scope-mismatch/,
  );
  assert.equal(calls.length, 1);
  assert.equal(routed.length, 1);
});

test("production base hello reads actual runtime capability without starting an Agent", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-hello-service-"));
  setDataBaseDir(dir);
  t.mock.method(LCodeAgentProcessManager.prototype, "getClient", async () => {
    assert.fail("hello must not start an Agent");
  });
  const runtime = {
    getCapabilities: async () => ({
      managedEnvironments: true,
      protocolVersion: 1,
      actions: ["resolveContext", "reconcile"],
      platform: "linux",
      backend: { kind: "mise", version: "fixture", available: true },
    }),
  } as unknown as IRuntimeEnvironmentHostService;
  const service = createLCodeAgentService({ runtimeEnvironmentService: runtime });
  const legacy = createLCodeAgentService();
  t.after(async () => {
    await service.disposeAllAndWait();
    await legacy.disposeAllAndWait();
    setDataBaseDir(null);
    await rm(dir, { recursive: true, force: true });
  });
  const hello = helloMessageSchema.parse(await service.helloConversationV4());
  assert.deepEqual(hello.capabilities.runtimeEnvironment, {
    managedEnvironments: true,
    protocolVersion: 1,
    actions: ["resolveContext", "reconcile"],
    platform: "linux",
  });
  assert.equal((await legacy.helloConversationV4()).capabilities.runtimeEnvironment, undefined);
  runtime.getCapabilities = async () => ({
    managedEnvironments: false,
    protocolVersion: 1,
    actions: [],
    missingReason: "bundled backend unavailable",
  });
  assert.equal(
    (await service.helloConversationV4()).capabilities.runtimeEnvironment?.managedEnvironments,
    false,
  );
});

for (const handlerFails of [false, true]) {
  test(
    `internal runtime ${handlerFails ? "error" : "result"} response write failure logs warn with request identity`,
    { timeout: 5_000 },
    async (t) => {
      const dir = await mkdtemp(join(tmpdir(), "lcode-runtime-response-"));
      setDataBaseDir(dir);
      const requests = new Emitter<LCodeProtocolRequest>();
      const logged = Promise.withResolvers<void>();
      const warnings: unknown[][] = [];
      t.mock.method(console, "warn", (...args: unknown[]) => {
        if (args[1] === "运行环境响应发送失败") {
          warnings.push(args);
          logged.resolve();
        }
      });
      const writes: string[] = [];
      const client = {
        isDisposed: false,
        onNotification: Event.None,
        onRequest: requests.event,
        onClose: Event.None,
        request: async () => ({ sessionIds: [] }),
        respond: async () => {
          writes.push("result");
          throw new Error("fixture transport closed");
        },
        respondError: async () => {
          writes.push("error");
          throw new Error("fixture transport closed");
        },
      } as unknown as LCodeProtocolClient;
      // 用假 client 接入真实 wireClient 分支，禁止启动 Agent 或应用进程。
      t.mock.method(LCodeAgentProcessManager.prototype, "getClient", async () => client);
      t.mock.method(LCodeAgentProcessManager.prototype, "getOwnedProcessOwner", () => ({
        workspacePath: "/repo",
        workspaceIdentity: "project-a",
        runtimeInstanceId: "fixture-runtime",
        runtimeGeneration: 1,
        startedAt: 1,
      }));
      const binding = {
        id: "binding-a",
        workspacePath: "/checkout",
        checkoutPath: "/checkout",
        originalWorkspacePath: "/repo",
        originalWorkspaceIdentity: "project-a",
        status: "ready",
        environmentRef: rebind.oldEnvironmentRef,
      } as WorktreeBinding;
      const service = createLCodeAgentService({
        runtimeEnvironmentService: {} as IRuntimeEnvironmentHostService,
        runtimeEnvironmentConsumers: {
          acquire: async () => {
            if (handlerFails) throw new Error("fixture acquire rejected");
            return {
              environmentId: rebind.oldEnvironmentRef.environmentId,
              revision: rebind.oldEnvironmentRef.revision,
              kind: "session",
              id: "session",
              ownerId: "binding:binding-a",
              ownerGeneration: 1,
              lease: "fixture-lease",
              state: "active",
              createdAt: "now",
              updatedAt: "now",
            } satisfies RuntimeConsumerReference;
          },
          release: async () => assert.fail("unexpected consumer release"),
          releaseSessionsAfterDeletion: async () => assert.fail("unexpected session deletion"),
        } satisfies RuntimeEnvironmentConsumerAuthority,
        worktreeService: {
          getBinding: async () => binding,
        } as unknown as IWorktreeService,
      });
      t.after(async () => {
        await service.disposeAllAndWait();
        requests.dispose();
        setDataBaseDir(null);
        await rm(dir, { recursive: true, force: true });
      });
      await service.rebindWorktreeSessions({
        workspacePath: "/repo",
        workspaceIdentity: "project-a",
        rebind,
      });
      requests.fire({
        id: 31,
        method: lcodeProtocolMethods.runtimeEnvironmentRetainSession,
        params: {
          sessionId: "session",
          executionBindingId: binding.id,
          workspacePath: binding.workspacePath,
          environmentRef: rebind.oldEnvironmentRef,
        },
      });
      await logged.promise;
      assert.deepEqual(writes, [handlerFails ? "error" : "result"]);
      assert.equal(warnings.length, 1);
      assert.deepEqual(warnings[0]?.[2], {
        method: lcodeProtocolMethods.runtimeEnvironmentRetainSession,
        requestId: 31,
        error: "fixture transport closed",
      });
    },
  );
}
