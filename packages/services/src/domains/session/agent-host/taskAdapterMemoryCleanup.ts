export interface TaskAdapterMemoryTables {
  overlays: Map<string, unknown>;
  taskTargets: Map<string, { taskId: string }>;
  runtimeCommands: Map<string, unknown>;
  runtimeCommandDrains: Map<string, unknown>;
  apiRetryByTaskKey: Map<string, unknown>;
  backgroundTaskControlsByTaskKey: Map<string, unknown>;
  activePromptInputIds: Map<string, unknown>;
  toolProjectionMemoryByTaskKey: Map<string, unknown>;
  liveToolProjectionsByTaskKey: Map<string, unknown>;
  streamedTurnKeys: Set<string>;
  taskEmitters: Map<string, { hasListeners: boolean }>;
  globalTaskEmitters: Map<string, { hasListeners: boolean }>;
}

function deleteStreamedTurnsForTasks(
  streamedTurnKeys: Set<string>,
  taskIds: ReadonlySet<string>,
): void {
  if (taskIds.size === 0 || streamedTurnKeys.size === 0) return;
  for (const turnKey of streamedTurnKeys) {
    const colonIndex = turnKey.indexOf(":");
    if (colonIndex <= 0) continue;
    if (taskIds.has(turnKey.slice(0, colonIndex))) {
      streamedTurnKeys.delete(turnKey);
    }
  }
}

function deleteMatchingPrefixKeys(
  map: Map<string, unknown>,
  prefix: string,
  collectedTaskIds: Set<string>,
): void {
  for (const key of map.keys()) {
    if (!key.startsWith(prefix)) continue;
    const taskId = key.slice(prefix.length);
    if (taskId) collectedTaskIds.add(taskId);
    map.delete(key);
  }
}

/**
 * 按整个 workspaceKey 清理 TaskServiceAdapter 内存映射表，避免项目关闭/删除后 overlays 与投影缓存永久累积。
 */
export function pruneTaskAdapterMemoryByWorkspace(
  tables: TaskAdapterMemoryTables,
  targetWorkspaceKey: string,
): void {
  if (!targetWorkspaceKey) return;
  const prefix = `${targetWorkspaceKey}\u0000`;
  const taskIds = new Set<string>();
  const perTaskMaps: readonly Map<string, unknown>[] = [
    tables.overlays,
    tables.taskTargets,
    tables.runtimeCommands,
    tables.runtimeCommandDrains,
    tables.apiRetryByTaskKey,
    tables.backgroundTaskControlsByTaskKey,
    tables.activePromptInputIds,
    tables.toolProjectionMemoryByTaskKey,
    tables.liveToolProjectionsByTaskKey,
  ];
  for (const map of perTaskMaps) {
    deleteMatchingPrefixKeys(map, prefix, taskIds);
  }
  deleteStreamedTurnsForTasks(tables.streamedTurnKeys, taskIds);
  for (const [key, emitter] of tables.taskEmitters) {
    if (!key.startsWith(prefix)) continue;
    const taskId = key.slice(prefix.length);
    if (taskId) taskIds.add(taskId);
    if (!emitter.hasListeners) {
      tables.taskEmitters.delete(key);
    }
  }
  for (const taskId of taskIds) {
    const globalEmitter = tables.globalTaskEmitters.get(taskId);
    if (globalEmitter && !globalEmitter.hasListeners) {
      tables.globalTaskEmitters.delete(taskId);
    }
  }
}

/**
 * 按指定 taskId 集合清理同一 workspaceKey 下的内存映射表（如组合项目定向删除任务）。
 */
export function pruneTaskAdapterMemoryByTasks(
  tables: TaskAdapterMemoryTables,
  targetWorkspaceKey: string,
  taskIds: ReadonlySet<string>,
): void {
  if (!targetWorkspaceKey || taskIds.size === 0) return;
  for (const taskId of taskIds) {
    const key = `${targetWorkspaceKey}\u0000${taskId}`;
    tables.overlays.delete(key);
    tables.taskTargets.delete(key);
    tables.runtimeCommands.delete(key);
    tables.runtimeCommandDrains.delete(key);
    tables.apiRetryByTaskKey.delete(key);
    tables.backgroundTaskControlsByTaskKey.delete(key);
    tables.activePromptInputIds.delete(key);
    tables.toolProjectionMemoryByTaskKey.delete(key);
    tables.liveToolProjectionsByTaskKey.delete(key);
    const taskEmitter = tables.taskEmitters.get(key);
    if (taskEmitter && !taskEmitter.hasListeners) {
      tables.taskEmitters.delete(key);
    }
    const globalEmitter = tables.globalTaskEmitters.get(taskId);
    if (globalEmitter && !globalEmitter.hasListeners) {
      tables.globalTaskEmitters.delete(taskId);
    }
  }
  deleteStreamedTurnsForTasks(tables.streamedTurnKeys, taskIds);
}
