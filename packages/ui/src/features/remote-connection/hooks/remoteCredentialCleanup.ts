import type { AppSettings, RemoteWorkspaceSessionEntry } from "@lcode/shared";
import {
  collectRemoteWorkspaceCredentialKeys,
  getRemoteWorkspaceSessionEntries,
} from "../model/remoteWorkspaceHistory.js";

export interface RemoteCredentialCleanupPorts {
  getRemoteSessions(): readonly RemoteWorkspaceSessionEntry[];
  getSettings(): Promise<Pick<AppSettings, "lastWorkspaceSession" | "remoteDevices">>;
  remove(key: string): Promise<void>;
  warn(message: string, error: unknown): void;
}

export async function releaseUnusedRemoteCredentials(
  candidates: readonly string[],
  ports: RemoteCredentialCleanupPorts,
): Promise<void> {
  if (!candidates.length) return;
  try {
    // 持久化完成后再读档案和最新投影。清理失败不能把已成功的连接改成失败状态。
    const settings = await ports.getSettings();
    const retained = collectRemoteWorkspaceCredentialKeys([
      ...(settings.remoteDevices?.devices ?? []),
      ...getRemoteWorkspaceSessionEntries(settings),
      ...ports.getRemoteSessions(),
    ]);
    await Promise.all(
      candidates.filter((key) => !retained.has(key)).map((key) => ports.remove(key)),
    );
  } catch (error) {
    ports.warn("[Root] 回收远程凭据失败", error);
  }
}
