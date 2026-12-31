import type { ToolExecutionContext } from "../tool/execution-context.js";
import { getCapturedLCodeCuaBrokerCredentials, isRemoteWorkspaceIdentity } from "@lcode/shared";
import {
  BROKER_GENERATION_ENV,
  callBrokerMethod,
  type CallBrokerMethodArgs,
} from "@lcode/lcode-cua/broker";

export function isComputerUseCell(input: unknown): boolean {
  const code = (input as { code?: unknown } | null)?.code;
  return typeof code === "string" && code.includes("setupComputerUseRuntime");
}

type Owner = {
  workingDirectory: string;
  workspaceIdentity?: string;
  sessionId: string;
  turnId: string;
};
export function localCuaOwner(context: ToolExecutionContext): Owner | undefined {
  if (
    !context.sessionId ||
    !context.turnId ||
    context.remoteSessionId ||
    context.runtimeScope === "subagent" ||
    context.clientMode === "web-remote-replayable" ||
    context.deliveryKind === "web-remote-replayable" ||
    isRemoteWorkspaceIdentity(context.workspaceIdentity ?? "")
  )
    return;
  return {
    sessionId: context.sessionId,
    turnId: context.turnId,
    workingDirectory: context.cuaWorkspacePath || context.workspaceRoot || context.workingDirectory,
    workspaceIdentity: context.workspaceIdentity,
  };
}

type Target = { workspaceKey: string; sessionId: string; turnId: string };
type Auth = { socketPath: string; capability: string; generation: number };

function currentBroker(): Auth | undefined {
  const { socket, pluginAuthority } = getCapturedLCodeCuaBrokerCredentials();
  const generation = Number(process.env[BROKER_GENERATION_ENV] ?? 0);
  return socket && pluginAuthority && Number.isSafeInteger(generation) && generation >= 0
    ? { socketPath: socket, capability: pluginAuthority, generation }
    : undefined;
}

export async function releaseCuaTurn(
  target: Target,
  auth = currentBroker(),
  call: (request: CallBrokerMethodArgs) => Promise<unknown> = callBrokerMethod,
): Promise<boolean> {
  if (!auth) return false;
  const health = (await call({ ...auth, method: "broker_info", timeoutMs: 1500 })) as {
    pid?: number;
    features?: unknown;
  };
  if (
    !Number.isSafeInteger(health?.pid) ||
    !health.pid ||
    !Array.isArray(health.features) ||
    !health.features.includes("interrupt") ||
    !health.features.includes("turnTakeover")
  )
    return false;
  const result = (await call({
    ...auth,
    method: "execute",
    timeoutMs: 5000,
    params: {
      method: "stop_computer_control",
      takeover: true,
      input: { reason: "user_takeover" },
      context: {
        ...target,
        runtimeScope: "main",
        clientMode: "desktop-continuous",
        deliveryKind: "desktop-continuous",
      },
    },
  })) as {
    isError?: boolean;
    structuredContent?: { stopped?: boolean; released?: boolean; turn_id?: string };
  };
  const receipt = result?.structuredContent;
  return (
    !result?.isError &&
    receipt?.turn_id === target.turnId &&
    receipt.stopped === true &&
    receipt.released === true
  );
}

// CLI 只负责本轮的准入与 cell 取消。是否已释放由同代 Helper 回执裁决，不能从 abort 推断。
export function createCuaTurnGate(release: (target: Target) => Promise<boolean> = releaseCuaTurn) {
  const pending = new Map<
    string,
    Map<AbortSignal, { controller: AbortController; unlink(): void }>
  >();
  const used = new Set<string>();
  const sealed = new Map<string, Promise<boolean>>();
  const sealedOrder: string[] = [];
  const MAX_SEALED_TURNS = 512;
  const targetOf = (owner: Owner) => ({
    workspaceKey: owner.workspaceIdentity?.trim() || owner.workingDirectory,
    sessionId: owner.sessionId,
    turnId: owner.turnId,
  });
  const gate = {
    hasUsedComputer(owner: Owner) {
      const key = JSON.stringify(targetOf(owner));
      return used.has(key) || pending.has(key) || sealed.has(key);
    },
    signalFor(owner: Owner, cancellation?: AbortSignal) {
      cancellation?.throwIfAborted();
      const key = JSON.stringify(targetOf(owner));
      if (sealed.has(key))
        throw new Error("Computer Use was taken over by the user. Do not retry this turn.");
      // 同轮并行 cell 各自持有取消信号。先完成的请求只能移除自己的登记。
      const controller = new AbortController();
      // 任务停止也必须通知持有输入的 Broker。只取消 MCP 等待会使已发往 Helper 的操作继续执行。
      const cancel = () => {
        void gate.takeOver(owner);
      };
      const active = pending.get(key) ?? new Map();
      active.set(controller.signal, {
        controller,
        unlink: () => cancellation?.removeEventListener("abort", cancel),
      });
      cancellation?.addEventListener("abort", cancel, { once: true });
      used.add(key);
      if (used.size > MAX_SEALED_TURNS) used.delete(used.values().next().value!);
      pending.set(key, active);
      return controller.signal;
    },
    finish(owner: Owner, signal: AbortSignal) {
      const key = JSON.stringify(targetOf(owner));
      const active = pending.get(key);
      active?.get(signal)?.unlink();
      active?.delete(signal);
      if (!active?.size) pending.delete(key);
      return sealed.get(key);
    },
    takeOver(owner: Owner) {
      const target = targetOf(owner),
        key = JSON.stringify(target);
      const prior = sealed.get(key);
      if (prior) return prior;
      const result = Promise.resolve()
        .then(() => release(target))
        .catch(() => false);
      sealed.set(key, result);
      sealedOrder.push(key);
      while (sealedOrder.length > MAX_SEALED_TURNS) {
        const oldest = sealedOrder.shift();
        if (oldest) sealed.delete(oldest);
      }
      for (const entry of pending.get(key)?.values() ?? []) {
        entry.unlink();
        entry.controller.abort();
      }
      pending.delete(key);
      return result;
    },
  };
  return gate;
}
export const cuaTurnGate = createCuaTurnGate();
