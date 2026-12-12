import type { ToolEntry, ToolExecutionResult } from "../types.js";
import { resolveToolCallCapabilityFlags } from "./permission-capability.js";
import type { ToolExecutorDeps } from "./types.js";
import { permissionStateKey } from "./permission-mode-recheck.js";

export type ToolAuthorization =
  | { allowed: true; executionInput: unknown; permissionWaitMs?: number; permissionState: string }
  | { allowed: false; result: ToolExecutionResult };

export function toolResourceAcquisition(
  deps: ToolExecutorDeps,
  entry: ToolEntry,
  signal: AbortSignal,
  maxConcurrency?: number,
) {
  const waits = { executorWaitMs: 0, operationWaitMs: 0 };
  const acquire = async (toolInput: unknown) => {
    const started = Date.now();
    const executionRelease = await deps.executionPermits.acquire(signal, maxConcurrency);
    waits.executorWaitMs += Date.now() - started;
    const operationStartedAt = Date.now();
    try {
      const operationRelease = await deps.toolOperationAdmission?.acquire({
        toolName: entry.metadata.name,
        toolInput,
        ...resolveToolCallCapabilityFlags(deps, entry, toolInput),
        workingDirectory: deps.getWorkingDirectory(),
        workspaceRoot: deps.getWorkspaceRoot(),
        signal,
      });
      waits.operationWaitMs += Date.now() - operationStartedAt;
      return () => {
        try {
          operationRelease?.();
        } finally {
          executionRelease();
        }
      };
    } catch (error) {
      executionRelease();
      throw error;
    }
  };
  return { acquire, waits };
}

/** 等待执行资源期间可能降权；释放资源后重判，不能占着执行槽等待用户确认。 */
export async function acquireAuthorizedToolResources(input: {
  deps: ToolExecutorDeps;
  initial: Extract<ToolAuthorization, { allowed: true }>;
  authorize: () => Promise<ToolAuthorization>;
  acquire: (executionInput: unknown) => Promise<() => void>;
  signal: AbortSignal;
}): Promise<
  | (Extract<ToolAuthorization, { allowed: true }> & { release: () => void })
  | Extract<ToolAuthorization, { allowed: false }>
> {
  let approved = input.initial;
  let permissionWaitMs = approved.permissionWaitMs;
  while (true) {
    input.signal.throwIfAborted();
    const release = await input.acquire(approved.executionInput);
    if (!input.signal.aborted && approved.permissionState === permissionStateKey(input.deps)) {
      return { ...approved, permissionWaitMs, release };
    }
    release();
    input.signal.throwIfAborted();
    const result = await input.authorize();
    if (!result.allowed) return result;
    approved = result;
    if (result.permissionWaitMs !== undefined)
      permissionWaitMs = (permissionWaitMs ?? 0) + result.permissionWaitMs;
  }
}
