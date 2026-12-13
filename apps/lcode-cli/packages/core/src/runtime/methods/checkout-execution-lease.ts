import { isTerminalRuntimeTask } from "../../runtime-task/registry.js";
import type { AgentRuntimeInternal } from "../internal.js";
import type { ProjectContextSnapshot } from "@lcode/shared";

type CheckoutRuntime = Pick<
  AgentRuntimeInternal,
  | "checkoutExecutionPort"
  | "runtimeTaskRegistry"
  | "sessionId"
  | "logger"
  | "projectContextForTools"
  | "inheritedProjectContext"
>;
interface LeaseState {
  held: Array<{ release(): Promise<void> }>;
  scopes: Set<string>;
  active: number;
  drain?: Promise<void>;
  releasing?: Promise<void>;
}
const leases = new WeakMap<CheckoutRuntime, LeaseState>();
const acquisitions = new WeakMap<CheckoutRuntime, Promise<void>>();

export function acquireCheckoutWriterLease(
  this: AgentRuntimeInternal,
  executionId: string,
  signal: AbortSignal,
): Promise<{ release(): Promise<void> } | undefined> {
  return acquireCheckoutExecutionLease(this, executionId, signal);
}

function pendingWriters(runtime: CheckoutRuntime): string[] {
  return Object.values(runtime.runtimeTaskRegistry.all())
    .filter((task) => task.type !== "monitor_mcp" && !isTerminalRuntimeTask(task))
    .map((task) => task.taskId);
}

async function releaseWhenSettled(runtime: CheckoutRuntime, state: LeaseState): Promise<void> {
  if (state.active > 0 || acquisitions.has(runtime) || leases.get(runtime) !== state) return;
  const pending = pendingWriters(runtime);
  if (pending.length) {
    if (!state.drain) {
      // 保留预览或后台子代理仍能写文件；前台完成不能让集成发布抢走同一 checkout。
      state.drain = Promise.all(
        pending.map((id) => runtime.runtimeTaskRegistry.waitForTerminal(id)),
      )
        .then(async () => {
          state.drain = undefined;
          await releaseWhenSettled(runtime, state);
        })
        .catch((error: unknown) => {
          state.drain = undefined;
          runtime.logger?.warn("Checkout writer settlement failed; retaining execution permit", {
            error: error instanceof Error ? error.message : String(error),
            event: "runtime.checkout.writer_settlement_failed",
            module: "core.runtime",
            sessionId: runtime.sessionId,
          });
        });
    }
    return;
  }
  state.releasing ??= Promise.all(state.held.map((lease) => lease.release())).then(() => {
    if (leases.get(runtime) === state) leases.delete(runtime);
  });
  await state.releasing;
}

export async function acquireCheckoutExecutionLease(
  runtime: CheckoutRuntime,
  turnId: string,
  signal: AbortSignal,
  projectContext: ProjectContextSnapshot | undefined = runtime.projectContextForTools ??
    runtime.inheritedProjectContext,
): Promise<{ release(): Promise<void> } | undefined> {
  if (!runtime.checkoutExecutionPort) return undefined;
  const scope = JSON.stringify(
    projectContext
      ? [
          projectContext.projectId,
          projectContext.executionSetId,
          projectContext.origin.workspaceIdentity?.trim() || projectContext.origin.workspacePath,
          projectContext.members
            .map((member) => [
              member.memberId,
              member.bindingId,
              member.repositoryId,
              member.workspacePath,
              member.workspaceIdentity?.trim() || member.workspacePath,
            ])
            .sort(),
        ]
      : null,
  );
  let state: LeaseState | undefined;
  for (;;) {
    signal.throwIfAborted();
    state = leases.get(runtime);
    if (state?.releasing) {
      await state.releasing;
      continue;
    }
    if (state?.scopes.has(scope)) break;

    // 只共享申请结束的通知，避免等待者继承前一轮的取消或复用正在释放的许可。
    const pending = acquisitions.get(runtime);
    if (pending) {
      await pending;
      continue;
    }
    const settled = Promise.withResolvers<void>();
    acquisitions.set(runtime, settled.promise);
    try {
      const lease = await runtime.checkoutExecutionPort.acquire({
        sessionId: runtime.sessionId,
        turnId,
        signal,
        projectContext,
      });
      if (signal.aborted) {
        // Host 可能在取消后才授予；归还完成前不能公布作用域或唤醒下一位申请者。
        await lease.release();
        signal.throwIfAborted();
      }
      // 项目成员变化不能借用后台任务持有的旧许可；补齐本轮许可，旧许可仍等写入者结束。
      state ??= { held: [], scopes: new Set<string>(), active: 0 };
      state.held.push(lease);
      state.scopes.add(scope);
      leases.set(runtime, state);
      break;
    } finally {
      acquisitions.delete(runtime);
      settled.resolve();
      // 申请失败时，旧作用域的最后一个 writer 可能已在等待期间结束。
      if (state && !state.scopes.has(scope)) await releaseWhenSettled(runtime, state);
    }
  }
  state.active += 1;
  let released = false;
  return {
    release: async () => {
      if (released) return;
      released = true;
      state.active -= 1;
      await releaseWhenSettled(runtime, state);
    },
  };
}
