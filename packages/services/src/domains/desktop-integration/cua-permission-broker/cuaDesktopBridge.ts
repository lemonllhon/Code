import { randomUUID } from "node:crypto";
import type { PipSessionSnapshot } from "@lcode/lcode-cua/pip-session";
import {
  cuaDesktopCommandSchema,
  type CuaDesktopCommand,
  hostCuaDesktopResultSchema,
  HostResponseTypes,
} from "@lcode/shared";

type Handler = (event: { data: unknown }) => void;
export interface CuaParentPort {
  postMessage(message: unknown): void;
  on(event: "message", handler: Handler): void;
  off?(event: "message", handler: Handler): void;
}

export function createCuaDesktopBridge(port: CuaParentPort, snapshot: () => PipSessionSnapshot) {
  const pending = new Map<string, (value: boolean) => void>();
  let disposed = false;
  type Turn = { sessionId: string; turnId: string };
  let preview: Turn | undefined;
  let lease: (Turn & { leaseId: string }) | undefined;
  const onMessage: Handler = ({ data }) => {
    if (!pending.size) return;
    const result = hostCuaDesktopResultSchema.safeParse(data);
    if (result.success) pending.get(result.data.requestId)?.(result.data.ok);
  };
  port.on("message", onMessage);
  function post(command: CuaDesktopCommand, requestId: string = randomUUID()) {
    try {
      port.postMessage({ type: HostResponseTypes.CuaDesktopRequest, requestId, command });
      return true;
    } catch {
      return false;
    }
  }
  function disconnect() {
    if (disposed) return;
    for (const settle of pending.values()) settle(false);
    preview = undefined;
    lease = undefined;
    post({ kind: "reset" });
  }
  function active(value: Turn, focus = false) {
    const { turns, focus: focused } = snapshot();
    return (
      (!focus || focused?.sessionId === value.sessionId) &&
      turns.some((t) => t.sessionId === value.sessionId && t.turnId === value.turnId)
    );
  }
  return {
    async execute(raw: unknown): Promise<boolean> {
      const parsed = cuaDesktopCommandSchema.safeParse(raw);
      if (disposed || !parsed.success) return false;
      const command = parsed.data;
      if (command.kind === "reset") return false;
      if (command.kind === "hide") {
        preview = undefined;
        return post(command);
      }
      if (command.kind === "preview") {
        if (!active(command, true)) return false;
        preview = { sessionId: command.sessionId, turnId: command.turnId };
        return post(command);
      }
      if (command.kind === "release") {
        if (lease?.leaseId !== command.leaseId) return false;
        lease = undefined;
        return post(command);
      }
      if (!active(command) || pending.size) return false;
      if (command.kind === "prepare") {
        if (lease) return false;
        lease = { sessionId: command.sessionId, turnId: command.turnId, leaseId: command.leaseId };
      } else if (
        lease?.leaseId !== command.leaseId ||
        lease.sessionId !== command.sessionId ||
        lease.turnId !== command.turnId
      )
        return false;
      const ok = await new Promise<boolean>((resolve) => {
        const key = randomUUID();
        const finish = (result: boolean) => {
          clearTimeout(timer);
          pending.delete(key);
          resolve(result);
        };
        const timer = setTimeout(() => finish(false), 1250);
        pending.set(key, finish);
        if (!post(command, key)) finish(false);
      });
      return ok && !disposed && lease?.leaseId === command.leaseId && active(command);
    },
    reconcile() {
      if (preview && !active(preview, true)) {
        preview = undefined;
        post({ kind: "hide" });
      }
      if (lease && !active(lease)) {
        const { sessionId, turnId, leaseId } = lease;
        lease = undefined;
        post({ kind: "release", sessionId, turnId, leaseId });
      }
    },
    disconnect,
    dispose() {
      disconnect();
      disposed = true;
      port.off?.("message", onMessage);
    },
  };
}
