import { services as runtimeServices } from "./git-session-refresh-runtime.js";
import type { IServiceAccessor } from "@lcode/services";
import type { LCodeTaskMeta } from "@lcode/shared";
import { V4_WIRE_PROTOCOL_VERSION, type CommandEnvelope } from "@lcode/shared/lcode-protocol-v4";

/** 夹具同时模拟 task 元数据与列表目录持有的归档/置顶事实，不向生产元数据添加字段。 */
export type SidebarFixtureTask = LCodeTaskMeta & { pinnedAt?: number; archivedAt?: number };

export function installSidebarMenuServices(
  services: IServiceAccessor,
  calls: { method: string; params: unknown }[],
  getTasks: () => SidebarFixtureTask[],
  setTasks: (tasks: SidebarFixtureTask[]) => void,
) {
  const control = {
    sessionFileExists: true,
    failExecutionRead: false,
    failMutation: "",
    assertCanDelete(taskId: string) {
      if (getTasks().some((task) => task.taskId === taskId && task.locked))
        throw Object.assign(new Error("Locked"), { code: "TASK_LOCKED" });
    },
    lockFromPeer(taskId: string) {
      setTasks(
        getTasks().map((task) => (task.taskId === taskId ? { ...task, locked: true } : task)),
      );
    },
  };
  const event = () => ({ dispose() {} });
  const update = (
    method: string,
    params: { taskId: string },
    patch: Partial<SidebarFixtureTask>,
  ) => {
    calls.push({ method, params });
    if (control.failMutation === method) throw new Error(`Fixture rejected ${method}`);
    const next = { ...getTasks().find((task) => task.taskId === params.taskId)!, ...patch };
    setTasks(getTasks().map((task) => (task.taskId === next.taskId ? next : task)));
    return structuredClone(next);
  };
  Object.assign(services.lcodeTaskService, {
    getTaskSessionFilePath: async ({ taskId }: { taskId: string }) => ({
      path: `/sessions/${taskId}.json`,
      exists: control.sessionFileExists,
    }),
    getTaskNativeSessionLogFile: async ({ taskId }: { taskId: string }) => ({
      path: `/logs/${taskId}.log`,
      exists: false,
      provider: "lcode",
    }),
    setTaskLocked: async (params: {
      taskId: string;
      workspacePath: string;
      workspaceIdentity?: string;
      locked: boolean;
    }) => update("lock-task", params, { locked: params.locked }),
    setTaskPinned: async (params: { taskId: string; pinned: boolean }) =>
      update("pin-task", params, { pinnedAt: params.pinned ? Date.now() : undefined }),
    renameTask: async (params: { taskId: string; title: string }) =>
      update("rename-task", params, { title: params.title }),
    setTaskUnread: async (params: { taskId: string }) =>
      update("unread-task", params, { unreadAt: Date.now() }),
    archiveTask: async (params: { taskId: string }) =>
      update("archive-task", params, { archivedAt: Date.now() }),
    deleteTask: async (params: {
      taskId: string;
      workspacePath: string;
      workspaceIdentity?: string;
      purgeHistory?: boolean;
      purgeCliSession?: boolean;
    }) => {
      calls.push({ method: "delete-task", params });
      control.assertCanDelete(params.taskId);
      if (control.failMutation === "delete-task") throw new Error("Fixture rejected delete-task");
      setTasks(getTasks().filter((task) => task.taskId !== params.taskId));
    },
  });
  const sessionService = {
    readSession: async ({ sessionId }: { sessionId: string }) => {
      if (control.failExecutionRead) throw new Error("fixture-session-unavailable");
      const task = getTasks().find((task) => task.taskId === sessionId)!;
      const binding = task.executionBindingId
        ? await services.worktreeService?.getBinding({
            workspacePath: task.workspacePath,
            taskId: sessionId,
          })
        : null;
      return {
        session: {
          workspace: {
            workspacePath: binding?.workspacePath ?? task.workspacePath,
            executionBindingId: task.executionBindingId,
          },
        },
      };
    },
  } as unknown as IServiceAccessor["lcodeSessionService"];
  const agentService = {
    ...runtimeServices.lcodeAgentService,
    helloConversationV4: async () => ({
      kind: "hello",
      protocolVersion: V4_WIRE_PROTOCOL_VERSION,
      connectionId: "sidebar-fixture",
      clientMode: "web-remote-replayable",
      deliveryProfile: "replayable",
      serverTime: 1,
      capabilities: {
        nativeDialogs: false,
        localTerminal: false,
        binaryFrames: false,
        compression: "none",
      },
      auth: {},
    }),
    initializeConversationV4: async () => ({}),
    onDynamicLocalTtftFacts: () => event,
    onAgentRuntimeRestarted: event,
    conversationRowsRangeV4: async (params: unknown) => {
      calls.push({ method: "fork-rows", params });
      return { rows: [], hasMore: false, atRevision: 7, atSeq: 1, atLogEpoch: "fixture" };
    },
    sendConversationCommandV4: async (params: { envelope: CommandEnvelope }) => {
      calls.push({ method: "fork-command", params });
      return {
        commandId: params.envelope.commandId,
        status: "accepted",
        revisionAtDecision: 7,
        result: {
          type: "forkSession",
          sessionId: `child-${params.envelope.sessionId}-${(params.envelope.payload as { workspaceMode: string }).workspaceMode}`,
          workspacePath: "/fixture/repo",
        },
      };
    },
  } as unknown as IServiceAccessor["lcodeAgentService"];
  Object.assign(services, { lcodeSessionService: sessionService, lcodeAgentService: agentService });
  return control;
}
