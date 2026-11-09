import type {
  IServiceAccessor,
  WindowHostControllerTaskListItem,
  WindowHostControllerFrame,
} from "@lcode/services";
import type { IPlatformService } from "@lcode/shared";

/** 无原生窗口时，经原平台登记回调验证 Mini 降级，不在产品中保留测试入口。 */
export function installInlineQuickConversationPlatform(
  platform: IPlatformService,
): IPlatformService {
  const fixture = globalThis as typeof globalThis & { __quickWake?: () => void };
  return {
    ...platform,
    registerQuickConversationTarget: (_id, onWake) => {
      fixture.__quickWake = onWake;
      return {
        ready: Promise.resolve(),
        dispose: async () => {
          if (fixture.__quickWake === onWake) delete fixture.__quickWake;
        },
      };
    },
  };
}

export function installQuickConversationFixture(
  services: IServiceAccessor,
  scope: {
    workspacePath: string;
    workspaceIdentity?: string;
    remoteSessionId?: string;
  },
) {
  const rows = [
    ["running", "running", "online"],
    ["waiting", "waiting", "online"],
    ["offline", "running", "offline"],
    ["done", "completed", "online"],
  ].map(([taskId, liveStatus, sourceAvailability]) => ({
    ...scope,
    taskId,
    title: `Task ${taskId}`,
    createdAt: 1,
    updatedAt: 2,
    status: "idle",
    unreadAt: taskId === "done" ? 1 : undefined,
    liveStatus,
    sourceAvailability,
  })) as WindowHostControllerTaskListItem[];
  const listeners = new Set<(frame: WindowHostControllerFrame) => void>();
  let serial = 0;
  let fail = false;
  function publish() {
    const frame = {
      topic: "controller/tasks-index",
      subscriptionId: "quick-controller/tasks-index",
      logEpoch: "quick",
      fromSeq: serial,
      toSeq: ++serial,
      payload: {
        kind: "snapshot",
        snapshot: {
          tasks: rows.map((item) => ({
            address: { ...scope, taskId: item.taskId },
            meta: item,
            membership: { archived: false, pinned: false, active: true },
            liveStatus: item.liveStatus,
            sourceAvailability: item.sourceAvailability,
          })),
        },
      },
    } as WindowHostControllerFrame;
    for (const listener of listeners) listener(frame);
  }
  Object.assign(services, {
    windowControllerService: {
      async listTaskList() {
        if (fail) {
          fail = false;
          throw new Error("quick-fixture-load-failed");
        }
        return { items: rows.map((row) => ({ ...row })), total: rows.length, hasMore: false };
      },
      async subscribeControllerV4({ topic }: { topic: string }) {
        return { ack: { subscriptionId: `quick-${topic}` } };
      },
      async unsubscribeControllerV4() {},
      onDynamicControllerFrame: () => (listener: (frame: WindowHostControllerFrame) => void) => {
        listeners.add(listener);
        return { dispose: () => listeners.delete(listener) };
      },
    },
  });
  Object.assign(globalThis, {
    __quickFixture: {
      update(taskId: string, liveStatus: WindowHostControllerTaskListItem["liveStatus"]) {
        rows.find((row) => row.taskId === taskId)!.liveStatus = liveStatus;
        publish();
      },
      failNext() {
        fail = true;
        publish();
      },
    },
  });
}
