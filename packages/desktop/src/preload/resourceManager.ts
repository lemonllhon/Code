import { contextBridge, ipcRenderer } from "electron";
import { PlatformChannels, formatLCodeRendererProcessName, localeSchema } from "@lcode/shared";
import type {
  ResourceManagerBridge,
  ResourceUsageSnapshot,
  StorageCleanRequest,
  StorageCleanResult,
  StorageManagementBridge,
  StorageUsageSnapshot,
} from "@lcode/shared";

process.title = formatLCodeRendererProcessName("Resource Manager");

const storage: StorageManagementBridge = {
  startScan: (): Promise<{ jobId: string }> =>
    ipcRenderer.invoke(PlatformChannels.StorageStartScan),
  cancelScan: (jobId: string): Promise<void> =>
    ipcRenderer.invoke(PlatformChannels.StorageCancelScan, jobId),
  getSnapshot: (): Promise<StorageUsageSnapshot | null> =>
    ipcRenderer.invoke(PlatformChannels.StorageGetSnapshot),
  clean: (request: StorageCleanRequest): Promise<StorageCleanResult> =>
    ipcRenderer.invoke(PlatformChannels.StorageClean, request),
  revealPath: (absolutePath: string): Promise<void> =>
    ipcRenderer.invoke(PlatformChannels.StorageRevealPath, absolutePath),
  subscribeScanProgress: (listener) => {
    const handler = (_event: unknown, snapshot: StorageUsageSnapshot) => listener(snapshot);
    ipcRenderer.on(PlatformChannels.StorageScanProgress, handler);
    return () => ipcRenderer.removeListener(PlatformChannels.StorageScanProgress, handler);
  },
};

/**
 * 资源管理器窗口专用 preload —— 资源快照拉取 + 存储管理命令面。
 * 不需要 MessagePort 转发，因为资源管理器窗口不使用 RPC 服务，也不接入桌面 continuous 主链路；
 * 存储服务由 main 持有，这里只是 ipc 桥。
 */
const bridge: ResourceManagerBridge = {
  getApplicationLocale: async () =>
    localeSchema.parse(await ipcRenderer.invoke(PlatformChannels.GetApplicationLocale)),
  onApplicationLocaleChanged: (listener) => {
    const handler = (_event: unknown, value: unknown) => {
      const locale = localeSchema.safeParse(value);
      if (locale.success) listener(locale.data);
    };
    ipcRenderer.on(PlatformChannels.ApplicationLocaleChanged, handler);
    return () => ipcRenderer.removeListener(PlatformChannels.ApplicationLocaleChanged, handler);
  },
  setSamplingActive: (active: boolean): void =>
    ipcRenderer.send(PlatformChannels.SetResourceUsageSamplingActive, active),
  getSnapshot: (): Promise<ResourceUsageSnapshot> =>
    ipcRenderer.invoke(PlatformChannels.GetResourceUsageSnapshot),
  storage,
};
contextBridge.exposeInMainWorld("resourceManager", bridge);
