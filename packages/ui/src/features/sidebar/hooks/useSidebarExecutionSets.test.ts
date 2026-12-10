import assert from "node:assert/strict";
import test from "node:test";
import { buildRemoteWorkspaceIdentity } from "@lcode/shared";
import {
  getExecutionSetCapabilities,
  listExecutionSetsSingleFlight,
} from "./useSidebarExecutionSets.js";
import { diffSidebarScopeSignatures } from "./sidebarScopeDiff.js";
import type { IServiceAccessor } from "@lcode/services";

type ExecutionSetService = NonNullable<IServiceAccessor["projectExecutionSetService"]>;

test("getExecutionSetCapabilities 按 service 实例单飞缓存，跨实例隔离", async () => {
  let callsA = 0;
  let callsB = 0;
  const gate = Promise.withResolvers<{
    protocolVersion: number;
    emptyDeletion: boolean;
    deletion: boolean;
  }>();
  const serviceA = {
    capabilities: async () => {
      callsA += 1;
      return gate.promise;
    },
  } as unknown as ExecutionSetService;
  const serviceB = {
    capabilities: async () => {
      callsB += 1;
      return { protocolVersion: 1, emptyDeletion: false, deletion: false };
    },
  } as unknown as ExecutionSetService;

  const p1 = getExecutionSetCapabilities(serviceA);
  const p2 = getExecutionSetCapabilities(serviceA);
  const p3 = getExecutionSetCapabilities(serviceB);
  assert.equal(p1, p2, "同 service 并发请求必须复用同一单飞 Promise");
  assert.equal(callsA, 1);
  assert.equal(callsB, 1);

  gate.resolve({ protocolVersion: 1, emptyDeletion: true, deletion: true });
  const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
  assert.equal(r1.deletion, true);
  assert.equal(r2.emptyDeletion, true);
  assert.equal(r3.deletion, false);

  await getExecutionSetCapabilities(serviceA);
  assert.equal(callsA, 1, "已结算能力对同 service 实例保持缓存");
});

test("getExecutionSetCapabilities 在请求失败后清除缓存以允许后续重试", async () => {
  let calls = 0;
  const service = {
    capabilities: async () => {
      calls += 1;
      if (calls === 1) throw new Error("transient host error");
      return { protocolVersion: 1, emptyDeletion: true, deletion: true };
    },
  } as unknown as ExecutionSetService;

  await assert.rejects(getExecutionSetCapabilities(service), /transient host error/);
  const recovered = await getExecutionSetCapabilities(service);
  assert.equal(calls, 2);
  assert.equal(recovered.protocolVersion, 1);
});

test("listExecutionSetsSingleFlight 合并同一 service 与范围的并发 list 请求，并在完成后释放单飞槽", async () => {
  let calls = 0;
  let gate = Promise.withResolvers<unknown[]>();
  const service = {
    list: async () => {
      calls += 1;
      return gate.promise;
    },
  } as unknown as ExecutionSetService;

  const p1 = listExecutionSetsSingleFlight(service, "scope-a", { workspacePath: "/a" });
  const p2 = listExecutionSetsSingleFlight(service, "scope-a", { workspacePath: "/a" });
  assert.equal(p1, p2, "同范围并发 list 应复用单飞 Promise");
  assert.equal(calls, 1);

  gate.resolve([]);
  await Promise.all([p1, p2]);

  gate = Promise.withResolvers<unknown[]>();
  const p3 = listExecutionSetsSingleFlight(service, "scope-a", { workspacePath: "/a" });
  assert.equal(calls, 2, "前一次完成后后续刷新应重新发起 list");
  gate.resolve([]);
  await p3;
});

test("diffSidebarScopeSignatures 仅标记实际变化的单个 scope，避免单远端重连触发全量工作区 RPC 风暴", () => {
  const remoteIdentity = buildRemoteWorkspaceIdentity("/srv/a", {
    kind: "ssh",
    host: "example.invalid",
    username: "user",
  });
  const initial = new Map([
    ["local-1", '["/ws/1","",1,0]'],
    ["local-2", '["/ws/2","",1,0]'],
    [remoteIdentity, JSON.stringify(["/srv/a", remoteIdentity, 0, 0])],
  ]);
  const firstDiff = diffSidebarScopeSignatures(null, initial);
  assert.equal(firstDiff.fullRefresh, true);
  assert.deepEqual(firstDiff.changedScopes, ["local-1", "local-2", remoteIdentity]);

  // 仅 remote-1 连接完成（serviceId 从 0 -> 2），其余本地项目不变。
  const afterRemoteConnected = new Map([
    ["local-1", '["/ws/1","",1,0]'],
    ["local-2", '["/ws/2","",1,0]'],
    [remoteIdentity, JSON.stringify(["/srv/a", remoteIdentity, 2, 0])],
  ]);
  const incrementalDiff = diffSidebarScopeSignatures(initial, afterRemoteConnected);
  assert.equal(incrementalDiff.fullRefresh, false);
  assert.deepEqual(incrementalDiff.changedScopes, [remoteIdentity]);
  assert.deepEqual(incrementalDiff.removedScopes, []);

  // 关闭 local-2 标签且未改变其他标签时，0 个 changedScopes，仅裁剪 removedScopes。
  const afterCloseTab = new Map([
    ["local-1", '["/ws/1","",1,0]'],
    [remoteIdentity, JSON.stringify(["/srv/a", remoteIdentity, 2, 0])],
  ]);
  const closeDiff = diffSidebarScopeSignatures(afterRemoteConnected, afterCloseTab);
  assert.equal(closeDiff.fullRefresh, false);
  assert.deepEqual(closeDiff.changedScopes, []);
  assert.deepEqual(closeDiff.removedScopes, ["local-2"]);
});
