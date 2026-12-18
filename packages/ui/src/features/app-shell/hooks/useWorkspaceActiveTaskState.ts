import { useCallback, useMemo, useRef, useSyncExternalStore } from "react";
import type { LCodeProvider, LCodeTaskMeta } from "@lcode/shared";
import { useActiveTaskSnapshotMeta } from "@/features/sidebar/hooks/useActiveTaskSnapshotMeta.js";
import { useTaskNativeSessionLogFile } from "@/features/sidebar/hooks/useTaskNativeSessionLogFile.js";
import { useTaskSessionFilePath } from "@/features/sidebar/hooks/useTaskSessionFilePath.js";
import { buildTaskEntityKey } from "@/features/sidebar/model/taskQueryCache.js";
import { mergeTaskMetaCandidates } from "@/features/sidebar/model/lcodeTaskMetaMerge.js";
import { resolveWorkspaceHeaderProvider } from "@/features/app-shell/model/workspaceHeaderProvider.js";
import {
  getTaskMeta,
  selectWorkspaceLCodeState,
  useLCodeSessionStore,
} from "@/features/conversation/store/lcodeSessionStore.js";
import { useTaskQueryCacheStore } from "@/features/sidebar/store/taskQueryCacheStore.js";
import { getWindowControllerTaskListRegistry } from "@/features/conversation/transport/windowControllerTaskListRegistry.js";
import { useResolvedRemoteWorkspaceSessionId } from "@/features/remote-connection/hooks/useResolvedRemoteWorkspaceSessionId.js";
import { useBaseWorkspaceServices } from "@/shared/hooks/useWorkspaceServices.js";

const subscribeToNothing = () => () => {};

interface UseWorkspaceActiveTaskStateParams {
  workspaceAbsPath: string;
  activeTaskId: string | null;
  workspaceRemoteSessionId?: string | null;
  workspaceIdentity?: string;
  selectedProvider: LCodeProvider;
  intl: {
    formatMessage(descriptor: { id: string }): string;
  };
}

function areTaskMetaJsonFieldsEqual(left: unknown, right: unknown) {
  return JSON.stringify(left ?? null) === JSON.stringify(right ?? null);
}

function areResolvedTaskMetasEqual(left: LCodeTaskMeta | null, right: LCodeTaskMeta | null) {
  if (left === right) {
    return true;
  }

  if (!left || !right) {
    return false;
  }

  return (
    left.taskId === right.taskId &&
    left.traceId === right.traceId &&
    left.title === right.title &&
    left.titleOverridden === right.titleOverridden &&
    left.workspacePath === right.workspacePath &&
    left.workspaceIdentity === right.workspaceIdentity &&
    left.createdAt === right.createdAt &&
    left.updatedAt === right.updatedAt &&
    left.mode === right.mode &&
    left.model === right.model &&
    left.thoughtLevel === right.thoughtLevel &&
    left.runtimeEpoch === right.runtimeEpoch &&
    left.provider === right.provider &&
    left.migrationSource === right.migrationSource &&
    left.forkedFromTaskId === right.forkedFromTaskId &&
    left.unreadAt === right.unreadAt &&
    (left.locked === true) === (right.locked === true) &&
    left.status === right.status &&
    areTaskMetaJsonFieldsEqual(left.lastError, right.lastError) &&
    areTaskMetaJsonFieldsEqual(left.changeSummary, right.changeSummary) &&
    areTaskMetaJsonFieldsEqual(left.target, right.target)
  );
}

function useStableResolvedActiveTaskMeta(taskMeta: LCodeTaskMeta | null) {
  const stableTaskMetaRef = useRef<LCodeTaskMeta | null>(null);
  const stableTaskMeta = stableTaskMetaRef.current;
  // stream chunk 只更新消息流时，active task meta 经列表/乐观层重新合成后可能字段相同但引用变了。
  // Header/Shell 依赖 memo props；这里复用等价 meta 的旧引用，避免连续流式更新拖动标题栏重渲。
  if (!areResolvedTaskMetasEqual(stableTaskMeta, taskMeta)) {
    stableTaskMetaRef.current = taskMeta;
  }
  return stableTaskMetaRef.current;
}

export function useWorkspaceActiveTaskState({
  workspaceAbsPath,
  activeTaskId,
  workspaceRemoteSessionId,
  workspaceIdentity,
  selectedProvider,
  intl,
}: UseWorkspaceActiveTaskStateParams) {
  const workspaceState = useLCodeSessionStore((state) =>
    selectWorkspaceLCodeState(state, workspaceAbsPath, workspaceIdentity),
  );
  const activeTaskQueryMeta = useTaskQueryCacheStore((state) => {
    if (!activeTaskId) {
      return null;
    }
    return (
      state.taskMetaByEntityKey[
        buildTaskEntityKey({
          taskId: activeTaskId,
          workspacePath: workspaceAbsPath,
          workspaceIdentity,
        })
      ] ?? null
    );
  });
  const activeTaskMeta = useMemo(() => {
    if (!activeTaskId) {
      return null;
    }

    // App 以前依赖 lcodeTaskMetaMerge 同时拉普通列表和 pinned 列表，只是为了给当前激活 task
    // 找一份 meta。这样任何列表刷新都会把整棵 App 一起带着重渲。
    // 这里改成直接从 workspace store 读 taskListCache + optimistic meta 的合并结果；
    // 普通任务可以同步命中，pinned / archived 再由 snapshot meta 兜底，不再要求 App 常驻订阅旧列表 hook。
    // 重启恢复后 raw snapshot meta 可能先进入 workspace store，而 sqlite/list
    // query cache 里保留着 titleOverridden 的手动标题。Header 必须按同一套 title authority
    // 合并两边，否则当前 task 会看起来被还原成生成标题或首条 query。
    return (
      mergeTaskMetaCandidates(getTaskMeta(workspaceState, activeTaskId), activeTaskQueryMeta) ??
      null
    );
  }, [activeTaskId, activeTaskQueryMeta, workspaceState]);

  const controller = useBaseWorkspaceServices().windowControllerService;
  const registry = controller ? getWindowControllerTaskListRegistry(controller) : null;
  const remoteSessionId =
    useResolvedRemoteWorkspaceSessionId(
      workspaceAbsPath,
      workspaceRemoteSessionId,
      workspaceIdentity,
    ) ??
    workspaceRemoteSessionId ??
    undefined;
  // Header 不一定挂着当前任务所在的列表。直接选择 Controller 已接收的索引锁，
  // 既不等 query cache 的标题时间戳追平，也不让其它任务的 activity 帧重渲 App。
  const readIndexLock = useCallback(() => {
    if (!activeTaskId || !registry) return undefined;
    const row = registry.getTaskRow({
      workspacePath: workspaceAbsPath,
      workspaceIdentity,
      remoteSessionId,
      taskId: activeTaskId,
    });
    return row && row.meta.locked === true;
  }, [activeTaskId, registry, remoteSessionId, workspaceAbsPath, workspaceIdentity]);
  const indexedLock = useSyncExternalStore(
    activeTaskId && registry ? registry.subscribe : subscribeToNothing,
    readIndexLock,
    readIndexLock,
  );
  const activeTaskSnapshotMeta = useActiveTaskSnapshotMeta(
    workspaceAbsPath,
    activeTaskId,
    workspaceRemoteSessionId,
    workspaceIdentity,
    activeTaskQueryMeta ?? (indexedLock !== undefined ? activeTaskMeta : null),
  );
  const meta = activeTaskMeta ?? activeTaskSnapshotMeta;
  const lock = indexedLock ?? (activeTaskSnapshotMeta && activeTaskSnapshotMeta.locked === true);
  const resolvedActiveTaskMeta = useStableResolvedActiveTaskMeta(
    meta && lock != null && (meta.locked === true) !== lock ? { ...meta, locked: lock } : meta,
  );
  // Bug 原因：旧实时消息摘要退役后这里被固定成 null，注释声称回落到 task meta，
  // 实际却让提交范围静默扩大到整个工作区。修复后只读取已合并稳定的持久化 meta。
  const activeTaskChangeSummary = resolvedActiveTaskMeta?.changeSummary ?? null;
  const activeTraceId = resolvedActiveTaskMeta?.traceId ?? null;
  const activeSessionId = resolvedActiveTaskMeta?.taskId ?? null;
  const activeTaskProvider = resolvedActiveTaskMeta?.provider ?? null;
  const workspaceHeaderProvider = resolveWorkspaceHeaderProvider(
    activeTaskProvider,
    selectedProvider,
  );
  const activeTaskBaseTitle = resolvedActiveTaskMeta?.title?.trim()
    ? resolvedActiveTaskMeta.title
    : intl.formatMessage({
        id: resolvedActiveTaskMeta?.forkedFromTaskId
          ? "taskList.forkedUntitled"
          : "taskList.newThread",
      });
  const activeTaskTitle = activeTaskBaseTitle;
  const taskNativeSessionLogFile = useTaskNativeSessionLogFile(
    workspaceAbsPath,
    activeTaskId,
    activeTaskProvider,
    workspaceIdentity,
  );
  const taskSessionFile = useTaskSessionFilePath(workspaceAbsPath, activeTaskId, workspaceIdentity);

  return {
    activeTaskMeta: activeTaskMeta ? resolvedActiveTaskMeta : null,
    resolvedActiveTaskMeta,
    activeTraceId,
    activeSessionId,
    activeTaskProvider,
    workspaceHeaderProvider,
    activeTaskChangeSummary,
    activeTaskTitle,
    taskNativeSessionLogFile,
    taskSessionFile,
  };
}
