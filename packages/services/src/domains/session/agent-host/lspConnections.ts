import { Emitter } from "@lcode/rpc";
import { lcodeLspConnectionsChangedSchema } from "@lcode/shared";

// 只提供给同进程的本机设置通道，不在 Agent RPC 上暴露所有工作区路径。
export const localLspConnections = Symbol("localLspConnections");

export function createLspConnections() {
  const changed = new Emitter<void>();
  const clients = new Map<object, { sequence: number; roots: Set<string> }>();
  return {
    onDidChange: changed.event,
    roots: () => [...new Set(Array.from(clients.values()).flatMap(({ roots }) => [...roots]))],
    accept(client: object, params: unknown) {
      const snapshot = lcodeLspConnectionsChangedSchema.safeParse(params);
      if (!snapshot.success) return;
      const { sequence, connections } = snapshot.data;
      const previous = clients.get(client);
      if (previous && previous.sequence >= sequence) return;
      const roots = new Set(
        connections
          .filter((entry) => !entry.remoteSessionId && !entry.workspaceIdentity?.trim())
          .map((entry) => entry.root),
      );
      clients.set(client, { sequence, roots });
      if (
        roots.size !== (previous?.roots.size ?? 0) ||
        [...roots].some((root) => !previous?.roots.has(root))
      )
        changed.fire();
    },
    remove(client: object) {
      const previous = clients.get(client);
      clients.delete(client);
      if (previous?.roots.size) changed.fire();
    },
    dispose() {
      clients.clear();
      changed.dispose();
    },
  };
}

export function getLocalLspConnections(service?: object) {
  return (
    service as { [localLspConnections]?: ReturnType<typeof createLspConnections> } | undefined
  )?.[localLspConnections];
}
