import { realpath } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import {
  CoreErrorType,
  createCoreError,
  isWorkspaceMutatingToolCall,
  type ToolOperationAdmissionPort,
} from "@lcode/contracts";

type Intent = {
  path: string | undefined;
  write: boolean;
  /** 仅运行中的壳命令写（Bash / BashBatch）允许并发只读查证；文件写工具（含 ApplyPatch / 新目录 Write）一律互斥防止撕裂读。 */
  allowConcurrentReadersWhileActive: boolean;
};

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
 * 1. 写-写依然严格互斥（未知路径写阻塞所有其他写，同路径写互斥），保护工作区不被并发写撕裂；
 * 2. 文件写工具（Edit / Write / NotebookEdit / ApplyPatch，即使路径未知）持续阻塞并发读，防止读到半写文件；
 * 3. 运行中的壳命令写（Bash / BashBatch，如数分钟测试/构建）不再阻塞新到只读查证，避免饿死并发只读子代理；
 * 4. 仍在排队中的写操作沿用 queuedConflicts 阻止新读者插队，除非该排队写操作本身正被在途壳命令阻塞。
 */
function activeConflicts(activeIntent: Intent, incoming: Intent): boolean {
  if (!activeIntent.write && !incoming.write) return false;
  if (activeIntent.write && incoming.write) return pathOverlaps(activeIntent, incoming);
  if (activeIntent.write && !incoming.write) {
    return !activeIntent.allowConcurrentReadersWhileActive && pathOverlaps(activeIntent, incoming);
  }
  // active 是读、incoming 是写：等待在途读完成（读操作仅数毫秒，保持测试契约）。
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

function extractKnownPath(toolName: string, toolInput: unknown): string | undefined {
  if (typeof toolInput !== "object" || toolInput === null) return undefined;
  if (toolName === "Read" || toolName === "Edit" || toolName === "Write") {
    const filePath = (toolInput as Record<string, unknown>).file_path;
    return typeof filePath === "string" && filePath.length > 0 ? filePath : undefined;
  }
  if (toolName === "NotebookEdit") {
    const notebookPath = (toolInput as Record<string, unknown>).notebook_path;
    return typeof notebookPath === "string" && notebookPath.length > 0 ? notebookPath : undefined;
  }
  return undefined;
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
  const rawPath = extractKnownPath(input.toolName, input.toolInput);
  const path = rawPath ? await canonicalPath(rawPath, input.workingDirectory) : undefined;
  const allowConcurrentReadersWhileActive =
    write && (input.toolName === "Bash" || input.toolName === "BashBatch");
  return { path, write, allowConcurrentReadersWhileActive };
}

export function createWorkflowToolOperationAdmission(): ToolOperationAdmissionPort {
  const active = new Set<Intent>();
  const queued: Waiter[] = [];

  const drain = () => {
    const preceding: Array<{ intent: Intent; blockedByActiveShellWrite: boolean }> = [];
    for (let i = 0; i < queued.length; ) {
      const waiter = queued[i]!;
      const activeList = [...active];
      const blockedByActive = activeList.some((intent) => activeConflicts(intent, waiter.intent));
      const blockedByQueued = preceding.some((ahead) => {
        // 根因：长耗时 Bash 运行期间若有第二名写者排在其后，旧逻辑仍让该已阻塞写者通过
        // queuedConflicts 卡死后续全部只读操作。
        // 修复依据：仅当先行排队写者未被在途壳命令阻塞时才阻止新读者插队；一旦在途壳命令结束，
        // drain 重新评估时该写者不再受壳命令阻塞，立即恢复对新读者的防饿死保护。
        if (!waiter.intent.write && ahead.intent.write && ahead.blockedByActiveShellWrite) {
          return false;
        }
        return queuedConflicts(ahead.intent, waiter.intent);
      });
      if (blockedByActive || blockedByQueued) {
        const blockedByActiveShellWrite =
          waiter.intent.write &&
          activeList.some(
            (intent) =>
              intent.allowConcurrentReadersWhileActive && activeConflicts(intent, waiter.intent),
          );
        preceding.push({ intent: waiter.intent, blockedByActiveShellWrite });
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
        drain();
      });
    },
  };
}
