import { Emitter } from "@lcode/rpc";
import { lcodeLspConnectionsChangedSchema } from "@lcode/shared";

// 只提供给同进程的本机设置通道，不在 Agent RPC 上暴露所有工作区路径。
export const localLspConnections = Symbol("localLspConnections");

function sameServerMap(
  left?: ReadonlyMap<string, ReadonlySet<string>>,
  right?: ReadonlyMap<string, ReadonlySet<string>>,
) {
  if ((left?.size ?? 0) !== (right?.size ?? 0)) return false;
  if (!left || !right) return true;
  for (const [root, servers] of left) {
    const other = right.get(root);
    if (!other || other.size !== servers.size) return false;
    for (const id of servers) if (!other.has(id)) return false;
  }
  return true;
}

export function createLspConnections(onNotifyConfigChanged?: () => void) {
  const changed = new Emitter<void>();
  const clients = new Map<object, { sequence: number; byRoot: Map<string, Set<string>> }>();
  return {
    onDidChange: changed.event,
    roots: () => [
      ...new Set(Array.from(clients.values()).flatMap(({ byRoot }) => [...byRoot.keys()])),
    ],
    serversByRoot: () => {
      const merged = new Map<string, Set<string>>();
      for (const { byRoot } of clients.values()) {
        for (const [root, ids] of byRoot) {
          let set = merged.get(root);
          if (!set) {
            set = new Set<string>();
            merged.set(root, set);
          }
          for (const id of ids) set.add(id);
        }
      }
      return new Map([...merged].map(([root, ids]) => [root, [...ids].sort()]));
    },
    notifyConfigChanged: () => {
      onNotifyConfigChanged?.();
    },
    accept(client: object, params: unknown) {
      const snapshot = lcodeLspConnectionsChangedSchema.safeParse(params);
      if (!snapshot.success) return;
      const { sequence, connections } = snapshot.data;
      const previous = clients.get(client);
      if (previous && previous.sequence >= sequence) return;
      const byRoot = new Map<string, Set<string>>();
      for (const entry of connections) {
        if (entry.remoteSessionId || entry.workspaceIdentity?.trim()) continue;
        let ids = byRoot.get(entry.root);
        if (!ids) {
          ids = new Set<string>();
          byRoot.set(entry.root, ids);
        }
        ids.add(entry.serverId);
      }
      clients.set(client, { sequence, byRoot });
      if (!sameServerMap(byRoot, previous?.byRoot)) changed.fire();
    },
    remove(client: object) {
      const previous = clients.get(client);
      clients.delete(client);
      if (previous?.byRoot.size) changed.fire();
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
