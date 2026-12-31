import {
  resolveWorkspaceKey,
  type DesktopAssistantWindowContext,
  type HostCuaOperationStateResponse,
  type HostCuaOverlayEventResponse,
} from "@lcode/shared";
import type { DesktopAssistantOverlayEventPayload } from "@lcode/shared/desktop-assistant";
import type { ComponentProbeResult } from "./desktopAssistantComponentProbe.js";
import type { createDesktopAssistantCoordinator } from "./desktopAssistantCoordinator.js";
import { applyCuaOperationStateUpdate } from "./desktopAssistantMainControllerActions.js";
import { isLocalDesktopWorkspaceContext } from "./desktopAssistantMainControllerHelpers.js";
import { createPassiveOverlayRenderer } from "./desktopAssistantOverlayBridge.js";
import type { spawnAssistantBridgeProcess } from "./desktopAssistantProcessTransport.js";

type Source = { windowId: number; sessionId: string; workspaceKey: string };
function matches(a: Source, b: Source) {
  return (
    a.windowId === b.windowId && a.sessionId === b.sessionId && a.workspaceKey === b.workspaceKey
  );
}

/** 视觉事件只绑定本地已知的窗口、工作区和会话，不把后台会话的动作投到灵动岛绑定上。 */
export function createDesktopAssistantOverlayRouter(params: {
  options: {
    platform?: NodeJS.Platform;
    spawnProcess?: typeof spawnAssistantBridgeProcess;
    readOverlayEnabled?: () => Promise<boolean>;
  };
  windowContexts: ReadonlyMap<number, DesktopAssistantWindowContext>;
  getCoordinator: () => ReturnType<typeof createDesktopAssistantCoordinator> | null;
  getProbe: () => Promise<ComponentProbeResult>;
}) {
  const { options, getCoordinator, getProbe, windowContexts } = params;
  const passive = createPassiveOverlayRenderer(options.spawnProcess);
  const turns = new Map<string, Source & { turnId: string }>();
  const detached = new Set<number>();
  let owner: Source | undefined;
  let pending: DesktopAssistantOverlayEventPayload[] | undefined;
  let disposed = false;

  function isIsland(source: Source) {
    const binding = getCoordinator()?.getActiveBinding();
    return (
      binding?.ownerWindowId === source.windowId &&
      binding.sessionId === source.sessionId &&
      binding.workspaceKey === source.workspaceKey
    );
  }

  function clear(windowId?: number) {
    if (windowId !== undefined && owner?.windowId !== windowId) return;
    if (owner && isIsland(owner)) getCoordinator()?.sendOverlayEvent({ kind: "clear" });
    pending = undefined;
    owner = undefined;
    void passive.stop();
  }

  function operation(
    event: HostCuaOperationStateResponse,
    windowId: number | null,
    activeCuaTurnId: string | null,
  ) {
    if (disposed || windowId === null || !isLocalDesktopWorkspaceContext(event)) return;
    const source = {
      windowId,
      sessionId: event.sessionId,
      workspaceKey: resolveWorkspaceKey(event),
    };
    const key = JSON.stringify([windowId, source.workspaceKey, source.sessionId]);
    const previous = turns.get(key);
    if (event.active) {
      detached.delete(windowId);
      if (previous && previous.turnId !== event.turnId && owner && matches(source, owner)) clear();
      turns.set(key, { ...source, turnId: event.turnId });
    } else {
      // 旧轮次的延迟结束通知不能清掉新任务的光标和接管状态。
      if ((previous?.turnId ?? activeCuaTurnId) !== event.turnId) return;
      turns.delete(key);
      // 工具回合可能先于冷启动握手结束。已派发动作沿用 Rust 的动画寿命，
      // 只有切换、关闭、明确清除等生命周期事件才应立即撤销。
    }
    if (!isIsland(source)) return;
    return applyCuaOperationStateUpdate({ coordinator: getCoordinator(), event, activeCuaTurnId });
  }

  function resolveOwner(sessionId?: string, windowId?: number, workspaceKey?: string) {
    const accepts = (source: Source) =>
      !detached.has(source.windowId) &&
      (windowId === undefined || source.windowId === windowId) &&
      (!sessionId || sessionId === source.sessionId) &&
      (!workspaceKey || workspaceKey === source.workspaceKey);
    // 旧管道帧没有 sessionId，仅允许唯一可确定的本地来源。优先使用 Host 的实际执行投影。
    const candidates: Source[] = [...turns.values()].filter(accepts);
    if (candidates.length === 0) {
      for (const [id, ctx] of windowContexts) {
        if (!ctx.sessionId || !ctx.workspacePath || !isLocalDesktopWorkspaceContext(ctx)) continue;
        const source = {
          windowId: id,
          sessionId: ctx.sessionId,
          workspaceKey: resolveWorkspaceKey({
            workspacePath: ctx.workspacePath,
            workspaceIdentity: ctx.workspaceIdentity,
          }),
        };
        if (accepts(source)) candidates.push(source);
      }
    }
    return candidates.length === 1 ? candidates[0] : undefined;
  }

  function emitOverlayEvent(
    event: DesktopAssistantOverlayEventPayload,
    sessionId?: string,
    windowId?: number,
    workspaceKey?: string,
  ): boolean {
    if (
      disposed ||
      (options.platform ?? process.platform) !== "win32" ||
      !options.readOverlayEnabled
    )
      return false;
    const source = resolveOwner(sessionId, windowId, workspaceKey);
    if (!source) return false;
    if (owner && !matches(owner, source)) {
      if (event.kind === "clear") return false;
      clear();
    }
    if (event.kind === "clear" && !event.id) {
      clear();
      return true;
    }
    if (pending) {
      if (pending.length >= 64) pending.shift();
      pending.push(event);
      return true;
    }
    // 同一帧的移动、涟漪等动作共用一次设置读取。切换/退出会先撤销队列，禁止迟到回调重播。
    owner = source;
    const queue = [event];
    pending = queue;
    void Promise.all([options.readOverlayEnabled(), getProbe()])
      .then(([enabled, probe]) => {
        if (pending !== queue) return;
        pending = undefined;
        if (!enabled) return clear();
        const inIsland = isIsland(source);
        for (const item of queue) {
          if (inIsland) getCoordinator()?.sendOverlayEvent(item);
          else if (probe.status.state === "ready" && probe.binaryPath)
            passive.show(probe.binaryPath, item);
        }
      })
      .catch(() => {
        if (owner === source) clear();
      });
    return true;
  }
  function release(windowId: number, hostExited = false) {
    // Host 崩溃后主窗口还持有原会话上下文，等重连后的新执行投影再接受动作。
    if (hostExited) detached.add(windowId);
    else detached.delete(windowId);
    for (const [key, turn] of turns) {
      if (turn.windowId === windowId) turns.delete(key);
    }
    clear(windowId);
  }
  return {
    clear,
    release,
    operation,
    emitOverlayEvent,
    onBindingChanged(windowId: number) {
      // 复用进程不会触发退出回调。重绑时应丢弃旧会话投影，避免新会话接管旧任务。
      clear(windowId);
      let boundTurn: string | null = null;
      for (const [key, turn] of turns) {
        if (turn.windowId !== windowId) continue;
        if (isIsland(turn)) boundTurn = turn.turnId;
        else turns.delete(key);
      }
      return boundTurn;
    },
    onCuaOverlayEvent(event: HostCuaOverlayEventResponse, windowId?: number) {
      if (!isLocalDesktopWorkspaceContext(event)) return;
      emitOverlayEvent(event.event, event.sessionId, windowId, resolveWorkspaceKey(event));
    },
    syncContext(windowId: number, context: DesktopAssistantWindowContext) {
      // 偏好保存后 UI 用空补丁同步，撤销旧的在途帧并在下一次动作前重读开关。
      if (Object.keys(context).length === 0) clear();
      const current = windowContexts.get(windowId);
      const moved = (source: Source) =>
        source.windowId === windowId &&
        (!current ||
          !isLocalDesktopWorkspaceContext(current) ||
          current.sessionId !== source.sessionId ||
          (current.workspaceIdentity?.trim() || current.workspacePath) !== source.workspaceKey);
      // 切换可能发生在 Host 已报告开始但动作尚未派发时，此时画布还没有 owner。
      for (const [key, turn] of turns) {
        if (moved(turn)) turns.delete(key);
      }
      if (owner && moved(owner)) clear();
    },
    async shutdown() {
      disposed = true;
      owner = undefined;
      pending = undefined;
      turns.clear();
      detached.clear();
      await passive.stop("app_quit");
    },
  };
}
