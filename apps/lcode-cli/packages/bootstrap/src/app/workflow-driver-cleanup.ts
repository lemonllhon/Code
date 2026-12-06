// ============================================================
// AgentRuntime-backed WorkflowDriver：actor runtime 关闭与重试
// ============================================================
// 关闭状态留在 driver 的同一 SessionState 上；sessions、创建计数及 dispose completion
// 不转移到这里。等待完整 turn handler → 同一路 closeBrowserSession → 成功后交还 driver 删除。

import type { AgentObservedFile } from "@lcode/contracts";
import { MAX_SUBAGENT_OBSERVED_FILES } from "@lcode/core";
import type { AgentRuntimeWorkflowDriverDeps, SessionState } from "./workflow-driver-types.js";

const ACTOR_RUNTIME_CLOSE_RETRY_MS = 1_000;

/** driver 仍是唯一资源 owner：这里只能查询持有关系、请求它完成释放。 */
export interface ActorRuntimeCleanupHost {
  readonly deps: Pick<AgentRuntimeWorkflowDriverDeps, "clock" | "logger">;
  ownsSession(state: SessionState): boolean;
  completeActorRuntimeClose(state: SessionState): void;
}

/** actor release 重试属于持久关闭工作；生产 timer 不能 unref 后随进程提前消失。 */
export function createActorRuntimeCloseRetryTimer(
  callback: () => void,
  delayMs: number,
): ReturnType<typeof setTimeout> {
  return setTimeout(callback, delayMs);
}

function scheduleActorRuntimeCloseRetry(callback: () => void, delayMs: number): () => void {
  const timer = createActorRuntimeCloseRetryTimer(callback, delayMs);
  return () => clearTimeout(timer);
}

export function prepareActorRuntimeForDispose(state: SessionState): void {
  state.modelActivity.unsubscribe();
  state.cancelRedrive?.();
  state.cancelRedrive = undefined;
}

/**
 * 在 driver.dispose() 关闭 actor 之前，从所有活跃 actor runtime 聚合有界只读文件观察摘要。
 * 按路径去重并优先保留被修改过的文件，严格限制在 MAX_SUBAGENT_OBSERVED_FILES 内。
 */
export function notifyWorkflowActorObservedFiles(
  sessions: Iterable<SessionState>,
  deps: Pick<AgentRuntimeWorkflowDriverDeps, "cwd" | "onObservedFiles">,
): void {
  if (!deps.onObservedFiles) return;
  const observedFiles = collectWorkflowActorObservedFiles(sessions, deps.cwd);
  if (observedFiles.length > 0) deps.onObservedFiles(observedFiles);
}

export function collectWorkflowActorObservedFiles(
  sessions: Iterable<SessionState>,
  workspaceRoot: string,
): AgentObservedFile[] {
  const byPath = new Map<string, AgentObservedFile>();
  for (const state of sessions) {
    const extract = state.runtime.extractObservedFiles;
    if (typeof extract !== "function") continue;
    let files: AgentObservedFile[];
    try {
      files = extract.call(state.runtime, { workspaceRoot });
    } catch {
      continue;
    }
    for (const file of files) {
      const key = process.platform === "win32" ? file.file_path.toLowerCase() : file.file_path;
      const existing = byPath.get(key);
      if (!existing) {
        byPath.set(key, file);
        continue;
      }
      byPath.set(key, {
        ...existing,
        ...file,
        ...(existing.modified || file.modified ? { modified: true } : {}),
      });
    }
  }
  return [...byPath.values()]
    .sort((left, right) => {
      const leftMod = left.modified === true ? 1 : 0;
      const rightMod = right.modified === true ? 1 : 0;
      return rightMod - leftMod;
    })
    .slice(0, MAX_SUBAGENT_OBSERVED_FILES);
}

export function closeActorRuntimeAfterTurn(
  host: ActorRuntimeCleanupHost,
  state: SessionState,
): void {
  if (state.runtimeCloseReady) {
    closeActorRuntime(host, state);
    return;
  }
  if (state.runtimeCloseWaitingForTurn) return;
  state.runtimeCloseWaitingForTurn = true;
  const close = (): void => {
    state.runtimeCloseWaitingForTurn = false;
    state.runtimeCloseReady = true;
    closeActorRuntime(host, state);
  };
  const drain = state.initialization ?? state.turn;
  if (drain === undefined) close();
  else void drain.then(close, close);
}

function closeActorRuntime(host: ActorRuntimeCleanupHost, state: SessionState): void {
  if (!host.ownsSession(state) || state.runtimeCloseInFlight) return;
  state.cancelRuntimeCloseRetry?.();
  state.cancelRuntimeCloseRetry = undefined;
  const closeBrowserSession = state.runtime.closeBrowserSession;
  if (typeof closeBrowserSession !== "function") {
    // 纯 replay/minimal stub 没有 runtime 资源；把它视为已关闭，不能为测试桩无限重试。
    host.completeActorRuntimeClose(state);
    return;
  }
  const closeAttempt = Promise.resolve().then(() => closeBrowserSession.call(state.runtime));
  state.runtimeCloseInFlight = closeAttempt;
  void closeAttempt.then(
    () => {
      if (state.runtimeCloseInFlight !== closeAttempt) return;
      state.runtimeCloseInFlight = undefined;
      host.completeActorRuntimeClose(state);
    },
    (error: unknown) => {
      if (state.runtimeCloseInFlight !== closeAttempt) return;
      state.runtimeCloseInFlight = undefined;
      host.deps.logger?.warn?.("Dynamic workflow actor runtime close failed", {
        errorMessage: error instanceof Error ? error.message : String(error),
        event: "dynamic_workflow.actor_runtime.close_failed",
        module: "bootstrap.app",
        sessionId: state.sessionId,
      });
      const schedule = host.deps.clock?.schedule ?? scheduleActorRuntimeCloseRetry;
      state.cancelRuntimeCloseRetry = schedule(() => {
        state.cancelRuntimeCloseRetry = undefined;
        closeActorRuntime(host, state);
      }, ACTOR_RUNTIME_CLOSE_RETRY_MS);
    },
  );
}
