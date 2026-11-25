import assert from "node:assert/strict";
import test from "node:test";
import type { ILCodeTaskService, LCodeTaskListQuery } from "@lcode/services";
import type { LCodeTaskMeta } from "@lcode/shared";
import { CONTROLLER_TASKS_INDEX_TOPIC } from "@lcode/shared/lcode-protocol-v4";
import { createWindowRemoteConnectionRegistry } from "./windowRemoteConnectionRegistry.js";
import { createWindowHostControllerRuntime } from "./windowHostControllerService.js";

test("Controller can return one scoped recovery snapshot directly in the RPC reply", async (t) => {
  let serial = 0;
  const runtime = createWindowHostControllerRuntime({
    createId: () => `fixture-${++serial}`,
    resolveSource: () => null,
  });
  const owner = runtime.createAttachmentService();
  const peer = runtime.createAttachmentService();
  t.after(() => {
    owner.dispose();
    peer.dispose();
  });
  const frames: string[] = [];
  const events = owner.onDynamicControllerFrame()((frame) => frames.push(frame.payload.kind));
  t.after(() => events.dispose());
  const {
    ack: { subscriptionId },
  } = await owner.subscribeControllerV4({ topic: CONTROLLER_TASKS_INDEX_TOPIC });
  const request = {
    subscriptionId,
    base: null,
    forceSnapshot: true,
    snapshotInReply: true as const,
  };
  await assert.rejects(peer.resyncControllerV4(request), /subscription/iu);
  const recovered = await owner.resyncControllerV4(request);
  assert.equal(recovered.snapshot?.subscriptionId, subscriptionId);
  assert.equal(recovered.snapshot?.payload.kind, "snapshot");
  assert.deepEqual(frames, ["snapshot"], "reply mode does not send duplicate snapshot events");
  const legacy = await owner.resyncControllerV4({ subscriptionId, base: null });
  assert.equal(legacy.snapshot, undefined);
  assert.deepEqual(frames, ["snapshot", "snapshot"]);
});

test("Controller reads and mutations retain the selected remote attachment among duplicate scopes", async (t) => {
  let serial = 0;
  let writes = 0;
  const meta = (workspacePath: string, workspaceIdentity?: string): LCodeTaskMeta => ({
    taskId: workspaceIdentity ? "remote-task" : "local-task",
    traceId: "fixture-trace" as never,
    title: "fixture",
    mode: "build",
    createdAt: 1,
    updatedAt: 1,
    workspacePath,
    workspaceIdentity,
  });
  const service = {
    listTasks: async (scope: Parameters<ILCodeTaskService["listTasks"]>[0]) => [
      meta(scope.workspacePath, scope.workspaceIdentity),
    ],
    listPinnedTasks: async () => [],
    listArchivedTasks: async () => [],
    onDynamicWorkspaceEvent: () => () => ({ dispose() {} }),
    setTaskUnread: async () => {
      writes++;
    },
    deleteArchivedTask: async () => true,
    deleteArchivedTasks: async ({
      taskIds,
    }: Parameters<ILCodeTaskService["deleteArchivedTasks"]>[0]) => ({
      deletedTaskIds: taskIds,
      skippedTaskIds: [],
      failedTaskIds: [],
    }),
  } as unknown as ILCodeTaskService;
  const registry = createWindowRemoteConnectionRegistry({
    createId: () => `attachment-${++serial}`,
    connect: async () => ({ services: service, dispose() {} }),
  });
  const scope = { workspacePath: "/fixture/mixed", workspaceIdentity: "fixture-identity" };
  const target = { kind: "ssh" as const, host: "example.invalid", username: "fixture" };
  await registry.connect({ requestId: "project-member", target, remoteAssets: {}, ...scope });
  const selected = await registry.connect({
    requestId: "project-tab",
    target,
    remoteAssets: {},
    ...scope,
  });
  const resolutions: Array<string | undefined> = [];
  const runtime = createWindowHostControllerRuntime({
    createId: () => `controller-${++serial}`,
    resolveSource: (queryScope) => {
      if (!queryScope.workspaceIdentity)
        return {
          scope: { kind: "local", workspacePath: queryScope.workspacePath },
          taskService: service,
          sourceAvailability: "online",
        };
      resolutions.push(queryScope.remoteSessionId);
      const current = registry.findSessionForWorkspace(queryScope);
      if (!current) return null;
      const attachment = {
        kind: "remote" as const,
        ...scope,
        remoteSessionId: current.remoteSessionId,
      };
      return {
        scope: attachment,
        taskService: registry.resolveScopedServices(attachment),
        sourceAvailability: current.sourceAvailability,
      };
    },
  });
  t.after(async () => {
    runtime.dispose();
    await registry.dispose();
  });
  const selectedScope = { ...scope, remoteSessionId: selected.remoteSessionId };
  const query: LCodeTaskListQuery = {
    kind: "timeline",
    sortBy: "updated",
    workspaceScopes: [{ workspacePath: "/fixture/local" }, selectedScope],
  };
  const result = await runtime.service.listTaskList(query);
  assert.equal(result.items.length, 2);
  assert.equal(
    result.items.find((row) => row.taskId === "remote-task")?.remoteSessionId,
    selected.remoteSessionId,
  );
  const address = await runtime.resolveTaskAddress({
    ...scope,
    taskId: "remote-task",
    attachmentScope: { kind: "remote", ...selectedScope },
  });
  await runtime.service.mutateTask({ address, mutation: { kind: "mark-unread" } });
  assert.equal(writes, 1);
  assert.equal(await runtime.service.deleteArchivedTask({ address }), true);
  await runtime.service.deleteArchivedTasks({ address, taskIds: ["archived"] });
  assert.ok(resolutions.length >= 5);
  assert.ok(resolutions.every((id) => id === selected.remoteSessionId));
  await assert.rejects(
    runtime.service.listTaskList({ ...query, workspaceScopes: [scope] }),
    /多个 logical session/,
  );
  await registry.disposeSession(selected.remoteSessionId);
  await assert.rejects(
    runtime.service.mutateTask({ address, mutation: { kind: "mark-unread" } }),
    /不可用/,
  );
  assert.equal(writes, 1, "stale address must not fall back to the surviving attachment");
});
