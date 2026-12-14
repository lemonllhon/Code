import { realpath } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import {
  CoreErrorType,
  createCoreError,
  isWorkspaceMutatingToolCall,
  type ToolOperationAdmissionPort,
} from "@lcode/contracts";

type Intent = { path: string | undefined; write: boolean };
type Waiter = {
  intent: Intent;
  resolve: (release: () => void) => void;
  reject: (error: Error) => void;
  signal: AbortSignal | undefined;
  onAbort: () => void;
};

function pathOverlaps(left: Intent, right: Intent): boolean {
  return left.path === undefined || right.path === undefined || left.path === right.path;
}

/**
 * 已运行中的操作（active）是否阻塞新到操作（incoming）：
 * - 根因：过去未知路径写操作（如 tester 跑 3 分钟 Chromium 测试 Bash）与所有只读操作对称冲突，
 *   导致并发的只读 reviewer/Explore 连 Read/Grep/git log 都被硬卡死数分钟。
 * - 修复依据：
 *   1. 写-写依然严格互斥（未知路径写阻塞所有其他写，同路径写互斥），保护工作区不被并发写撕裂；
 *   2. 精确路径写（Edit/Write）仍阻塞同路径 Read 与全局 Grep，防止读到半写文件；
 *   3. 运行中的未知路径写（path===undefined，如测试/构建命令）不再阻塞新到只读查证；
 *   4. 仍在排队中的写操作沿用 queuedConflicts 阻止新读者插队，避免写操作被持续读流饿死。
 */
function activeConflicts(activeIntent: Intent, incoming: Intent): boolean {
  if (!activeIntent.write && !incoming.write) return false;
  if (activeIntent.write && incoming.write) return pathOverlaps(activeIntent, incoming);
  if (activeIntent.write && !incoming.write) {
    // 精确路径写（毫秒级）继续阻塞同路径或全仓只读；运行中的未知路径 Shell 不再饿死并发只读角色。
    return activeIntent.path !== undefined && pathOverlaps(activeIntent, incoming);
  }
  // active 是读、incoming 是写：等待在途读完成（保留测试契约，读操作仅数毫秒不会长阻塞）。
  return pathOverlaps(activeIntent, incoming);
}

/** 排队队列中的先行操作（ahead）是否阻塞后续排队项，防止排队中的写操作被源源不断的新读饿死。 */
function queuedConflicts(aheadIntent: Intent, incoming: Intent): boolean {
  return (aheadIntent.write || incoming.write) && pathOverlaps(aheadIntent, incoming);
}

async function canonicalPath(path: string, cwd: string): Promise<string | undefined> {
  const absolute = resolve(cwd, path);
  let result: string;
  try {
    result = await realpath(absolute);
  } catch {
    try {
      result = resolve(await realpath(dirname(absolute)), basename(absolute));
    } catch {
      // Cannot prove the file's identity (e.g. a missing parent): serialize with the workspace.
      return undefined;
    }
  }
  return process.platform === "win32" ? result.toLowerCase() : result;
}

async function operationIntent(
  input: Parameters<ToolOperationAdmissionPort["acquire"]>[0],
): Promise<Intent | undefined> {
  const write = isWorkspaceMutatingToolCall(input);
  const read =
    input.readOnly === true &&
    input.sideEffectScope !== "network" &&
    input.sideEffectScope !== "session" &&
    input.sideEffectScope !== "userInteraction";
  if (!write && !read) return undefined;
  const knownFile =
    input.toolName === "Read" || input.toolName === "Edit" || input.toolName === "Write";
  const path =
    knownFile &&
    typeof input.toolInput === "object" &&
    input.toolInput !== null &&
    "file_path" in input.toolInput &&
    typeof input.toolInput.file_path === "string"
      ? await canonicalPath(input.toolInput.file_path, input.workingDirectory)
      : undefined;
  return { path, write };
}

export function createWorkflowToolOperationAdmission(): ToolOperationAdmissionPort {
  const active = new Set<Intent>();
  const queued: Waiter[] = [];

  const drain = () => {
    const preceding: Intent[] = [];
    for (let i = 0; i < queued.length; ) {
      const waiter = queued[i]!;
      const blockedByActive = [...active].some((intent) => activeConflicts(intent, waiter.intent));
      const blockedByQueued = preceding.some((intent) => queuedConflicts(intent, waiter.intent));
      if (blockedByActive || blockedByQueued) {
        preceding.push(waiter.intent);
        i += 1;
        continue;
      }
      queued.splice(i, 1);
      waiter.signal?.removeEventListener("abort", waiter.onAbort);
      active.add(waiter.intent);
      let released = false;
      waiter.resolve(() => {
        if (released) return;
        released = true;
        active.delete(waiter.intent);
        drain();
      });
    }
  };

  return {
    async acquire(input) {
      if (input.signal?.aborted)
        throw createCoreError(CoreErrorType.ToolCancelled, "Tool execution cancelled");
      const intent = await operationIntent(input);
      if (input.signal?.aborted)
        throw createCoreError(CoreErrorType.ToolCancelled, "Tool execution cancelled");
      if (intent === undefined) return () => {};
      return new Promise<() => void>((resolveLease, reject) => {
        const waiter: Waiter = {
          intent,
          resolve: resolveLease,
          reject,
          signal: input.signal,
          onAbort: () => {
            const index = queued.indexOf(waiter);
            if (index < 0) return;
            queued.splice(index, 1);
            waiter.signal?.removeEventListener("abort", waiter.onAbort);
            waiter.reject(createCoreError(CoreErrorType.ToolCancelled, "Tool execution cancelled"));
            drain();
          },
        };
        queued.push(waiter);
        input.signal?.addEventListener("abort", waiter.onAbort, { once: true });
        if (input.signal?.aborted) waiter.onAbort();
        drain();
      });
    },
  };
}
