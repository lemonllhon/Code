import type { RemoteTarget, RemoteWorkspaceSessionEntry } from "@lcode/shared";
import {
  buildRemoteWorkspaceIdentity,
  buildWorkspaceSessionKey,
  mergeRemoteWorkspaceSessionMutation,
  type RemoteWorkspaceSessionMutation,
} from "@/features/remote-connection/model/remoteWorkspaceHistory.js";

import {
  releaseUnusedRemoteCredentials,
  type RemoteCredentialCleanupPorts,
} from "@/features/remote-connection/hooks/remoteCredentialCleanup.js";

type HistoryPorts = RemoteCredentialCleanupPorts & {
  save(key: string, value: string): Promise<void>;
  sync(next: RemoteWorkspaceSessionEntry[]): Promise<void>;
};

export function retainsWorkspace(
  tabs: readonly {
    workspacePath: string;
    workspaceIdentity?: string;
    remoteTarget?: RemoteTarget;
  }[],
  originalKey: string,
  resolved: Pick<RemoteWorkspaceSessionEntry, "workspacePath" | "workspaceIdentity">,
): boolean {
  const canonicalKey = buildWorkspaceSessionKey(resolved);
  return tabs.some((tab) => {
    // realpath 可能改变路径，仍需接受绑定前的原始身份；不能把其他设备的同名目录当作原 tab。
    const key =
      tab.workspaceIdentity?.trim() ||
      (tab.remoteTarget && buildRemoteWorkspaceIdentity(tab.workspacePath, tab.remoteTarget));
    return key === originalKey || key === canonicalKey;
  });
}

export async function commitHistoryMutation(
  mutation: RemoteWorkspaceSessionMutation,
  ports: HistoryPorts,
  shouldKeep?: () => boolean,
): Promise<RemoteWorkspaceSessionEntry> {
  const staged: string[] = [];
  try {
    for (const credential of mutation.credentialsToSave) {
      if (shouldKeep && !shouldKeep()) return mutation.entry;
      staged.push(credential.key);
      await ports.save(credential.key, credential.value);
    }
    // 凭据写入期间可能发生移除、取消和兄弟项目提交。此处到 sync 更新 ref 之间不能再 await。
    if (shouldKeep && !shouldKeep()) return mutation.entry;
    const change = mergeRemoteWorkspaceSessionMutation(ports.getRemoteSessions(), mutation);
    if (!change) return mutation.entry;
    await ports.sync(change.nextRemoteSessions);
    staged.length = 0;
    await releaseUnusedRemoteCredentials(change.credentialKeysToDelete, ports);
    return mutation.entry;
  } finally {
    // 写盘回执也可能丢失；只回收本次新建且未被持久层引用的键，不能直接假定失败。
    if (staged.length) await releaseUnusedRemoteCredentials(staged, ports);
  }
}
